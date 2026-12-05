import { NextRequest, NextResponse } from "next/server";
import Stripe from "stripe";
import prisma from "@/lib/prisma";
import { getStripe } from "@/lib/stripe";
import { confirmPaidOrder } from "@/lib/paid-order-confirm";
import { syncChargeRefunds, syncDispute } from "@/lib/payment-adjustments";
import { handleRefundUpdated } from "@/lib/refund-failures";
import { reportCaught } from "@/lib/error-reporting";

function getWebhookSecret(): string {
  const secret = process.env.STRIPE_WEBHOOK_SECRET;
  if (!secret) throw new Error("STRIPE_WEBHOOK_SECRET is not configured.");
  return secret;
}

function constructWebhookEvent(stripe: Stripe, body: string, signature: string): Stripe.Event {
  try {
    return stripe.webhooks.constructEvent(body, signature, getWebhookSecret());
  } catch (err) {
    const connectSecret = process.env.STRIPE_CONNECT_WEBHOOK_SECRET;
    if (!connectSecret) throw err;
    const event = stripe.webhooks.constructEvent(body, signature, connectSecret);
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

    if (event.type === "account.updated") {
      const account = event.data.object as Stripe.Account;
      if (!event.account || account.id === event.account) {
        await handleAccountUpdated(account);
      }
      return NextResponse.json({ received: true });
    }

    if (event.account) return NextResponse.json({ received: true });

    switch (event.type) {
      case "payment_intent.amount_capturable_updated":
      case "payment_intent.succeeded":
        await confirmPaidOrder(event.data.object as Stripe.PaymentIntent);
        break;
      case "charge.refunded":
        await syncChargeRefunds(event.data.object as Stripe.Charge);
        break;
      case "charge.refund.updated":
        await handleRefundUpdated(event.data.object as Stripe.Refund);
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
