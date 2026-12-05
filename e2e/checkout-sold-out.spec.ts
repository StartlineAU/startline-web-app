import { test, expect } from "@playwright/test";
import Stripe from "stripe";
import { PrismaClient } from "@prisma/client";
import { PrismaPg } from "@prisma/adapter-pg";
import { resolve } from "path";

// Like stripe-lifecycle.spec.ts: the spec process does not load .env.local on
// its own, and the suite skips when Stripe is not configured.
if (!process.env.STRIPE_SECRET_KEY) {
  try {
    process.loadEnvFile(resolve(process.cwd(), ".env.local"));
  } catch {
    // .env.local missing (CI): the guard below skips the suite.
  }
}

/**
 * The last place, held and then lost (#569, #639). REAL test-mode Stripe,
 * env-guarded.
 *
 * With one place left, the first athlete's checkout holds it, so a second
 * athlete cannot start checkout. Once the first hold expires, the second can.
 * If the first athlete pays anyway after their hold ran out and the second
 * reaches the webhook first, the first finds the event full: their card
 * authorisation is released and they are never charged. Their confirmation
 * page then says the entry was not confirmed.
 *
 * Prerequisites are the same as stripe-lifecycle.spec.ts: a dev server with
 * STRIPE_SECRET_KEY and STRIPE_WEBHOOK_SECRET, a Stripe-onboarded seed
 * organiser (`pnpm stripe:setup`) and Turnstile unconfigured.
 */
const hasStripe = !!process.env.STRIPE_SECRET_KEY && !!process.env.STRIPE_WEBHOOK_SECRET;

const FIXTURE_EVENT_ID = "test-stripe-e2e-sold-out";
const PRICE = "60.00";

const prisma = new PrismaClient({
  adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL }),
});
const stripe = new Stripe(process.env.STRIPE_SECRET_KEY ?? "sk_test_unset", {
  // @ts-expect-error v23's types only describe the current API; this suite pins the app's version.
  apiVersion: "2026-05-27.dahlia",
});

/** A capped event with exactly one place. */
async function ensureFixture(organiserId: string) {
  const data = {
    status: "APPROVED" as const,
    title: "Sold-out checkout Playwright fixture",
    discipline: "running",
    eventDate: new Date(Date.now() + 7 * 86400000).toISOString().slice(0, 10),
    startTime: "07:30",
    endTime: "17:00",
    venue: "Test Venue",
    city: "Melbourne",
    state: "vic",
    format: "individual",
    level: "open",
    categories: ["Open"],
    cap: 1,
    minAge: 16,
    waves: [{ label: "General", price: PRICE, qty: 1 }],
    registrationType: "startline",
    feeStructure: "athlete",
    photos: [],
  };
  await prisma.event.upsert({
    where: { id: FIXTURE_EVENT_ID },
    update: data,
    create: { id: FIXTURE_EVENT_ID, organiserId, ...data },
  });
  await prisma.registration.deleteMany({ where: { eventId: FIXTURE_EVENT_ID } });
  await prisma.registrationHold.deleteMany({ where: { eventId: FIXTURE_EVENT_ID } });
}

async function postSignedWebhook(paymentIntent: Stripe.PaymentIntent) {
  const payload = JSON.stringify({
    id: `evt_test_${paymentIntent.id}_${Date.now()}`,
    object: "event",
    api_version: "2026-05-27.dahlia",
    created: Math.floor(Date.now() / 1000),
    livemode: false,
    pending_webhooks: 1,
    request: { id: null, idempotency_key: null },
    type: "payment_intent.amount_capturable_updated",
    data: { object: paymentIntent },
  });
  const signature = stripe.webhooks.generateTestHeaderString({
    payload,
    secret: process.env.STRIPE_WEBHOOK_SECRET!,
  });
  return fetch("http://localhost:3000/api/stripe/webhook", {
    method: "POST",
    headers: { "content-type": "application/json", "stripe-signature": signature },
    body: payload,
  });
}

const participant = (firstName: string, lastName: string, email: string) => ({
  firstName,
  lastName,
  dateOfBirth: "1990-01-01",
  gender: "Female",
  email,
  mobile: "0400000000",
  emergencyContactName: "Sam",
  emergencyContactPhone: "0400000001",
  medicalNotes: "",
  estimatedFinish: "",
  waiverAccepted: true,
  waveLabel: "General",
});

test.describe("the last place is held, then sells out mid-checkout (#569, #639)", () => {
  test.skip(!hasStripe, "STRIPE_SECRET_KEY / STRIPE_WEBHOOK_SECRET not set: skipping real Stripe sold-out path");

  test.afterAll(async () => {
    await prisma.registration.deleteMany({ where: { eventId: FIXTURE_EVENT_ID } });
    await prisma.registrationHold.deleteMany({ where: { eventId: FIXTURE_EVENT_ID } });
    await prisma.$disconnect();
  });

  test("two checkouts for the last place: one confirmed and charged, one released and not charged", async ({ page, request }) => {
    const organiser = await prisma.organiser.findUnique({
      where: { email: "sarah.mitchell@startline.test" },
      select: { id: true, stripeAccountId: true, stripeOnboardingComplete: true },
    });
    if (!organiser?.stripeAccountId || !organiser.stripeOnboardingComplete) {
      test.skip(true, "Seed organiser is not Stripe-onboarded: run `pnpm stripe:setup` first");
      return;
    }
    await ensureFixture(organiser.id);

    const post = (identity: string, person: ReturnType<typeof participant>) =>
      request.post("/api/checkout", {
        headers: { Cookie: `__e2e_bypass=${identity}` },
        data: { eventId: FIXTURE_EVENT_ID, waveLabel: "General", participants: [person] },
      });
    const start = async (identity: string, person: ReturnType<typeof participant>) => {
      const res = await post(identity, person);
      if (res.status() === 400 && (await res.text()).includes("human")) {
        test.skip(true, "Turnstile is configured: checkout requires a real token");
      }
      expect(res.status()).toBe(200);
      return (await res.json()) as { paymentIntentId: string; clientSecret: string; holdSeconds?: number };
    };
    const jade = participant("Jade", "Nguyen", "jade.nguyen@startline.test");
    const harper = participant("Harper", "Jones", "harper.jones@startline.test");

    // 1. The first athlete's checkout holds the last place, so the second
    //    cannot start one.
    const first = await start("user", jade);
    expect(first.holdSeconds).toBeGreaterThan(0);
    const blocked = await post("athlete", harper);
    expect(blocked.status()).toBe(409);
    expect((await blocked.json()).error).toBe("This event is sold out.");

    // 2. Once the first hold has run out, the second athlete can.
    await prisma.registrationHold.updateMany({
      where: { paymentIntentId: first.paymentIntentId },
      data: { expiresAt: new Date(Date.now() - 1000) },
    });
    const second = await start("athlete", harper);

    // Both pay. With manual capture the cards are only authorised.
    for (const { paymentIntentId } of [first, second]) {
      const authorised = await stripe.paymentIntents.confirm(paymentIntentId, { payment_method: "pm_card_visa" });
      expect(authorised.status).toBe("requires_capture");
    }

    // 3. The second athlete, whose hold is live, reaches the webhook and takes
    //    the place.
    expect((await postSignedWebhook(await stripe.paymentIntents.retrieve(second.paymentIntentId))).status).toBe(200);
    const taken = await prisma.registration.findMany({ where: { stripePaymentIntentId: second.paymentIntentId } });
    expect(taken.map((row) => row.status)).toEqual(["CONFIRMED"]);
    const charged = await stripe.paymentIntents.retrieve(second.paymentIntentId);
    expect(charged.status).toBe("succeeded");
    expect(charged.amount_received).toBe(charged.amount);
    // Its hold became the entry.
    expect(await prisma.registrationHold.count({ where: { paymentIntentId: second.paymentIntentId } })).toBe(0);

    // 4. The first, whose hold ran out, finds the event full: the
    //    authorisation is released, not captured and refunded, so the athlete
    //    is never charged.
    expect((await postSignedWebhook(await stripe.paymentIntents.retrieve(first.paymentIntentId))).status).toBe(200);
    const refused = await prisma.registration.findMany({ where: { stripePaymentIntentId: first.paymentIntentId } });
    expect(refused.length).toBeGreaterThan(0);
    expect(refused.every((row) => row.status === "CANCELLED" && row.amountCents === 0)).toBe(true);
    expect(refused.every((row) => row.stripeRefundId === null)).toBe(true);
    const released = await stripe.paymentIntents.retrieve(first.paymentIntentId);
    expect(released.status).toBe("canceled");
    expect(released.amount_received).toBe(0);

    // A redelivery changes nothing.
    expect((await postSignedWebhook(released)).status).toBe(200);
    expect(await prisma.registration.count({ where: { eventId: FIXTURE_EVENT_ID, status: "CONFIRMED" } })).toBe(1);

    // 5. Back from the card step, the first athlete is told, and not told
    //    they are entered.
    await page.goto(
      `/events/${FIXTURE_EVENT_ID}/register/confirmation` +
      `?payment_intent=${first.paymentIntentId}&payment_intent_client_secret=${first.clientSecret}&redirect_status=succeeded`,
    );
    await expect(page.getByRole("heading", { name: /entry not\s*confirmed/i })).toBeVisible();
    await expect(page.getByText(/registration\s*confirmed/i)).toHaveCount(0);

    // ...and the second is shown their place.
    await page.goto(
      `/events/${FIXTURE_EVENT_ID}/register/confirmation` +
      `?payment_intent=${second.paymentIntentId}&payment_intent_client_secret=${second.clientSecret}&redirect_status=succeeded`,
    );
    await expect(page.getByRole("heading", { name: /registration\s*confirmed/i })).toBeVisible();
  });
});
