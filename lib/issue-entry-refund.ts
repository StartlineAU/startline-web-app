import type { Prisma } from "@prisma/client";
import prisma from "@/lib/prisma";
import { getStripe } from "@/lib/stripe";
import {
  buildRefundParams,
  entryRefundAmountCents,
  isOutsidePolicyRefund,
} from "@/lib/stripe-refunds";


const REFUNDABLE_STATUSES: ("CONFIRMED" | "REFUND_REQUESTED")[] = ["CONFIRMED", "REFUND_REQUESTED"];

export class RefundError extends Error {
  constructor(
    message: string,
    public readonly status: number,
    public readonly code: string,
  ) {
    super(message);
    this.name = "RefundError";
  }
}

export const refundEntrySelect = {
  id: true,
  status: true,
  amountCents: true,
  platformFeeCents: true,
  feeStructure: true,
  refundAmountCents: true,
  refundPercent: true,
  stripePaymentIntentId: true,
  cancelRefundStatus: true,
  athleteName: true,
  userId: true,
  eventId: true,
  event: { select: { id: true, title: true } },
} as const;

export interface RefundEntry {
  id: string;
  status: string;
  amountCents: number;
  platformFeeCents: number;
  feeStructure: string;
  refundAmountCents: number | null;
  stripePaymentIntentId: string | null;
  cancelRefundStatus?: string | null;
  athleteName: string;
  userId: string | null;
  eventId: string;
  event: { id: string; title: string };
}

export interface RefundOptions {
  finalStatus?: "REFUNDED" | "REMOVED";
  extraData?: Prisma.RegistrationUncheckedUpdateManyInput;
  notify?: boolean;
}

export interface RefundResult {
  method: "free" | "stripe";
  refundId: string | null;
  refundCents: number;
}

export async function refundEntryCharge(opts: {
  paymentIntentId: string;
  amountCents: number;
  idempotencyKey: string;
  refundApplicationFee?: boolean;
  metadata?: Record<string, string>;
}): Promise<{ id: string }> {
  const stripe = getStripe();
  const paymentIntent = await stripe.paymentIntents.retrieve(opts.paymentIntentId, {
    expand: ["latest_charge", "latest_charge.transfer"],
  });
  const charge = paymentIntent.latest_charge;
  if (!charge) throw new RefundError("No charge found on this payment intent.", 422, "NO_CHARGE");
  if (typeof charge === "string") {
    throw new RefundError("Could not read the charge for this payment. Try again in a moment.", 502, "CHARGE_UNREADABLE");
  }

  return stripe.refunds.create(
    ...buildRefundParams({
      chargeId: charge.id,
      amountCents: opts.amountCents,
      idempotencyKey: opts.idempotencyKey,
      hasTransfer: Boolean(charge.transfer),
      hasApplicationFee: Boolean(charge.application_fee),
      refundApplicationFee: opts.refundApplicationFee,
      metadata: opts.metadata,
    }),
  );
}

export async function issueEntryRefund(
  entry: RefundEntry,
  options: RefundOptions = {},
): Promise<RefundResult> {
  const finalStatus = options.finalStatus ?? "REFUNDED";
  const notify = options.notify ?? true;
  if (entry.cancelRefundStatus) {
    throw new RefundError(
      "This event was cancelled, so this entry is being refunded in full automatically. Retry it from the event page if it failed.",
      409,
      "EVENT_CANCELLED",
    );
  }
  if (entry.status !== "CONFIRMED" && entry.status !== "REFUND_REQUESTED") {
    throw new RefundError(
      "Only confirmed or refund-requested registrations can be refunded.",
      409,
      "NOT_REFUNDABLE",
    );
  }

  if (!entry.stripePaymentIntentId) {
    const released = await prisma.registration.updateMany({
      where: { id: entry.id, status: { in: REFUNDABLE_STATUSES } },
      data: { ...options.extraData, status: finalStatus },
    });
    if (released.count !== 1) {
      throw new RefundError("This registration changed a moment ago. Refresh and try again.", 409, "STALE");
    }
    if (notify) await notifyAthlete(entry, 0);
    return { method: "free", refundId: null, refundCents: 0 };
  }

  if (isOutsidePolicyRefund(entry)) {
    throw new RefundError(
      "This request is outside the organisation's refund policy. Refund a different amount manually in Stripe if it is being granted as a goodwill exception.",
      409,
      "OUTSIDE_POLICY",
    );
  }
  let refundCents = entryRefundAmountCents(entry);

  const existing = await findEntryRefund(entry.stripePaymentIntentId, entry.id);
  const refund = existing ?? (await refundEntryCharge({
    paymentIntentId: entry.stripePaymentIntentId,
    amountCents: refundCents,
    idempotencyKey: `entry-refund-${entry.id}-${refundCents}`,
    metadata: { registrationId: entry.id, reason: "entry_refund" },
  }));
  if (existing) refundCents = existing.amount;

  const recorded = await prisma.registration.updateMany({
    where: { id: entry.id, status: { in: REFUNDABLE_STATUSES } },
    data: {
      ...options.extraData,
      status: finalStatus,
      stripeRefundId: refund.id,
      refundAmountCents: refundCents,
    },
  });
  if (recorded.count !== 1) {
    return { method: "stripe", refundId: refund.id, refundCents };
  }

  if (notify) await notifyAthlete(entry, refundCents);

  return { method: "stripe", refundId: refund.id, refundCents };
}

async function findEntryRefund(
  paymentIntentId: string,
  registrationId: string,
): Promise<{ id: string; amount: number } | null> {
  const refunds = await getStripe().refunds.list({ payment_intent: paymentIntentId, limit: 100 });
  const match = refunds.data.find(
    (r) =>
      r.metadata?.registrationId === registrationId &&
      r.metadata?.reason === "entry_refund" &&
      r.status !== "failed" &&
      r.status !== "canceled",
  );
  return match ? { id: match.id, amount: match.amount } : null;
}

async function notifyAthlete(entry: RefundEntry, cents: number): Promise<void> {
  if (!entry.userId) return;
  try {
    await prisma.userNotification.create({
      data: {
        userId: entry.userId,
        type: "REFUND_PROCESSED",
        title: "Refund processed",
        body:
          cents > 0
            ? `Your refund of $${(cents / 100).toFixed(2)} for ${entry.event.title} is on its way ` +
              `back to your original payment method. Allow 5 to 10 business days.`
            : `Your entry to ${entry.event.title} has been cancelled and released.`,
        eventId: entry.event.id,
      },
    });
  } catch {
  }
}
