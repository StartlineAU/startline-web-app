import { NextRequest, NextResponse } from "next/server";
import type Stripe from "stripe";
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
import { attachHold, releaseHold, reserveCheckoutHold, secondsToPay } from "@/lib/registration-holds";

export async function POST(req: NextRequest) {
  // Every accepted request creates a Stripe PaymentIntent and holds capacity
  // checks against the database. Turnstile stops bots; this caps one source.
  // Each limiter needs its own prefix: they share the key otherwise, so every
  // attempt counted twice in one window and the longer one never applied.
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

    // Each call creates a PaymentIntent carrying the order's personal details.
    const blocked = await rateLimit(req, { prefix: "checkout-10m", limit: 20, windowSeconds: 600 });
    if (blocked) return blocked;

    const order = await resolveCheckoutOrder(body);
    if (isOrderFailure(order)) {
      return NextResponse.json({ error: order.error }, { status: order.status });
    }

    const {
      event, participants, waveLabels, wavePricing, teams,
      totalCents, platformFeeCents, stripeFeeCents, applicationFeeCents,
      groupRegistration, userSession, athleteName, athleteEmail, hold,
    } = order;

    // Nothing to charge, so there is no PaymentIntent to create. The free path
    // writes the registrations itself once the athlete accepts the terms.
    if (totalCents === 0) {
      return NextResponse.json(
        { error: "This registration is free, so no payment is required.", free: true },
        { status: 400 },
      );
    }

    const stripe = getStripe();

    const participantMetadata: Record<string, string> = {
      participantCount: String(participants.length),
      // Tells the webhook this order carries the "Me" ticket flag, even when
      // the buyer marked none, so it never guesses one (#598).
      [SELF_FLAGS_METADATA_KEY]: "1",
    };
    participants.forEach((participant, index) => {
      participantMetadata[`participant${index}`] = JSON.stringify({
        ...compactOrderParticipant(participant),
        wav: waveLabels[index],
        ...(participant.team != null ? { tm: participant.team } : {}),
      });
    });
    // Team names, indexed by each member's `tm`. The webhook re-checks the
    // grouping against the event's tiers before writing anything.
    if (teams.length > 0) {
      participantMetadata.teams = JSON.stringify(teams.map((t) => t.name));
    }

    const primaryWave = wavePricing[waveLabels[0]];

    // Stripe only permits application_fee_amount alongside a connected account
    // (transfer_data.destination). In dev direct-charge mode there is no
    // connected account, so the charge lands on the platform account with no
    // application fee.
    const isDirectCharge = isDevDirectCharge();
    const useConnect = Boolean(event.organiser.stripeAccountId) && !isDirectCharge;
    const metadata: Record<string, string> = {
      eventId: event.id,
      // Legacy single-tier fields (first ticket's tier); per-ticket truth
      // lives in participantN.wav + wavePricing.
      waveLabel: waveLabels[0],
      wavePricing: JSON.stringify(wavePricing),
      userName: athleteName,
      userEmail: athleteEmail,
      organiserId: event.organiser.id,
      userId: userSession?.sub ?? "",
      ticketPriceCents: String(primaryWave.p),
      platformFeeCents: String(platformFeeCents),
      platformFeeCentsPerTicket: String(primaryWave.f),
      // Informational only: the webhook reads the fee back from the intent's
      // own application_fee_amount, never from metadata.
      stripeFeeCents: String(stripeFeeCents),
      feeStructure: event.feeStructure,
      groupRegistration: groupRegistration ? "true" : "false",
      ...participantMetadata,
    };
    // Hold the places before the athlete sees a card form (#639), under the
    // event lock, so two athletes cannot both start paying for the last one.
    // The check in resolveCheckoutOrder above only failed fast.
    let held: { holdId: string; expiresAt: Date } | null = null;
    if (hold.needsHold) {
      const reserved = await reserveCheckoutHold({
        eventId: event.id,
        cap: event.cap,
        waves: order.waves,
        usedLabels: hold.usedLabels,
        people: participants.length,
        tierUnits: hold.tierUnits,
      });
      if (!reserved.ok) return NextResponse.json({ error: reserved.error }, { status: 409 });
      held = reserved;
    }

    let paymentIntent: Stripe.PaymentIntent;
    try {
      // Personal details stay in our database; Stripe gets an opaque order id.
      // See lib/pending-order.ts.
      const split = splitOrderMetadata(metadata);
      const orderId = await createPendingOrder(event.id, split.private);
      const stripeMetadata = { ...split.stripe, orderId };
      assertMetadataBudget(stripeMetadata);

      paymentIntent = await stripe.paymentIntents.create({
        amount: totalCents,
        currency: "aud",
        // Card-only checkout to match the registration payment design (plain
        // card number / expiry / CVC, no multi-method accordion).
        // @ts-expect-error v23 types describe the newer API; the pinned version still accepts this.
        payment_method_types: ["card"],
        // Authorise now, capture once the order has passed its checks (#569).
        // A capped event holds the place (above), but the event can still
        // change while the athlete pays. Then the authorisation is released
        // instead of the athlete being charged and refunded.
        // lib/paid-order-confirm.ts captures.
        capture_method: "manual",
        ...(useConnect
          ? {
              // Booking fee plus the Stripe fee estimate: Stripe debits its
              // processing fee from the platform, and the organiser absorbs it
              // (#470). The athlete's total is unchanged.
              application_fee_amount: applicationFeeCents,
              transfer_data: { destination: event.organiser.stripeAccountId as string },
            }
          : {}),
        metadata: stripeMetadata,
      });
      if (held) await attachHold(held.holdId, paymentIntent.id);
    } catch (err) {
      // Nothing can pay against this hold, so give the place straight back.
      if (held) await releaseHold(held.holdId).catch(() => undefined);
      throw err;
    }

    return NextResponse.json({
      clientSecret: paymentIntent.client_secret,
      paymentIntentId: paymentIntent.id,
      // The authoritative total. The client displays this rather than its own
      // arithmetic, so it can never show a figure the server disagrees with.
      amount: totalCents / 100,
      platformFee: platformFeeCents / 100,
      participantCount: participants.length,
      // Seconds left to pay before the held place goes back, for the countdown.
      // Relative, so a wrong clock on the athlete's device does not matter.
      // Absent on an uncapped event, which holds nothing and shows no countdown.
      ...(held ? { holdSeconds: secondsToPay(held.expiresAt) } : {}),
    });
  } catch (err) {
    console.error("Checkout error:", err);
    reportCaught(err, "checkout");
    return NextResponse.json({ error: "Failed to create payment." }, { status: 503 });
  }
}
