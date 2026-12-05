import { NextRequest, NextResponse } from "next/server";
import { isDevDirectCharge } from "@/lib/stripe-direct-charge";
import { getStripe } from "@/lib/stripe";
import { assertTurnstile } from "@/lib/turnstile";
import { rateLimit } from "@/lib/rate-limit";
import { assertMetadataBudget, SELF_FLAGS_METADATA_KEY } from "@/lib/stripe-webhook";
import { createPendingOrder, splitOrderMetadata } from "@/lib/pending-order";
import {
  checkoutSchema,
  compactOrderParticipant,
  isOrderFailure,
  resolveCheckoutOrder,
} from "@/lib/checkout-order";
import { reportCaught } from "@/lib/error-reporting";

export async function POST(req: NextRequest) {
  const limited = await rateLimit(req, { prefix: "checkout-1m", limit: 20, windowSeconds: 60 });
  if (limited) return limited;

  try {
    const parsedBody = checkoutSchema.safeParse(await req.json());
    if (!parsedBody.success) {
      return NextResponse.json(
        { error: parsedBody.error.issues[0]?.message ?? "Invalid input." },
        { status: 400 },
      );
    }
    const body = parsedBody.data;

    const botBlocked = await assertTurnstile(req, body, "checkout");
    if (botBlocked) return botBlocked;

    const blocked = await rateLimit(req, { prefix: "checkout-10m", limit: 20, windowSeconds: 600 });
    if (blocked) return blocked;

    const order = await resolveCheckoutOrder(body);
    if (isOrderFailure(order)) {
      return NextResponse.json({ error: order.error }, { status: order.status });
    }

    const {
      event, participants, waveLabels, wavePricing, teams,
      totalCents, platformFeeCents, stripeFeeCents, applicationFeeCents,
      groupRegistration, userSession, athleteName, athleteEmail,
    } = order;

    if (totalCents === 0) {
      return NextResponse.json(
        { error: "This registration is free, so no payment is required.", free: true },
        { status: 400 },
      );
    }

    const stripe = getStripe();

    const participantMetadata: Record<string, string> = {
      participantCount: String(participants.length),
      [SELF_FLAGS_METADATA_KEY]: "1",
    };
    participants.forEach((participant, index) => {
      participantMetadata[`participant${index}`] = JSON.stringify({
        ...compactOrderParticipant(participant),
        wav: waveLabels[index],
        ...(participant.team != null ? { tm: participant.team } : {}),
      });
    });
    if (teams.length > 0) {
      participantMetadata.teams = JSON.stringify(teams.map((t) => t.name));
    }

    const primaryWave = wavePricing[waveLabels[0]];

    const isDirectCharge = isDevDirectCharge();
    const useConnect = Boolean(event.organiser.stripeAccountId) && !isDirectCharge;
    const metadata: Record<string, string> = {
      eventId: event.id,
      waveLabel: waveLabels[0],
      wavePricing: JSON.stringify(wavePricing),
      userName: athleteName,
      userEmail: athleteEmail,
      organiserId: event.organiser.id,
      userId: userSession?.sub ?? "",
      ticketPriceCents: String(primaryWave.p),
      platformFeeCents: String(platformFeeCents),
      platformFeeCentsPerTicket: String(primaryWave.f),
      stripeFeeCents: String(stripeFeeCents),
      feeStructure: event.feeStructure,
      groupRegistration: groupRegistration ? "true" : "false",
      ...participantMetadata,
    };
    const split = splitOrderMetadata(metadata);
    const orderId = await createPendingOrder(event.id, split.private);
    const stripeMetadata = { ...split.stripe, orderId };
    assertMetadataBudget(stripeMetadata);

    const paymentIntent = await stripe.paymentIntents.create({
      amount: totalCents,
      currency: "aud",
      // @ts-expect-error v23 types describe the newer API; the pinned version still accepts this.
      payment_method_types: ["card"],
      capture_method: "manual",
      ...(useConnect
        ? {
            application_fee_amount: applicationFeeCents,
            transfer_data: { destination: event.organiser.stripeAccountId as string },
          }
        : {}),
      metadata: stripeMetadata,
    });

    return NextResponse.json({
      clientSecret: paymentIntent.client_secret,
      paymentIntentId: paymentIntent.id,
      amount: totalCents / 100,
      platformFee: platformFeeCents / 100,
      participantCount: participants.length,
    });
  } catch (err) {
    console.error("Checkout error:", err);
    reportCaught(err, "checkout");
    return NextResponse.json({ error: "Failed to create payment." }, { status: 503 });
  }
}
