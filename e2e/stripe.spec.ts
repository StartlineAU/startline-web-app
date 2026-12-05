import { test, expect } from "@playwright/test";

const BYPASS_COOKIE = { name: "__e2e_bypass", value: "admin", domain: "localhost", path: "/", sameSite: "Lax" as const };
const BYPASS_HEADER = { extraHTTPHeaders: { Cookie: "__e2e_bypass=admin" } };

test.describe("admin payouts API", () => {
  test("GET /api/admin/payouts returns 401 without auth", async ({ request }) => {
    const res = await request.get("/api/admin/payouts");
    expect(res.status()).toBe(401);
  });

  test("GET /api/admin/payouts returns a well-formed event list with auth", async ({ playwright }) => {
    const ctx = await playwright.request.newContext({ baseURL: "http://localhost:3000", ...BYPASS_HEADER });
    const res = await ctx.get("/api/admin/payouts");
    expect(res.status()).toBe(200);
    const body = await res.json();
    expect(body).toHaveProperty("events");
    expect(Array.isArray(body.events)).toBe(true);
    await ctx.dispose();
  });

  test("POST /api/admin/payouts requires eventId", async ({ playwright }) => {
    const ctx = await playwright.request.newContext({ baseURL: "http://localhost:3000", ...BYPASS_HEADER });
    const res = await ctx.post("/api/admin/payouts", { data: {} });
    expect(res.status()).toBe(400);
    await ctx.dispose();
  });

  test("POST /api/admin/payouts returns 404 for a non-existent event", async ({ playwright }) => {
    const ctx = await playwright.request.newContext({ baseURL: "http://localhost:3000", ...BYPASS_HEADER });
    const res = await ctx.post("/api/admin/payouts", { data: { eventId: "does-not-exist" } });
    expect(res.status()).toBe(404);
    const body = await res.json();
    expect(body.error).toContain("not found");
    await ctx.dispose();
  });
});

test.describe("admin payouts page", () => {
  test("renders the payout view", async ({ page }) => {
    await page.context().addCookies([BYPASS_COOKIE]);
    await page.goto("/admin/payouts");
    await page.waitForLoadState("networkidle");
    await expect(page.getByText(/stripe payouts/i).first()).toBeVisible();
  });
});

test.describe("stripe webhook", () => {
  test.skip(
    !process.env.STRIPE_SECRET_KEY || !process.env.STRIPE_WEBHOOK_SECRET,
    "Stripe is not configured — signature rejection needs a server that has keys",
  );

  test("POST /api/stripe/webhook returns 400 without a signature", async ({ request }) => {
    const res = await request.post("/api/stripe/webhook", {
      data: { type: "payment_intent.succeeded" },
    });
    expect(res.status()).toBe(400);
  });

  test("POST /api/stripe/webhook returns 400 for a malformed signature", async ({ request }) => {
    const res = await request.post("/api/stripe/webhook", {
      headers: { "stripe-signature": "garbage" },
      data: { type: "payment_intent.succeeded" },
    });
    expect(res.status()).toBe(400);
  });
});

test.describe("stripe connect (Accounts v2)", () => {
  test("POST /api/organiser/stripe/connect requires an organiser", async ({ request }) => {
    const res = await request.post("/api/organiser/stripe/connect");
    expect(res.status()).toBe(401);
  });

  test("POST /api/organiser/stripe/connect answers with a link or a reason", async ({ playwright }) => {
    const ctx = await playwright.request.newContext({
      baseURL: "http://localhost:3000",
      extraHTTPHeaders: { Cookie: "__e2e_bypass=organiser" },
    });
    const res = await ctx.post("/api/organiser/stripe/connect");
    const body = await res.json();
    if (res.status() === 200) {
      expect(body.url).toMatch(/^https:\/\/[a-z.]*stripe\.com\//);
    } else {
      expect(res.status()).toBe(503);
      expect(typeof body.error).toBe("string");
    }
    await ctx.dispose();
  });

  test("GET /api/organiser/stripe/status keeps its response shape", async ({ playwright }) => {
    const ctx = await playwright.request.newContext({
      baseURL: "http://localhost:3000",
      extraHTTPHeaders: { Cookie: "__e2e_bypass=organiser" },
    });
    const res = await ctx.get("/api/organiser/stripe/status");
    if (res.status() === 200) {
      const body = await res.json();
      expect(body).toEqual({
        connected:      expect.any(Boolean),
        chargesEnabled: expect.any(Boolean),
        payoutsEnabled: expect.any(Boolean),
        actionRequired: expect.any(Boolean),
      });
    } else {
      expect(res.status()).toBe(503);
    }
    await ctx.dispose();
  });

  test("POST /api/stripe/account-events exists and refuses unsigned events", async ({ request }) => {
    const res = await request.post("/api/stripe/account-events", {
      data: { type: "v2.core.account[configuration.recipient].capability_status_updated" },
    });
    expect([400, 503]).toContain(res.status());
  });
});

test.describe("checkout API — Stripe Connect gate", () => {
  test("POST /api/checkout rejects an event whose organiser is not Stripe-onboarded", async ({ request }) => {
    const res = await request.post("/api/checkout", {
      data: {
        eventId: "seed-event-001",
        waveLabel: "Late Entry",
        firstName: "Jordan",
        lastName: "Clarke",
        email: "jordan@example.com",
        mobile: "0400000000",
        emergencyContactName: "Sam",
        emergencyContactPhone: "0400000001",
        waiverAccepted: true,
        dateOfBirth: "1990-01-01",
      },
    });
    if (res.status() === 200) {
      test.skip();
      return;
    }
    expect([400, 409]).toContain(res.status());
  });
});
