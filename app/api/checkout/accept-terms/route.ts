import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { getStripe } from "@/lib/stripe";
import { rateLimit } from "@/lib/rate-limit";
import { reportCaught } from "@/lib/error-reporting";
import { pendingOrderIsLive } from "@/lib/pending-order";
import { retrieveCheckoutPaymentIntent } from "@/lib/checkout-client-secret";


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
    if (
      !paymentIntent.metadata?.eventId ||
      paymentIntent.status === "succeeded" ||
      paymentIntent.status === "requires_capture" ||
      paymentIntent.status === "canceled"
    ) {
      return NextResponse.json({ error: "This payment can no longer be changed." }, { status: 409 });
    }

    if (!(await pendingOrderIsLive(paymentIntent.metadata))) {
      return NextResponse.json(
        { error: "This checkout has expired. Go back and start your registration again.", expired: true },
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
