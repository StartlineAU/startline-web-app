import type Stripe from "stripe";
import { getStripe } from "@/lib/stripe";

export type RefusedPaymentOutcome =
  | { kind: "released" }
  | { kind: "refunded"; refundId: string }
  | { kind: "none" };

export async function undoRefusedPayment(
  paymentIntent: Stripe.PaymentIntent,
  opts: { returnApplicationFee?: boolean } = {},
): Promise<RefusedPaymentOutcome> {
  const current = paymentIntent.status === "requires_capture"
    ? await getStripe().paymentIntents.retrieve(paymentIntent.id)
    : paymentIntent;

  if (current.status === "requires_capture") {
    try {
      await getStripe().paymentIntents.cancel(current.id);
      return { kind: "released" };
    } catch (err) {
      const after = await getStripe().paymentIntents.retrieve(current.id);
      if (after.status === "canceled") return { kind: "none" };
      throw err;
    }
  }
  const refundId = await refundRefusedPayment(current, opts);
  return refundId ? { kind: "refunded", refundId } : { kind: "none" };
}

export async function refundRefusedPayment(
  paymentIntent: Stripe.PaymentIntent,
  opts: {
    returnApplicationFee?: boolean;
  } = {},
): Promise<string | null> {
  if (!paymentIntent.amount_received || paymentIntent.amount_received <= 0) return null;

  const refund = await getStripe().refunds.create(
    {
      payment_intent: paymentIntent.id,
      ...(paymentIntent.transfer_data?.destination ? { reverse_transfer: true } : {}),
      ...(opts.returnApplicationFee && paymentIntent.application_fee_amount
        ? { refund_application_fee: true }
        : {}),
      metadata: { reason: "registration_refused" },
    },
    { idempotencyKey: `refused-payment-refund-${paymentIntent.id}` },
  );
  return refund.id;
}
