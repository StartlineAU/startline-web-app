import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { getStripe } from "@/lib/stripe";
import { rateLimit } from "@/lib/rate-limit";
import { reportCaught } from "@/lib/error-reporting";
import { retrieveCheckoutPaymentIntent } from "@/lib/checkout-client-secret";
import { isUnpaidIntentStatus, releaseHoldForPaymentIntent } from "@/lib/registration-holds";

// POST /api/checkout/release
//
// The athlete left the pay step without paying: back to their details, or a
// fresh start after the hold ran out. Give the held place back now rather than
// when the hold expires (#639). Otherwise, with one place left, an athlete who
// went back to fix a typo would find the event sold out to their own hold.
//
// The PaymentIntent is cancelled too, so the abandoned card form can never be
// paid. One that is already paid is left alone: the confirm decides that one.
//
// The caller proves the checkout is theirs with the PaymentIntent's client
// secret (lib/checkout-client-secret.ts).

const bodySchema = z.object({
  clientSecret: z.string().min(1).max(255),
});

export async function POST(req: NextRequest) {
  const blocked = await rateLimit(req, { prefix: "checkout-release", limit: 30, windowSeconds: 600 });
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
    if (paymentIntent.status === "canceled") {
      await releaseHoldForPaymentIntent(paymentIntent.id);
      return NextResponse.json({ ok: true });
    }
    if (!isUnpaidIntentStatus(paymentIntent.status)) {
      return NextResponse.json({ error: "This payment has already been made." }, { status: 409 });
    }

    // Cancel first: a hold released while the card form could still be paid
    // would let that payment race someone else for the place.
    await getStripe().paymentIntents.cancel(paymentIntent.id);
    await releaseHoldForPaymentIntent(paymentIntent.id);
    return NextResponse.json({ ok: true });
  } catch (err) {
    console.error("Checkout release error:", err);
    reportCaught(err, "checkout:release");
    // The hold still runs out on its own, so this is never fatal for the athlete.
    return NextResponse.json({ error: "Could not release the held place." }, { status: 503 });
  }
}
