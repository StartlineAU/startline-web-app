import type Stripe from "stripe";
import prisma from "@/lib/prisma";
import { listAdminReviewRecipients } from "@/lib/admin-notification-recipients";
import { sendPaymentAdjustmentEmails } from "@/lib/email";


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

function entriesOfRefund(refundId: string) {
  return { OR: [{ stripeRefundId: refundId }, { cancelRefundId: refundId }] };
}

const formatAud = (cents: number) => `$${(cents / 100).toFixed(2)}`;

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
  refundId: string | null;
  refundCents: number | null;
  failedAt: string;
  reason: string;
}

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

export async function resolveFailedRefund(registrationId: string, now: Date = new Date()): Promise<boolean> {
  const result = await prisma.registration.updateMany({
    where: { id: registrationId, refundFailedAt: { not: null }, refundFailureResolvedAt: null },
    data: { refundFailureResolvedAt: now },
  });
  return result.count === 1;
}
