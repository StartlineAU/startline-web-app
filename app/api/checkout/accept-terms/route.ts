import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { getStripe } from "@/lib/stripe";
import { rateLimit } from "@/lib/rate-limit";
import { reportCaught } from "@/lib/error-reporting";
import { pendingOrderIsLive } from "@/lib/pending-order";
import { retrieveCheckoutPaymentIntent } from "@/lib/checkout-client-secret";
import { holdAllowsPayment } from "@/lib/registration-holds";

// POST /api/checkout/accept-terms
//
// The review step calls this when the athlete has ticked the terms and waiver
// and pressed pay, just before the card is charged. It stamps the time on the
// PaymentIntent, and the webhook stores the entry's waiverAccepted from that
// stamp rather than assuming it.
//
// The caller proves the payment is theirs with the PaymentIntent's client
// secret (lib/checkout-client-secret.ts).

const bodySchema = z.object({
  clientSecret: z.string().min(1).max(255),
});

export async function POST(req: NextRequest) {
  const blocked = await rateLimit(req, { prefix: "accept-terms", limit: 20, windowSeconds: 600 });
  if (blocked) return blocked;

  const parsed = bodySchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ error: "Invalid payment reference." }, { status: 400 });
  }

  try {
    const paymentIntent = await retrieveCheckoutPaymentIntent(parsed.data.clientSecret);
    if (!paymentIntent) {
      return NextResponse.json({ error: "Invalid payment reference." }, { status: 400 });
    }
    const paymentIntentId = paymentIntent.id;
    const stripe = getStripe();
    // Only a checkout PaymentIntent the athlete has not confirmed yet. An
    // authorised one (requires_capture) is already paid for, just not captured.
    if (
      !paymentIntent.metadata?.eventId ||
      paymentIntent.status === "succeeded" ||
      paymentIntent.status === "requires_capture" ||
      paymentIntent.status === "canceled"
    ) {
      return NextResponse.json({ error: "This payment can no longer be changed." }, { status: 409 });
    }

    // The participant details behind this payment expire. Paying after that
    // would only be refunded, so stop here and have them start again.
    if (!(await pendingOrderIsLive(paymentIntent.metadata))) {
      return NextResponse.json(
        { error: "This checkout has expired. Go back and start your registration again.", expired: true },
        { status: 409 },
      );
    }

    // The place held for this checkout has run out (#639), or is about to:
    // paying now could only be refused, so have them start again. Starting
    // again takes a fresh hold if the place is still free.
    if (!(await holdAllowsPayment(paymentIntentId))) {
      return NextResponse.json(
        { error: "Your held place has expired. Start again to check it's still available.", expired: true },
        { status: 409 },
      );
    }

    if (!paymentIntent.metadata.termsAcceptedAt) {
      await stripe.paymentIntents.update(paymentIntentId, {
        metadata: { termsAcceptedAt: new Date().toISOString() },
      });
    }
    return NextResponse.json({ ok: true });
  } catch (err) {
    console.error("Accept terms error:", err);
    reportCaught(err, "checkout:accept-terms");
    return NextResponse.json({ error: "Could not record your acceptance. Please try again." }, { status: 503 });
  }
}
