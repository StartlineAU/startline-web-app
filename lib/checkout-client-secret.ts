import { timingSafeEqual } from "node:crypto";
import type Stripe from "stripe";
import { getStripe } from "@/lib/stripe";

const SECRET_SHAPE = /^(pi_[A-Za-z0-9]+)_secret_[A-Za-z0-9]+$/;

export async function retrieveCheckoutPaymentIntent(clientSecret: string): Promise<Stripe.PaymentIntent | null> {
  const match = SECRET_SHAPE.exec(clientSecret);
  if (!match) return null;

  const paymentIntent = await getStripe().paymentIntents.retrieve(match[1]);
  const expected = Buffer.from(paymentIntent.client_secret ?? "");
  const given = Buffer.from(clientSecret);
  if (expected.length !== given.length || !timingSafeEqual(expected, given)) return null;
  return paymentIntent;
}
