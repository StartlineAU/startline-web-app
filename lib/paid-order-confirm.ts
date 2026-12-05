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

export async function confirmPaidOrder(paymentIntent: Stripe.PaymentIntent): Promise<string | null> {
  const refusal = await confirmOrRefuse(paymentIntent);
  await deletePendingOrder(paymentIntent.metadata?.orderId);
  return refusal;
}

async function confirmOrRefuse(paymentIntent: Stripe.PaymentIntent): Promise<string | null> {
  const eventId = paymentIntent.metadata.eventId;
  const organiserId = paymentIntent.metadata.organiserId;
  const authorised = paymentIntent.status === "requires_capture";

  if (!eventId || !organiserId) {
    console.error("Missing metadata on PaymentIntent:", paymentIntent.id);
    return null;
  }

  const existing = await prisma.registration.findMany({
    where: { stripePaymentIntentId: paymentIntent.id },
    select: { status: true, stripeRefundId: true },
  });
  if (existing.length > 0) {
    if (refusalStillOwed(existing)) await finishRefusedPayment(paymentIntent);
    return null;
  }

  const { meta, missing } = await orderMetadata(paymentIntent.metadata);
  if (missing) {
    reportCaught(new Error(`Pending order ${paymentIntent.metadata.orderId} not found for ${paymentIntent.id}`), "stripe:webhook-order-missing");
  }
  const participants = parseParticipantsFromMetadata(meta);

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
    if (claim === "new") {
      await tellAthleteNotConfirmed(paymentIntent, meta, event, athleteReason, undone.kind === "refunded");
    }
    return athleteReason;
  };

  const earlyRefusal = paymentRefusalReason(event, organiserId, paymentIntent, participants);
  if (earlyRefusal) return refuse(earlyRefusal, athleteRefusalReason(earlyRefusal));
  if (!event) return null;

  if (
    await isBlockedByOrganiser(organiserId, {
      userIds: [meta.userId],
      emails: [meta.userEmail, ...participants.filter((p) => !p.pnd).map((p) => p.em)],
    })
  ) {
    return refuse("blocked by organiser", BLOCKED_ENTRY_MESSAGE);
  }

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

  const buyerUserId = meta.userId || "";
  const userIdByEmail = buyerUserId ? {} : await ensureParticipantUsers(entries);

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
      termsAccepted: Boolean(meta.termsAcceptedAt),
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
      afterInsert: authorised ? () => capturePayment(paymentIntent.id) : undefined,
    });
  } catch (err) {
    if (err instanceof AuthorisationReleasedError) {
      return refuse("authorisation released before capture", AUTHORISATION_RELEASED_REASON);
    }
    throw err;
  }

  if (!outcome.ok) {
    const athleteReason = outcome.reason === "stale" ? athleteRefusalReason(outcome.error) : outcome.error;
    return refuse(`confirmation refused: ${outcome.error}`, athleteReason);
  }
  if (outcome.alreadyRecorded) return null;

  await announceRegistrations(event, organiserId, entries, grouped.teams, outcome.registrationIds);
  return null;
}

const CAPTURE_TIMEOUT_MS = 10_000;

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
  meta: Stripe.Metadata,
  event: { id: string; title: string },
  reason: string,
  charged: boolean,
): Promise<void> {
  const to = meta.userEmail;
  if (!to) return;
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

function refusalStillOwed(rows: PaymentRow[]): boolean {
  if (rows.some((row) => row.status === "CONFIRMED")) return false;
  return rows.some((row) => !row.stripeRefundId);
}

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

function securedAmountCents(paymentIntent: Stripe.PaymentIntent): number {
  return paymentIntent.status === "requires_capture"
    ? paymentIntent.amount_capturable
    : paymentIntent.amount_received;
}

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
