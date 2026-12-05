import Stripe from "stripe";

let _stripe: Stripe | null = null;

export function isStripeConfigured(): boolean {
  return Boolean(process.env.STRIPE_SECRET_KEY?.trim());
}

export function getStripe(): Stripe {
  if (_stripe) return _stripe;
  const key = process.env.STRIPE_SECRET_KEY;
  if (!key) throw new Error("STRIPE_SECRET_KEY is not configured.");
  // @ts-expect-error v23's types only describe the current API version.
  _stripe = new Stripe(key, { apiVersion: "2026-05-27.dahlia", timeout: 15_000, maxNetworkRetries: 2 });
  return _stripe;
}
