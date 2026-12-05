import { NextRequest, NextResponse } from "next/server";
import Stripe from "stripe";
import prisma from "@/lib/prisma";
import { getStripe } from "@/lib/stripe";
import { confirmPaidOrder } from "@/lib/paid-order-confirm";
import { syncChargeRefunds, syncDispute } from "@/lib/payment-adjustments";
import { reportCaught } from "@/lib/error-reporting";

function getWebhookSecret(): string {
  const secret = process.env.STRIPE_WEBHOOK_SECRET;
  if (!secret) throw new Error("STRIPE_WEBHOOK_SECRET is not configured.");
  return secret;
}

/**
 * Verifies a delivery from either of the two endpoints that share this URL.
 *
 * Stripe sends a connected account's events (a v1 organiser's account.updated)
 * only to a Connect-scope endpoint, never to the platform's own endpoint, and
 * each endpoint signs with its own secret. STRIPE_CONNECT_WEBHOOK_SECRET is
 * that second endpoint's secret (#607). Without it only platform events verify.
 */
function constructWebhookEvent(stripe: Stripe, body: string, signature: string): Stripe.Event {
  try {
    return stripe.webhooks.constructEvent(body, signature, getWebhookSecret());
  } catch (err) {
    const connectSecret = process.env.STRIPE_CONNECT_WEBHOOK_SECRET;
    if (!connectSecret) throw err;
    const event = stripe.webhooks.constructEvent(body, signature, connectSecret);
    // A Connect endpoint only ever delivers connected accounts' events.
    if (!event.account) throw new Error("Connect endpoint delivered a platform event.");
    return event;
  }
}

export async function POST(req: NextRequest) {
  try {
    const body = await req.text();
    const signature = req.headers.get("stripe-signature") ?? "";

    const stripe = getStripe();
    let event: Stripe.Event;

    try {
      event = constructWebhookEvent(stripe, body, signature);
    } catch {
      return NextResponse.json({ error: "Invalid signature." }, { status: 400 });
    }

    // A v1 organiser's account.updated is a Connect event, so Stripe always
    // sets event.account on it. It has to run before the guard below, or a
    // v1 organiser who closes the tab mid-onboarding is never marked ready
    // (#607). Only trust it for the account that sent it.
    if (event.type === "account.updated") {
      const account = event.data.object as Stripe.Account;
      if (!event.account || account.id === event.account) {
        await handleAccountUpdated(account);
      }
      return NextResponse.json({ received: true });
    }

    // Any other event from a connected account describes that account's own
    // payments, not a checkout on the platform. This endpoint only handles the
    // platform's.
    if (event.account) return NextResponse.json({ received: true });

    switch (event.type) {
      // Checkout authorises the card and captures it once the entries are saved
      // (#569), so a new order arrives here as amount_capturable_updated. The
      // succeeded event that follows our own capture finds the entries already
      // written and does nothing; it still confirms a payment that was captured
      // before manual capture shipped.
      case "payment_intent.amount_capturable_updated":
      case "payment_intent.succeeded":
        await confirmPaidOrder(event.data.object as Stripe.PaymentIntent);
        break;
      // A declined or abandoned card attempt. Nothing was authorised and no
      // entry exists, so this only records why, for diagnosing staging builds.
      // It must not write a registration: PaymentSheet keeps the intent open so
      // the athlete can retry with another card.
      case "payment_intent.payment_failed":
        logFailedPayment(event.data.object as Stripe.PaymentIntent);
        break;
      // Refunds and disputes made in Stripe rather than through Startline (#550).
      case "charge.refunded":
        await syncChargeRefunds(event.data.object as Stripe.Charge);
        break;
      case "charge.dispute.created":
      case "charge.dispute.closed":
        await syncDispute(event.data.object as Stripe.Dispute);
        break;
      default:
        break;
    }

    return NextResponse.json({ received: true });
  } catch (err) {
    console.error("Stripe webhook error:", err);
    reportCaught(err, "stripe:webhook");
    return NextResponse.json({ error: "Webhook handler failed." }, { status: 500 });
  }
}

/**
 * A failed card attempt leaves no trace in the database: the webhook only
 * creates entries from an authorisation, and PaymentSheet lets the athlete try
 * another card on the same intent. Log enough to tell a staging decline from a
 * broken card form, but never the buyer's details or anything from the card.
 */
function logFailedPayment(paymentIntent: Stripe.PaymentIntent): void {
  const error = paymentIntent.last_payment_error;
  console.warn("PaymentIntent failed:", {
    paymentIntentId: paymentIntent.id,
    eventId: paymentIntent.metadata?.eventId ?? null,
    code: error?.code ?? null,
    declineCode: error?.decline_code ?? null,
  });
}

async function handleAccountUpdated(account: Stripe.Account) {
  const chargesEnabled = account.charges_enabled ?? false;
  const payoutsEnabled = account.payouts_enabled ?? false;

  if (chargesEnabled && payoutsEnabled) {
    await prisma.organiser.updateMany({
      where: { stripeAccountId: account.id, stripeOnboardingComplete: false },
      data: { stripeOnboardingComplete: true },
    });
  }
}
