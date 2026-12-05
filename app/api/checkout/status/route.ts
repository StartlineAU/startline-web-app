import { NextRequest, NextResponse } from "next/server";
import type Stripe from "stripe";
import { z } from "zod";
import prisma from "@/lib/prisma";
import { getStripe } from "@/lib/stripe";
import { rateLimit } from "@/lib/rate-limit";
import { retrieveCheckoutPaymentIntent } from "@/lib/checkout-client-secret";
import { confirmPaidOrder } from "@/lib/paid-order-confirm";


const bodySchema = z.object({
  clientSecret: z.string().min(1).max(255),
});

export type CheckoutStatus =
  | { state: "confirmed" }
  | { state: "pending" }
  | { state: "not_confirmed"; charged: boolean; message: string };

const NOT_CONFIRMED_MESSAGE =
  "We couldn't confirm your entry: the event may have filled or changed while you were paying. We've emailed you the details.";

const NOT_PAID_MESSAGE =
  "Your payment didn't go through, so you haven't been charged and no entry was made. Go back to the event to try again.";

const WEBHOOK_HEAD_START_MS = 10_000;

async function webhookHadItsHeadStart(paymentIntent: Stripe.PaymentIntent): Promise<boolean> {
  const chargeId = typeof paymentIntent.latest_charge === "string"
    ? paymentIntent.latest_charge
    : paymentIntent.latest_charge?.id;
  if (!chargeId) return true;
  const charge = await getStripe().charges.retrieve(chargeId);
  return Date.now() - charge.created * 1000 >= WEBHOOK_HEAD_START_MS;
}

export async function POST(req: NextRequest) {
  const blocked = await rateLimit(req, { prefix: "checkout-status", limit: 90, windowSeconds: 600 });
  if (blocked) return blocked;

  const parsed = bodySchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ error: "Invalid payment reference." }, { status: 400 });
  }

  try {
    const paymentIntent = await retrieveCheckoutPaymentIntent(parsed.data.clientSecret);
    if (!paymentIntent || !paymentIntent.metadata?.eventId) {
      return NextResponse.json({ error: "Invalid payment reference." }, { status: 400 });
    }

    const paid = paymentIntent.status === "requires_capture" || paymentIntent.status === "succeeded";
    let refusal: string | null = null;
    if (paid) {
      const recorded = await prisma.registration.count({ where: { stripePaymentIntentId: paymentIntent.id } });
      if (recorded === 0) {
        try {
          if (await webhookHadItsHeadStart(paymentIntent)) {
            refusal = await confirmPaidOrder(paymentIntent);
          }
        } catch (err) {
          console.error("Checkout status confirm failed:", paymentIntent.id, err);
        }
      }
    }

    const rows = await prisma.registration.findMany({
      where: { stripePaymentIntentId: paymentIntent.id },
      select: { status: true },
    });
    if (rows.some((row) => row.status === "CONFIRMED")) {
      return NextResponse.json({ state: "confirmed" } satisfies CheckoutStatus);
    }
    if (rows.length > 0 || refusal || paymentIntent.status === "canceled") {
      const current = paymentIntent.status === "requires_capture"
        ? (await retrieveCheckoutPaymentIntent(parsed.data.clientSecret)) ?? paymentIntent
        : paymentIntent;
      const charged = current.status === "succeeded";
      return NextResponse.json({
        state: "not_confirmed",
        charged,
        message: refusal ?? (rows.length > 0 ? NOT_CONFIRMED_MESSAGE : NOT_PAID_MESSAGE),
      } satisfies CheckoutStatus);
    }
    if (paymentIntent.status === "requires_payment_method") {
      return NextResponse.json({
        state: "not_confirmed",
        charged: false,
        message: NOT_PAID_MESSAGE,
      } satisfies CheckoutStatus);
    }
    return NextResponse.json({ state: "pending" } satisfies CheckoutStatus);
  } catch (err) {
    console.error("Checkout status error:", err);
    return NextResponse.json({ error: "Could not check your payment. Please try again." }, { status: 503 });
  }
}
