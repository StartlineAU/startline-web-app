import type Stripe from "stripe";
import prisma from "@/lib/prisma";
import { listAdminReviewRecipients } from "@/lib/admin-notification-recipients";
import { sendPaymentAdjustmentEmails } from "@/lib/email";

/**
 * Refunds that fail after Stripe accepted them (#636).
 *
 * A refund can be created successfully and move to `failed` later, typically
 * days afterwards when the card turns out to be closed or expired. Stripe then
 * sends `charge.refund.updated`. Until this module nothing listened, so the
 * entry stayed REFUNDED and the athlete never got the money.
 *
 * A failed refund is flagged on the entry (`refundFailedAt`) and every admin is
 * emailed. It is not retried automatically: a refund to a closed card fails
 * again, so an admin contacts the athlete and returns the money another way,
 * then marks it resolved on /admin/payouts.
 */

/** Stripe's failure_reason codes, in words an admin can act on. */
const FAILURE_REASON: Record<string, string> = {
  charge_for_pending_refund_disputed: "the charge was disputed while the refund was pending",
  declined: "the card issuer declined it",
  expired_or_canceled_card: "the card is expired or cancelled",
  insufficient_funds: "Startline's Stripe balance could not cover it",
  lost_or_stolen_card: "the card was reported lost or stolen",
  merchant_request: "it was cancelled at Startline's request",
  unknown: "Stripe gave no reason",
};

export function describeRefundFailure(reason: string | null | undefined): string {
  if (!reason) return FAILURE_REASON.unknown;
  return FAILURE_REASON[reason] ?? reason.replace(/_/g, " ");
}

/**
 * Entries that a refund id belongs to. A Startline refund records its id on the
 * entry as it is made: stripeRefundId for a reviewed or refused refund and for
 * a dashboard refund matched to entries, cancelRefundId for a cancellation. One
 * dashboard refund can cover several entries of a group booking.
 */
function entriesOfRefund(refundId: string) {
  return { OR: [{ stripeRefundId: refundId }, { cancelRefundId: refundId }] };
}

const formatAud = (cents: number) => `$${(cents / 100).toFixed(2)}`;

/**
 * Handle `charge.refund.updated`. Only a move to `failed` matters here; every
 * other status change is ignored. Safe to receive more than once: an entry or
 * adjustment is flagged once, and admins are emailed only by the delivery that
 * flagged something.
 *
 * A refund made in the Stripe dashboard is also a PaymentAdjustment. When it
 * fails, the money never left, so it is marked failed and its unallocated
 * cents are zeroed: it is then not taken off the payout, not matched to
 * entries later, and not counted as owed by the organiser.
 */
export async function handleRefundUpdated(refund: Stripe.Refund, now: Date = new Date()): Promise<void> {
  if (refund.status !== "failed") return;

  const entries = await prisma.registration.findMany({
    where: { ...entriesOfRefund(refund.id), refundFailedAt: null },
    select: {
      id: true,
      athleteName: true,
      athleteEmail: true,
      stripePaymentIntentId: true,
      event: { select: { title: true, organiser: { select: { orgName: true } } } },
    },
  });
  const flagged = entries.length
    ? await prisma.registration.updateMany({
        where: { id: { in: entries.map((e) => e.id) }, refundFailedAt: null },
        data: {
          refundFailedAt: now,
          refundFailureReason: (refund.failure_reason ?? "unknown").slice(0, 100),
          refundFailureResolvedAt: null,
        },
      })
    : { count: 0 };

  const adjustment = await prisma.paymentAdjustment.updateMany({
    where: { stripeObjectId: refund.id, kind: "REFUND", refundFailedAt: null },
    data: { refundFailedAt: now, unallocatedCents: 0 },
  });

  // Nothing of ours, or a concurrent delivery got there first and alerts.
  if (flagged.count === 0 && adjustment.count === 0) return;

  try {
    const event =
      entries[0]?.event ??
      (
        await prisma.paymentAdjustment.findUnique({
          where: { stripeObjectId: refund.id },
          select: { event: { select: { title: true, organiser: { select: { orgName: true } } } } },
        })
      )?.event;
    const paymentIntent =
      entries[0]?.stripePaymentIntentId ??
      (typeof refund.payment_intent === "string" ? refund.payment_intent : refund.payment_intent?.id) ??
      "Not recorded";
    await sendPaymentAdjustmentEmails(await listAdminReviewRecipients(), {
      heading: "Refund failed",
      tone: "danger",
      title: "A refund did not reach the athlete.",
      sub:
        `Stripe accepted this refund, then it failed: ${describeRefundFailure(refund.failure_reason)}. ` +
        "The money is back in Startline's balance and the athlete has not been paid. Contact them and return it another way" +
        (entries.length
          ? ", then mark it resolved under Failed refunds."
          : ". It matched no entry, so it is not listed under Failed refunds."),
      eventTitle: event?.title ?? "Unknown event",
      organiserName: event?.organiser.orgName ?? "Organiser",
      items: [
        { label: "Refund", value: `${formatAud(refund.amount)} (${refund.id})` },
        {
          label: "Athlete",
          value: entries.length ? entries.map((e) => `${e.athleteName} <${e.athleteEmail}>`).join(", ") : "Not matched to an entry",
        },
        { label: "Payment", value: paymentIntent },
      ],
    });
  } catch (err) {
    // The flag is what matters and it is written. A failed email must not make
    // Stripe redeliver an event that has been recorded.
    console.error("Failed refund alert could not be sent:", err);
  }
}

export interface FailedRefund {
  registrationId: string;
  athleteName: string;
  athleteEmail: string;
  eventId: string;
  eventTitle: string;
  organiserName: string | null;
  /** The refund that failed: the cancellation's, or the reviewed one's. */
  refundId: string | null;
  /** What the entry was refunded, which the athlete never received. */
  refundCents: number | null;
  failedAt: string;
  reason: string;
}

/** Failed refunds no admin has resolved yet, newest first, for /admin/payouts. */
export async function getUnresolvedFailedRefunds(): Promise<FailedRefund[]> {
  const rows = await prisma.registration.findMany({
    where: { refundFailedAt: { not: null }, refundFailureResolvedAt: null },
    orderBy: { refundFailedAt: "desc" },
    take: 100,
    select: {
      id: true,
      athleteName: true,
      athleteEmail: true,
      eventId: true,
      refundAmountCents: true,
      stripeRefundId: true,
      cancelRefundId: true,
      refundFailedAt: true,
      refundFailureReason: true,
      event: { select: { title: true, organiser: { select: { orgName: true } } } },
    },
  });
  return rows.map((r) => ({
    registrationId: r.id,
    athleteName: r.athleteName,
    athleteEmail: r.athleteEmail,
    eventId: r.eventId,
    eventTitle: r.event.title,
    organiserName: r.event.organiser.orgName,
    refundId: r.cancelRefundId ?? r.stripeRefundId,
    refundCents: r.refundAmountCents,
    failedAt: (r.refundFailedAt as Date).toISOString(),
    reason: describeRefundFailure(r.refundFailureReason),
  }));
}

/** Mark a failed refund dealt with. False when there was nothing open to resolve. */
export async function resolveFailedRefund(registrationId: string, now: Date = new Date()): Promise<boolean> {
  const result = await prisma.registration.updateMany({
    where: { id: registrationId, refundFailedAt: { not: null }, refundFailureResolvedAt: null },
    data: { refundFailureResolvedAt: now },
  });
  return result.count === 1;
}
