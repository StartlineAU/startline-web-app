import type Stripe from "stripe";
import prisma from "@/lib/prisma";
import { getStripe } from "@/lib/stripe";
import { parseParticipantsFromMetadata, parseTeamNamesFromMetadata, SELF_FLAGS_METADATA_KEY } from "@/lib/stripe-webhook";
import { groupOrderTeams } from "@/lib/team-tickets";
import { allocateStripeFeeCents, calculateTotalWithFee } from "@/lib/platform-fee";
import {
  announceRegistrations,
  ensureParticipantUsers,
  insertConfirmedRegistrations,
  legacySelfIndex,
  type PricedEntry,
} from "@/lib/registration-confirm";
import { athleteNameFromParticipant, type CompactParticipant } from "@/lib/registration-form";
import { undoRefusedPayment, type RefusedPaymentOutcome } from "@/lib/refund-refused-payment";
import { lockEventEntries } from "@/lib/event-entry-lock";
import { BLOCKED_ENTRY_MESSAGE, isBlockedByOrganiser } from "@/lib/organiser-blocks";
import { sendEntryNotConfirmedEmail } from "@/lib/email";
import { reportCaught } from "@/lib/error-reporting";
import { deletePendingOrder, orderMetadata } from "@/lib/pending-order";

/**
 * Turn a paid checkout's PaymentIntent into entries, or give the money back.
 *
 * Checkout creates the PaymentIntent with manual capture (#569), so by the time
 * this runs for a new order the card is only authorised. The entries are
 * written under the event lock, the card is captured inside that same
 * transaction, and only then does it commit. When the order cannot be entered
 * (the event filled, closed or changed while the athlete was paying) the
 * authorisation is released, so the athlete is never charged for a place they
 * did not get.
 *
 * It also accepts a PaymentIntent that has already been captured: one created
 * before manual capture, or one whose capture succeeded in a transaction that
 * then failed to commit. That path is the one this code had before, and a
 * refused order is refunded instead of released.
 *
 * Called from `payment_intent.amount_capturable_updated` and
 * `payment_intent.succeeded` in /api/stripe/webhook, and from
 * /api/checkout/status as a fallback while the athlete waits. Every path is
 * idempotent on the PaymentIntent id, so any number of concurrent calls write
 * one set of entries.
 *
 * Returns the athlete-facing reason when this call refused the order, else null.
 */
export async function confirmPaidOrder(paymentIntent: Stripe.PaymentIntent): Promise<string | null> {
  const refusal = await confirmOrRefuse(paymentIntent);
  // Every return is a final outcome: entries written, payment refused and given
  // back, or not ours. A throw leaves the order's details for the retry.
  await deletePendingOrder(paymentIntent.metadata?.orderId);
  return refusal;
}

async function confirmOrRefuse(paymentIntent: Stripe.PaymentIntent): Promise<string | null> {
  const eventId = paymentIntent.metadata.eventId;
  const organiserId = paymentIntent.metadata.organiserId;
  const authorised = paymentIntent.status === "requires_capture";

  // Every checkout PaymentIntent carries both. One without them was not made by
  // checkout, so it is not ours to confirm or to refund.
  if (!eventId || !organiserId) {
    console.error("Missing metadata on PaymentIntent:", paymentIntent.id);
    return null;
  }

  // Fast path for a redelivery. A claim that was written and then failed to
  // refund still owes the athlete their money; a confirmed payment does not.
  const existing = await prisma.registration.findMany({
    where: { stripePaymentIntentId: paymentIntent.id },
    select: { status: true, stripeRefundId: true },
  });
  if (existing.length > 0) {
    if (refusalStillOwed(existing)) await finishRefusedPayment(paymentIntent);
    return null;
  }

  // Participant details are held in pending_orders, not on Stripe. An order
  // that is gone (swept after expiry) leaves no participants, so the payment
  // is refused and given back below.
  const { meta, missing } = await orderMetadata(paymentIntent.metadata);
  if (missing) {
    reportCaught(new Error(`Pending order ${paymentIntent.metadata.orderId} not found for ${paymentIntent.id}`), "stripe:webhook-order-missing");
  }
  const participants = parseParticipantsFromMetadata(meta);

  // Re-derive everything from the DB. Pricing and identity never come from
  // PaymentIntent metadata.
  const event = await prisma.event.findUnique({
    where: { id: eventId },
    select: {
      id: true, title: true, status: true, feeStructure: true, registrationType: true,
      waves: true, cap: true, eventDate: true, startTime: true,
      startsAtUtc: true, endsAtUtc: true, refundTiers: true,
      venue: true, city: true, state: true,
      organiserId: true,
      organiser: { select: { status: true } },
    },
  });

  // Claim the refusal under the event lock before giving the money back. A
  // concurrent delivery may already be confirming this payment; releasing or
  // refunding first would give the athlete the money back and the entries. A
  // failed refund leaves the claim without a refund id, so the retry finishes
  // the refund instead of confirming.
  const refuse = async (reason: string, athleteReason: string): Promise<string> => {
    console.error(`PaymentIntent refused (${reason}), ${authorised ? "releasing" : "refunding"}:`, paymentIntent.id);
    if (!event || event.organiserId !== organiserId) {
      await undoRefusedPayment(paymentIntent);
      return athleteReason;
    }
    const claim = await claimRefusal({
      eventId: event.id,
      organiserId,
      feeStructure: event.feeStructure,
      paymentIntentId: paymentIntent.id,
      people: participants.length > 0
        ? participants.map((participant) => ({
            name: athleteNameFromParticipant(participant),
            email: participant.em,
          }))
        : [{ name: meta.userName || "Unknown", email: meta.userEmail || "" }],
    });
    if (claim === "skip") return athleteReason;
    const undone = await finishRefusedPayment(paymentIntent);
    // Only the delivery that wrote the claim tells the athlete, so a retry or
    // the status poll racing the webhook does not send it twice. "none" means
    // the hold had already lapsed or been released: still not charged, and
    // still owed an explanation (#638).
    if (claim === "new") {
      await tellAthleteNotConfirmed(paymentIntent, meta, event, athleteReason, undone.kind === "refunded");
    }
    return athleteReason;
  };

  // Fail fast, before guest-account creation. The same check runs again under
  // the event lock (beforeInsert) because the event can change during that wait.
  // A payment started before the event began can settle while it is in progress;
  // new registrations are already blocked at the start by checkout.
  const earlyRefusal = paymentRefusalReason(event, organiserId, paymentIntent, participants);
  if (earlyRefusal) return refuse(earlyRefusal, athleteRefusalReason(earlyRefusal));
  if (!event) return null;

  // A person the organisation has blocked (#571) is refunded, not entered.
  // Checkout refuses them first; this catches a block added while they paid.
  // insertConfirmedRegistrations checks again under the lock.
  if (
    await isBlockedByOrganiser(organiserId, {
      userIds: [meta.userId],
      emails: [meta.userEmail, ...participants.filter((p) => !p.pnd).map((p) => p.em)],
    })
  ) {
    return refuse("blocked by organiser", BLOCKED_ENTRY_MESSAGE);
  }

  // Price every ticket from the DB wave definitions, never from metadata. A
  // free tier is priced at zero rather than rejected, so a mixed cart (a free
  // tier alongside a paid one) confirms with the right amount on each entry.
  const waves = Array.isArray(event.waves)
    ? event.waves as { label: string; price: string; qty?: number; teamSize?: number }[]
    : [];
  const waveOf = (participant: CompactParticipant) => participant.wav || meta.waveLabel || null;
  const priceEntry = (participant: CompactParticipant): PricedEntry | null => {
    const label = waveOf(participant);
    const wave = label ? waves.find((w) => w.label === label) : undefined;
    if (!wave) return null;
    const priceCents = Math.round(parseFloat(wave.price || "0") * 100);
    if (!Number.isFinite(priceCents) || priceCents < 0) return null;
    const { platformFeeCents } = calculateTotalWithFee(priceCents, event.feeStructure);
    return {
      participant,
      waveLabel: label,
      priceCents,
      platformFeeCents,
      ...(participant.tm != null ? { team: participant.tm } : {}),
    };
  };

  const priced = participants.map(priceEntry);

  // Team structure is re-checked against the DB tiers too: the grouping came
  // from metadata.
  const grouped = groupOrderTeams(
    participants.map((p) => ({ waveLabel: waveOf(p), team: p.tm, pending: p.pnd === 1 })),
    waves,
    parseTeamNamesFromMetadata(meta),
  );
  if ("error" in grouped) {
    console.error("Team structure refused:", paymentIntent.id, grouped.error);
    return refuse("invalid team structure", athleteRefusalReason("invalid team structure"));
  }

  if (priced.some((entry) => !entry)) {
    return refuse("amount does not match pricing", athleteRefusalReason("amount does not match pricing"));
  }
  const pricedEntries = priced as PricedEntry[];

  // The Stripe fee the organiser absorbs is whatever the application fee took
  // beyond the booking fee (#470). Read it off the intent itself rather than
  // its metadata. An intent created before the uplift, or in dev direct-charge
  // mode with no application fee, comes out as zero, so its payout is unchanged.
  const bookingFeeCents = pricedEntries.reduce((sum, entry) => sum + entry.platformFeeCents, 0);
  const orderStripeFeeCents = Math.max(0, (paymentIntent.application_fee_amount ?? 0) - bookingFeeCents);
  const stripeFeeShares = allocateStripeFeeCents(
    orderStripeFeeCents,
    pricedEntries.map((entry) => event.feeStructure === "athlete"
      ? entry.priceCents + entry.platformFeeCents
      : entry.priceCents),
  );
  const entries = pricedEntries.map((entry, index) => ({
    ...entry,
    stripeFeeCents: stripeFeeShares[index],
  }));

  // For guest participants (no userId in metadata), create Cognito accounts +
  // Prisma Users up front so the confirmations below can link them.
  const buyerUserId = meta.userId || "";
  const userIdByEmail = buyerUserId ? {} : await ensureParticipantUsers(entries);

  // Paid for after #592 deployed but set up before it: there is no "Me" flag,
  // so pick the buyer's own ticket the way the backfill did (#598).
  if (buyerUserId && !meta[SELF_FLAGS_METADATA_KEY] && !entries.some((e) => e.participant.me === 1)) {
    const buyer = await prisma.user.findUnique({ where: { id: buyerUserId }, select: { email: true, name: true } });
    const own = buyer ? legacySelfIndex(entries.map((e) => e.participant), buyer) : null;
    if (own !== null) entries[own] = { ...entries[own], participant: { ...entries[own].participant, me: 1 } };
  }

  let outcome: Awaited<ReturnType<typeof insertConfirmedRegistrations>>;
  try {
    outcome = await insertConfirmedRegistrations({
      event,
      organiserId,
      entries,
      buyerUserId,
      userIdByEmail,
      stripePaymentIntentId: paymentIntent.id,
      teams: grouped.teams,
      // Written by /api/checkout/accept-terms just before the card is charged.
      termsAccepted: Boolean(meta.termsAcceptedAt),
      // Guest account creation sits outside the lock and can outlast a webhook
      // retry. Re-read the event before inserting, or a price or status change
      // in that window confirms an order the other delivery is refunding.
      beforeInsert: async (tx) => {
        const fresh = await tx.event.findUnique({
          where: { id: eventId },
          select: {
            status: true,
            registrationType: true,
            feeStructure: true,
            waves: true,
            organiserId: true,
            organiser: { select: { status: true } },
          },
        });
        return paymentRefusalReason(fresh, organiserId, paymentIntent, participants);
      },
      // Take the money only once the place is saved, and inside the same
      // transaction: a capture that fails rolls the entries back for the retry.
      afterInsert: authorised ? () => capturePayment(paymentIntent.id) : undefined,
    });
  } catch (err) {
    // The hold was released before we could capture it: it lapsed, or someone
    // cancelled it in the Dashboard. The entries rolled back with the failed
    // capture. Retrying could never succeed, so this is a refusal (#638).
    if (err instanceof AuthorisationReleasedError) {
      return refuse("authorisation released before capture", AUTHORISATION_RELEASED_REASON);
    }
    throw err;
  }

  if (!outcome.ok) {
    const athleteReason = outcome.reason === "stale" ? athleteRefusalReason(outcome.error) : outcome.error;
    return refuse(`confirmation refused: ${outcome.error}`, athleteReason);
  }
  // Another delivery of this payment got there first.
  if (outcome.alreadyRecorded) return null;

  await announceRegistrations(event, organiserId, entries, grouped.teams, outcome.registrationIds);
  return null;
}

/**
 * Half the transaction's own timeout in registration-confirm, so a slow Stripe
 * normally gives up first and the entries roll back cleanly.
 */
const CAPTURE_TIMEOUT_MS = 10_000;

/**
 * The capture failed because Stripe no longer holds the card: the intent is
 * `canceled` (the authorisation lapsed after about 7 days, or was released in
 * the Dashboard). Thrown out of the transaction so the entries roll back.
 */
export class AuthorisationReleasedError extends Error {
  constructor(paymentIntentId: string) {
    super(`PaymentIntent ${paymentIntentId} was cancelled before it could be captured.`);
    this.name = "AuthorisationReleasedError";
  }
}

export const AUTHORISATION_RELEASED_REASON =
  "The hold on your card was released before we could save your entry.";

async function capturePayment(paymentIntentId: string): Promise<void> {
  try {
    await sendCapture(paymentIntentId);
  } catch (err) {
    if (await wasReleased(paymentIntentId, err)) throw new AuthorisationReleasedError(paymentIntentId);
    throw err;
  }
}

/**
 * True when a failed capture was refused because the intent is cancelled. Only
 * an answer from Stripe (an invalid request, never a timeout) is checked, so a
 * slow network does not spend more of the transaction on another call.
 */
async function wasReleased(paymentIntentId: string, err: unknown): Promise<boolean> {
  if ((err as { type?: string } | null)?.type !== "StripeInvalidRequestError") return false;
  const reported = (err as { payment_intent?: { status?: string } }).payment_intent?.status;
  if (reported) return reported === "canceled";
  try {
    const current = await getStripe().paymentIntents.retrieve(
      paymentIntentId,
      {},
      { timeout: 5_000, maxNetworkRetries: 0 },
    );
    return current.status === "canceled";
  } catch {
    return false;
  }
}

async function sendCapture(paymentIntentId: string): Promise<void> {
  // The key makes a retried capture after a commit failure return the first
  // capture rather than erroring, so the retry can commit the entries.
  //
  // No client-side retries: stripe-node retries network errors twice by
  // default, which would let one capture run three timeouts long and outlast
  // the transaction. The webhook's own retry is the retry. If the transaction
  // still times out first (a long wait for the event lock), a capture that
  // went through is replayed by the idempotency key on that retry, or refunded
  // if the place has gone meanwhile.
  await getStripe().paymentIntents.capture(
    paymentIntentId,
    {},
    {
      idempotencyKey: `capture-order-${paymentIntentId}`,
      timeout: CAPTURE_TIMEOUT_MS,
      maxNetworkRetries: 0,
    },
  );
}

/**
 * The athlete-facing reason for a refusal. The internal reasons are written for
 * logs; this is what the athlete reads in the email and on the pay step.
 */
export function athleteRefusalReason(reason: string): string {
  switch (reason) {
    case "event not bookable":
      return "Entries for this event closed while you were paying.";
    case "organisation suspended":
      return "The organiser isn't taking entries right now.";
    case "amount does not match pricing":
    case "invalid team structure":
      return "The event's tickets or prices changed while you were paying. Check the event and try again.";
    default:
      return "Something went wrong with your order. Please try again.";
  }
}

async function tellAthleteNotConfirmed(
  paymentIntent: Stripe.PaymentIntent,
  /** The intent's metadata with the pending order's details put back. */
  meta: Stripe.Metadata,
  event: { id: string; title: string },
  reason: string,
  charged: boolean,
): Promise<void> {
  const to = meta.userEmail;
  if (!to) return;
  // Best effort: the money is already back, and a failed email must not fail
  // the delivery into a retry that would not send it again anyway.
  try {
    await sendEntryNotConfirmedEmail(to, {
      athleteName: meta.userName,
      eventId: event.id,
      eventTitle: event.title,
      reason,
      charged,
      amountCents: paymentIntent.amount,
    });
  } catch (err) {
    console.error("Entry not confirmed email failed:", paymentIntent.id, err);
  }
}

type PaymentRow = { status: string; stripeRefundId: string | null };

/** A refused payment still needs its refund. A confirmed one must not be refunded. */
function refusalStillOwed(rows: PaymentRow[]): boolean {
  if (rows.some((row) => row.status === "CONFIRMED")) return false;
  return rows.some((row) => !row.stripeRefundId);
}

/**
 * Reserve this PaymentIntent under the same lock confirmations take.
 * "new" means this delivery wrote the claim and should undo the payment.
 * "retry" means an earlier claim never got its refund, so undo it again.
 * "skip" means another delivery already confirmed, or the refund is recorded.
 */
async function claimRefusal(opts: {
  eventId: string;
  organiserId: string;
  feeStructure: string;
  paymentIntentId: string;
  people: { name: string; email: string }[];
}): Promise<"new" | "retry" | "skip"> {
  return prisma.$transaction(async (tx) => {
    await lockEventEntries(tx, opts.eventId);
    const existing = await tx.registration.findMany({
      where: { stripePaymentIntentId: opts.paymentIntentId },
      select: { status: true, stripeRefundId: true },
    });
    if (existing.length > 0) return refusalStillOwed(existing) ? "retry" : "skip";
    await tx.registration.createMany({
      data: opts.people.map((person) => ({
        eventId: opts.eventId,
        organiserId: opts.organiserId,
        athleteName: person.name,
        athleteEmail: person.email,
        amountCents: 0,
        platformFeeCents: 0,
        feeStructure: opts.feeStructure,
        status: "CANCELLED" as const,
        stripePaymentIntentId: opts.paymentIntentId,
        stripeRefundId: null,
      })),
    });
    return "new";
  });
}

async function finishRefusedPayment(paymentIntent: Stripe.PaymentIntent): Promise<RefusedPaymentOutcome> {
  // Re-read under no assumption about why it was refused: an event cancelled
  // while the athlete was paying also gets Startline's fee back to the payer's
  // side, exactly as a cancellation refunds every other entry. A released
  // authorisation charged nothing, so there is no fee to return.
  const claimed = await prisma.registration.findFirst({
    where: { stripePaymentIntentId: paymentIntent.id },
    select: { event: { select: { status: true } } },
  });
  const undone = await undoRefusedPayment(paymentIntent, {
    returnApplicationFee: claimed?.event?.status === "CANCELLED",
  });
  if (undone.kind === "refunded") {
    await prisma.registration.updateMany({
      where: { stripePaymentIntentId: paymentIntent.id, stripeRefundId: null },
      data: { stripeRefundId: undone.refundId },
    });
  }
  return undone;
}

type BookableEvent = {
  status: string;
  registrationType: string;
  feeStructure: string;
  waves: unknown;
  organiserId: string;
  organiser: { status: string };
};

/**
 * What the athlete has put up for this order: the authorised amount while the
 * card is on hold, the received amount once it has been captured.
 */
function securedAmountCents(paymentIntent: Stripe.PaymentIntent): number {
  return paymentIntent.status === "requires_capture"
    ? paymentIntent.amount_capturable
    : paymentIntent.amount_received;
}

/** Why this payment cannot become entries, or null when it still can. */
function paymentRefusalReason(
  event: BookableEvent | null,
  organiserId: string,
  paymentIntent: Stripe.PaymentIntent,
  participants: CompactParticipant[],
): string | null {
  if (!event || event.organiserId !== organiserId) return "unknown or mismatched event";
  if (
    (event.status !== "APPROVED" && event.status !== "IN_PROGRESS") ||
    event.registrationType !== "startline"
  ) {
    return "event not bookable";
  }
  if (event.organiser.status !== "APPROVED") return "organisation suspended";
  if (paymentIntent.currency !== "aud") return "unexpected currency";
  if (participants.length === 0) return "no participant data";

  const waves = Array.isArray(event.waves)
    ? event.waves as { label: string; price: string }[]
    : [];
  const priced = participants.map((participant) => {
    const label = participant.wav || paymentIntent.metadata.waveLabel || null;
    const wave = label ? waves.find((item) => item.label === label) : undefined;
    if (!wave) return null;
    const priceCents = Math.round(parseFloat(wave.price || "0") * 100);
    if (!Number.isFinite(priceCents) || priceCents < 0) return null;
    const { platformFeeCents } = calculateTotalWithFee(priceCents, event.feeStructure);
    return event.feeStructure === "athlete" ? priceCents + platformFeeCents : priceCents;
  });
  const expectedTotalCents = priced.reduce<number>((sum, cents) => sum + (cents ?? 0), 0);
  if (securedAmountCents(paymentIntent) !== expectedTotalCents || priced.some((cents) => cents == null)) {
    return "amount does not match pricing";
  }
  return null;
}
