import { timingSafeEqual } from "node:crypto";
import type Stripe from "stripe";
import { getStripe } from "@/lib/stripe";

const SECRET_SHAPE = /^(pi_[A-Za-z0-9]+)_secret_[A-Za-z0-9]+$/;

/**
 * The PaymentIntent a client secret belongs to, or null when the secret is
 * malformed or does not match. Callers still check `metadata.eventId` to tell
 * a checkout PaymentIntent from any other.
 *
 * The browser proves an order is theirs with the PaymentIntent's client secret,
 * the same credential that lets them confirm it. Checkout works for guests, so
 * there may be no session to check instead. Stripe errors (an unknown id
 * included) are thrown for the caller to report.
 */
export async function retrieveCheckoutPaymentIntent(clientSecret: string): Promise<Stripe.PaymentIntent | null> {
  const match = SECRET_SHAPE.exec(clientSecret);
  if (!match) return null;

  const paymentIntent = await getStripe().paymentIntents.retrieve(match[1]);
  const expected = Buffer.from(paymentIntent.client_secret ?? "");
  const given = Buffer.from(clientSecret);
  if (expected.length !== given.length || !timingSafeEqual(expected, given)) return null;
  return paymentIntent;
}
