import Stripe from "stripe";
import { loadEnv } from "./lib/env.mjs";
import { STRIPE_API_VERSION } from "./lib/stripe-test.mjs";

const EVENT_TYPES = [
  "v2.core.account[configuration.merchant].capability_status_updated",
  "v2.core.account[configuration.recipient].capability_status_updated",
  "v2.core.account[requirements].updated",
];

loadEnv();

const baseUrl = process.argv[2];
const key = process.env.STRIPE_SECRET_KEY;

if (!baseUrl || !/^https:\/\//.test(baseUrl)) {
  console.error("Pass the environment's https base URL, e.g. https://startlineau.com");
  process.exit(1);
}
if (!key) {
  console.error("Set STRIPE_SECRET_KEY to the key of the Stripe mode this destination belongs to.");
  process.exit(1);
}

const stripe = new Stripe(key, { apiVersion: STRIPE_API_VERSION });
const url = new URL("/api/stripe/account-events", baseUrl).toString();

const destination = await stripe.v2.core.eventDestinations.create({
  name:             "startline-account-events",
  description:      "Accounts v2 onboarding status for organiser accounts",
  type:             "webhook_endpoint",
  event_payload:    "thin",
  enabled_events:   EVENT_TYPES,
  events_from:      ["@self", "@accounts"],
  webhook_endpoint: { url },
  include:          ["webhook_endpoint.signing_secret", "webhook_endpoint.url"],
});

console.log(`Created ${destination.id} -> ${destination.webhook_endpoint?.url}`);
console.log(`Mode: ${key.startsWith("sk_live_") ? "live" : "test"}`);
console.log(`Signing secret: ${destination.webhook_endpoint?.signing_secret}`);
