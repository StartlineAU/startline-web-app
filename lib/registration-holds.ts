import type { Prisma } from "@prisma/client";
import prisma from "@/lib/prisma";
import { getStripe } from "@/lib/stripe";
import { lockEventEntries } from "@/lib/event-entry-lock";
import { HOLDS_PLACE_WHERE } from "@/lib/registration-status";
import { confirmedUnitsByWave } from "@/lib/team-tickets";
import { getCapacityError, hasCappedWave, type CapacityWave } from "@/lib/registration-capacity";
import { reportCaught } from "@/lib/error-reporting";

/**
 * Places held for paid checkouts on capped events (#639).
 *
 * Checkout takes a hold under the event lock before it creates the
 * PaymentIntent, so two athletes cannot both start paying for the last place.
 * An unexpired hold counts against the event cap and the tier quantities
 * wherever capacity is checked: checkout, the confirm, the availability the
 * registration page reads, the organiser's reinstate and dashboard.
 *
 * The confirm (lib/paid-order-confirm.ts) re-takes the hold for a couple of
 * minutes before it captures the card. With the place reserved, the capture
 * runs outside the event lock and only the short insert queues on it.
 *
 * Confirming the order deletes its hold. The lifecycle worker deletes expired
 * ones and cancels their unpaid PaymentIntents.
 *
 * Uncapped events take no hold: nothing can sell out from under the athlete.
 */

/** How long checkout holds a place. */
export const HOLD_TTL_MS = 15 * 60 * 1000;

/**
 * The athlete must start paying at least this long before the hold runs out.
 * Covers the card, 3-D Secure and the webhook, so an order paid at the last
 * second is not confirmed against a place that has just been released. The
 * countdown counts down to this deadline, not to `expiresAt`.
 */
export const HOLD_PAYMENT_MARGIN_MS = 60 * 1000;

/** The confirm's reservation for the capture: far longer than a capture takes. */
export const CAPTURE_HOLD_MS = 2 * 60 * 1000;

/**
 * An expired hold is left this long before the sweep cancels its PaymentIntent,
 * so a card submitted just before the deadline can finish 3-D Secure. It
 * stopped counting against capacity at `expiresAt` either way.
 */
export const HOLD_SWEEP_GRACE_MS = 5 * 60 * 1000;

/** At most this many expired holds per sweep, each a Stripe call or two. */
export const HOLD_SWEEP_MAX_PER_RUN = 25;

/** Stop starting Stripe calls after this long, like the authorisation sweep. */
export const HOLD_SWEEP_TIME_BUDGET_MS = 8_000;

type Db = Prisma.TransactionClient | typeof prisma;

export interface Taken {
  /** People: what the event cap counts. */
  total: number;
  /** Units per tier label: tickets, or teams for a team tier. */
  byWave: Record<string, number>;
}

/** Whether an order needs a hold: the event or one of its tiers is capped. */
export function orderNeedsHold(cap: number | null, waves: CapacityWave[], usedLabels: string[]): boolean {
  return cap != null || hasCappedWave(waves, usedLabels);
}

/** A hold's stored tier units, with anything malformed dropped. */
export function tierUnitsOf(value: unknown): Record<string, number> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  const out: Record<string, number> = {};
  for (const [label, units] of Object.entries(value as Record<string, unknown>)) {
    if (typeof units === "number" && Number.isInteger(units) && units > 0) out[label] = units;
  }
  return out;
}

/** Add up a set of holds. */
export function sumHolds(rows: { people: number; tierUnits: unknown }[]): Taken {
  const byWave: Record<string, number> = {};
  let total = 0;
  for (const row of rows) {
    total += Math.max(0, row.people);
    for (const [label, units] of Object.entries(tierUnitsOf(row.tierUnits))) {
      byWave[label] = (byWave[label] ?? 0) + units;
    }
  }
  return { total, byWave };
}

/** Add two counts together. */
export function addTaken(a: Taken, b: Taken): Taken {
  const byWave = { ...a.byWave };
  for (const [label, units] of Object.entries(b.byWave)) byWave[label] = (byWave[label] ?? 0) + units;
  return { total: a.total + b.total, byWave };
}

/**
 * The where clause for holds that still count. `exclude` leaves out one
 * order's own hold, which is about to become that order's entries. A hold whose
 * PaymentIntent is not set yet still counts: its checkout is in flight.
 */
export function liveHoldsWhere(eventId: string, now: Date, exclude?: string | null): Prisma.RegistrationHoldWhereInput {
  return {
    eventId,
    expiresAt: { gt: now },
    ...(exclude ? { OR: [{ paymentIntentId: null }, { paymentIntentId: { not: exclude } }] } : {}),
  };
}

/** Places held by unexpired checkouts on this event. */
export async function heldPlaces(
  db: Db,
  eventId: string,
  opts: { now?: Date; exclude?: string | null } = {},
): Promise<Taken> {
  const rows = await db.registrationHold.findMany({
    where: liveHoldsWhere(eventId, opts.now ?? new Date(), opts.exclude),
    select: { people: true, tierUnits: true },
  });
  return sumHolds(rows);
}

/**
 * Places taken on this event: entries that hold a place plus unexpired holds.
 * The one count every capacity check uses. `countTotal` and `countWaves` skip
 * the queries a check does not need.
 */
export async function placesTaken(
  db: Db,
  eventId: string,
  opts: { countTotal: boolean; countWaves: boolean; now?: Date; exclude?: string | null },
): Promise<Taken> {
  const where = { eventId, ...HOLDS_PLACE_WHERE };
  const [entryTotal, rows, held] = await Promise.all([
    opts.countTotal ? db.registration.count({ where }) : Promise.resolve(0),
    opts.countWaves
      ? db.registration.groupBy({ by: ["waveLabel", "teamId"], where, _count: { _all: true } })
      : Promise.resolve([]),
    opts.countTotal || opts.countWaves ? heldPlaces(db, eventId, opts) : Promise.resolve({ total: 0, byWave: {} }),
  ]);
  return addTaken({ total: entryTotal, byWave: confirmedUnitsByWave(rows) }, held);
}

export type CheckoutHoldResult =
  | { ok: true; holdId: string; expiresAt: Date }
  | { ok: false; error: string };

/**
 * Hold the order's places, or say why there is no room. Runs under the event
 * lock, so the count and the hold are atomic against every other checkout,
 * confirm and free entry on the event.
 */
export async function reserveCheckoutHold(input: {
  eventId: string;
  cap: number | null;
  waves: CapacityWave[];
  usedLabels: string[];
  people: number;
  tierUnits: Record<string, number>;
  now?: Date;
}): Promise<CheckoutHoldResult> {
  const now = input.now ?? new Date();
  return prisma.$transaction(async (tx) => {
    await lockEventEntries(tx, input.eventId);
    const taken = await placesTaken(tx, input.eventId, {
      countTotal: input.cap != null,
      countWaves: hasCappedWave(input.waves, input.usedLabels),
      now,
    });
    const error = getCapacityError({
      cap: input.cap,
      confirmedTotal: taken.total,
      requestedTotal: input.people,
      waves: input.waves,
      usedLabels: input.usedLabels,
      confirmedByWave: taken.byWave,
      requestedByWave: input.tierUnits,
    });
    if (error) return { ok: false as const, error };
    const hold = await tx.registrationHold.create({
      data: {
        eventId: input.eventId,
        people: input.people,
        tierUnits: input.tierUnits,
        expiresAt: new Date(now.getTime() + HOLD_TTL_MS),
      },
      select: { id: true, expiresAt: true },
    });
    return { ok: true as const, holdId: hold.id, expiresAt: hold.expiresAt };
  }, HOLD_TRANSACTION);
}

/** Same limits as the confirm: the wait on the event lock is what they cover. */
const HOLD_TRANSACTION = { maxWait: 10_000, timeout: 15_000 };

/** Tie a hold to the PaymentIntent checkout created for it. */
export async function attachHold(holdId: string, paymentIntentId: string): Promise<void> {
  await prisma.registrationHold.update({ where: { id: holdId }, data: { paymentIntentId } });
}

/** Give a hold back before it expires. Safe to call for a hold that is gone. */
export async function releaseHold(holdId: string): Promise<void> {
  await prisma.registrationHold.deleteMany({ where: { id: holdId } });
}

/** Give back whatever hold a PaymentIntent has. Safe when it has none. */
export async function releaseHoldForPaymentIntent(paymentIntentId: string, db: Db = prisma): Promise<void> {
  await db.registrationHold.deleteMany({ where: { paymentIntentId } });
}

/** Time left to pay, in whole seconds, never negative. */
export function secondsToPay(expiresAt: Date, now = new Date()): number {
  return Math.max(0, Math.floor((expiresAt.getTime() - HOLD_PAYMENT_MARGIN_MS - now.getTime()) / 1000));
}

/**
 * Whether the PaymentIntent behind a checkout can still be paid: true when it
 * has no hold (an uncapped event, or one created before holds) or when its
 * hold leaves time to pay. A hold the sweep already removed has had its
 * PaymentIntent cancelled, so that case never reaches here as payable.
 */
export async function holdAllowsPayment(paymentIntentId: string, now = new Date()): Promise<boolean> {
  const hold = await prisma.registrationHold.findUnique({
    where: { paymentIntentId },
    select: { expiresAt: true },
  });
  return !hold || secondsToPay(hold.expiresAt, now) > 0;
}

/** PaymentIntent states with no money on the card yet, which can be cancelled. */
const UNPAID_STATUSES = new Set(["requires_payment_method", "requires_confirmation", "requires_action"]);

/** Whether a PaymentIntent in this state has nothing authorised and can be cancelled. */
export function isUnpaidIntentStatus(status: string): boolean {
  return UNPAID_STATUSES.has(status);
}

export interface HoldSweepResult {
  /** Expired holds removed. */
  deleted: number;
  /** Unpaid PaymentIntents cancelled along the way. */
  cancelled: number;
  /** Stripe failed; the hold is kept for the next run. */
  failed: number;
}

/**
 * Remove expired holds and cancel the PaymentIntents nobody paid. Runs on the
 * lifecycle worker's sweep. An expired hold already stopped counting against
 * capacity, so this is cleanup: it never decides who gets a place.
 *
 * A PaymentIntent that was paid (authorised or captured) is left alone: the
 * webhook, the status poll or the authorisation sweep confirms or releases it.
 */
export async function sweepExpiredHolds(
  now = new Date(),
  opts: { limit?: number; timeBudgetMs?: number; clock?: () => number } = {},
): Promise<HoldSweepResult> {
  const clock = opts.clock ?? Date.now;
  const started = clock();
  const budget = opts.timeBudgetMs ?? HOLD_SWEEP_TIME_BUDGET_MS;
  const result: HoldSweepResult = { deleted: 0, cancelled: 0, failed: 0 };

  const expired = await prisma.registrationHold.findMany({
    where: { expiresAt: { lt: new Date(now.getTime() - HOLD_SWEEP_GRACE_MS) } },
    orderBy: { expiresAt: "asc" },
    take: opts.limit ?? HOLD_SWEEP_MAX_PER_RUN,
    select: { id: true, paymentIntentId: true },
  });

  for (const hold of expired) {
    if (hold.paymentIntentId) {
      if (clock() - started >= budget) break;
      try {
        const stripe = getStripe();
        const intent = await stripe.paymentIntents.retrieve(hold.paymentIntentId);
        if (isUnpaidIntentStatus(intent.status)) {
          await stripe.paymentIntents.cancel(hold.paymentIntentId);
          result.cancelled++;
        }
      } catch (err) {
        result.failed++;
        console.error(`Hold sweep: ${hold.paymentIntentId} failed:`, err);
        reportCaught(err, "lifecycle:hold-sweep");
        continue;
      }
    }
    await prisma.registrationHold.deleteMany({ where: { id: hold.id } });
    result.deleted++;
  }
  return result;
}
