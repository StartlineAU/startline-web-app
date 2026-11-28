import type Stripe from "stripe";
import { getStripe } from "@/lib/stripe";

/**
 * Give back a payment we will not turn into entries.
 *
 * A PaymentIntent can succeed after the order stopped being acceptable: the
 * event filled while the athlete was paying, the price or event changed, or the
 * organisation was suspended. Recording the entry as CANCELLED is not enough on
 * its own, because the money has already been charged (and, for a Connect
 * charge, transferred to the organiser). Nothing else refunds a CANCELLED row,
 * so this does, in full.
 *
 * The transfer to the connected account is reversed. The application fee is not
 * handed to the organiser (refund_application_fee stays off): the platform
 * returns its own share from the fee it collected, so neither side keeps any of
 * the athlete's money.
 *
 * The idempotency key makes a webhook retry safe: Stripe returns the first
 * refund instead of making a second one. The caller records the refusal only
 * after this succeeds, so a failed refund leaves nothing behind that would stop
 * the retry from refunding.
 */
export type RefusedPaymentOutcome =
  /** The card was only authorised. The hold is released and nothing was charged. */
  | { kind: "released" }
  /** The card had been charged, so it was refunded. */
  | { kind: "refunded"; refundId: string }
  /** Nothing was owed: the authorisation had already lapsed or been released. */
  | { kind: "none" };

/**
 * Undo a payment we will not turn into entries, whichever state it is in.
 *
 * Checkout authorises the card and captures only once the entries are saved
 * (#569), so a refused order normally has an uncaptured authorisation and is
 * released, not refunded: the athlete is never charged and no Stripe fee is
 * lost. A PaymentIntent that was already captured (created before manual
 * capture, or captured by a delivery that then failed to commit) is refunded
 * in full as before.
 *
 * An authorised payload is re-read from Stripe first: it is a snapshot, and a
 * redelivery repeats it after the hold was released or the card captured. A
 * captured payment cannot go back to authorised, so that payload is used as is.
 */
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
      // A concurrent delivery released it first. Anything else is real.
      const after = await getStripe().paymentIntents.retrieve(current.id);
      if (after.status === "canceled") return { kind: "none" };
      throw err;
    }
  }
  // Captured, or already released (canceled): refundRefusedPayment refunds
  // only what was actually received, so a released hold comes back as none.
  const refundId = await refundRefusedPayment(current, opts);
  return refundId ? { kind: "refunded", refundId } : { kind: "none" };
}

export async function refundRefusedPayment(
  paymentIntent: Stripe.PaymentIntent,
  opts: {
    /**
     * Return Startline's application fee too. Set when the event was
     * cancelled: Startline gives its fee back on a cancellation
     * (lib/event-cancellation.ts), so a late payment is treated the same.
     */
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
