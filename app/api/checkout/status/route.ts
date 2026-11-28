import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import prisma from "@/lib/prisma";
import { rateLimit } from "@/lib/rate-limit";
import { retrieveCheckoutPaymentIntent } from "@/lib/checkout-client-secret";
import { confirmPaidOrder } from "@/lib/paid-order-confirm";

// POST /api/checkout/status
//
// What became of a paid order once the athlete confirmed the card. Checkout
// only authorises the card (#569); the entry is saved and the card captured
// by lib/paid-order-confirm.ts, normally from the Stripe webhook a second or
// two later. The pay step and the 3-D Secure return page poll this until it
// says confirmed or not confirmed.
//
// While the order is still waiting it runs the same confirmation itself, so a
// late or missing webhook delivery does not leave the athlete on a spinner.
// That is safe for the same reason a webhook redelivery is: the confirmation
// is idempotent on the PaymentIntent, under the event lock.
//
// The caller proves the order is theirs with the PaymentIntent's client secret,
// sent in the body rather than the URL so it stays out of access logs.

const bodySchema = z.object({
  clientSecret: z.string().min(1).max(255),
});

export type CheckoutStatus =
  | { state: "confirmed" }
  | { state: "pending" }
  | { state: "not_confirmed"; charged: boolean; message: string };

const NOT_CONFIRMED_MESSAGE =
  "We couldn't confirm your entry: the event may have filled or changed while you were paying. We've emailed you the details.";

export async function POST(req: NextRequest) {
  // A poll every couple of seconds for up to a minute, with room for a retry.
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
          refusal = await confirmPaidOrder(paymentIntent);
        } catch (err) {
          // The webhook will get there. Report pending and let the next poll look.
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
    if (rows.length > 0 || paymentIntent.status === "canceled") {
      // A refused order: its rows are the CANCELLED claim. It was charged (and
      // is being refunded) only if the card was captured before the refusal.
      // An authorised intent read above may have been released since.
      const current = paymentIntent.status === "requires_capture"
        ? (await retrieveCheckoutPaymentIntent(parsed.data.clientSecret)) ?? paymentIntent
        : paymentIntent;
      const charged = current.status === "succeeded";
      return NextResponse.json({
        state: "not_confirmed",
        charged,
        message: refusal ?? NOT_CONFIRMED_MESSAGE,
      } satisfies CheckoutStatus);
    }
    return NextResponse.json({ state: "pending" } satisfies CheckoutStatus);
  } catch (err) {
    console.error("Checkout status error:", err);
    return NextResponse.json({ error: "Could not check your payment. Please try again." }, { status: 503 });
  }
}
