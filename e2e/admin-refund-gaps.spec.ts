import { test, expect } from "@playwright/test";
import { PrismaClient } from "@prisma/client";
import { PrismaPg } from "@prisma/adapter-pg";
import { adminLogin, ensureDatabaseUrl } from "./helpers";

// The admin side of #636 on /admin/payouts:
// - a refund Stripe accepted and then reported failed (charge.refund.updated)
//   is listed until an admin resolves it with a note;
// - what an organiser owes after payout (a refund or lost dispute in Stripe)
//   is shown per event until an admin marks it recovered.
// The rows are seeded straight into the database: the webhook that writes them
// is covered by unit tests, and needs a signed Stripe delivery.

ensureDatabaseUrl();

const prisma = new PrismaClient({
  adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL }),
});

const BASE_URL = process.env.E2E_BASE_URL ?? "http://localhost:3000";
const EVENT_ID = "e2e-refund-gaps";
const EVENT_TITLE = "E2E Refund Gaps Fixture";
const FAILED_ID = "e2e-refund-gaps-failed";
const ADJUSTMENTS = {
  refund: "re_e2e_refund_gaps_after_payout",
  dispute: "du_e2e_refund_gaps_lost",
  beforePayout: "re_e2e_refund_gaps_before_payout",
  failed: "re_e2e_refund_gaps_failed_after_payout",
};

async function cleanup() {
  await prisma.adminAuditLog.deleteMany({ where: { targetId: { in: [EVENT_ID, FAILED_ID] } } });
  await prisma.paymentAdjustment.deleteMany({ where: { eventId: EVENT_ID } });
  await prisma.registration.deleteMany({ where: { eventId: EVENT_ID } });
  await prisma.event.deleteMany({ where: { id: EVENT_ID } });
}

test.beforeEach(async () => {
  await cleanup();
  const apex = await prisma.organiser.findFirst({ where: { orgName: "Apex Endurance Events" }, select: { id: true } });
  expect(apex, "seeded Apex organiser should exist").toBeTruthy();
  const organiserId = apex!.id;

  // Finished and paid out a week ago.
  const startsAt = new Date(Date.now() - 10 * 24 * 60 * 60 * 1000);
  await prisma.event.create({
    data: {
      id: EVENT_ID,
      organiserId,
      status: "ARCHIVED",
      title: EVENT_TITLE,
      discipline: "running",
      eventDate: startsAt.toISOString().slice(0, 10),
      startTime: "07:30",
      endTime: "12:00",
      timeZone: "Australia/Sydney",
      startsAtUtc: startsAt,
      endsAtUtc: new Date(startsAt.getTime() + 4 * 60 * 60 * 1000),
      venue: "Test Venue",
      city: "Sydney",
      state: "nsw",
      format: "individual",
      level: "open",
      categories: [],
      waves: [{ label: "General", price: "45" }],
      photos: [],
      registrationType: "startline",
      feeStructure: "athlete",
      payoutTriggered: true,
      payoutAmountCents: 9000,
      payoutAt: new Date(startsAt.getTime() + 3 * 24 * 60 * 60 * 1000),
    },
  });

  // A refund Stripe accepted, then failed because the card was closed.
  await prisma.registration.create({
    data: {
      id: FAILED_ID,
      eventId: EVENT_ID,
      organiserId,
      athleteName: "Failed Refund Athlete",
      athleteEmail: "failed-refund@startline.test",
      waveLabel: "General",
      amountCents: 4500,
      platformFeeCents: 323,
      feeStructure: "athlete",
      status: "REFUNDED",
      refundAmountCents: 4823,
      stripePaymentIntentId: "pi_e2e_refund_gaps",
      stripeRefundId: "re_e2e_refund_gaps_failed",
      refundFailedAt: new Date(),
      refundFailureReason: "expired_or_canceled_card",
    },
  });

  await prisma.paymentAdjustment.createMany({
    data: [
      // Owed: a dashboard refund after payout, and a lost dispute with its fee.
      { stripeObjectId: ADJUSTMENTS.refund, kind: "REFUND", eventId: EVENT_ID, stripePaymentIntentId: "pi_e2e_a", amountCents: 4823, afterPayout: true },
      { stripeObjectId: ADJUSTMENTS.dispute, kind: "DISPUTE", disputeStatus: "LOST", eventId: EVENT_ID, stripePaymentIntentId: "pi_e2e_b", amountCents: 4823, feeCents: 2500, afterPayout: true },
      // Not owed: taken off the payout before it ran.
      { stripeObjectId: ADJUSTMENTS.beforePayout, kind: "REFUND", eventId: EVENT_ID, stripePaymentIntentId: "pi_e2e_c", amountCents: 9999, unallocatedCents: 9999, afterPayout: false },
      // Not owed: a refund after payout that then failed, so no money left.
      { stripeObjectId: ADJUSTMENTS.failed, kind: "REFUND", eventId: EVENT_ID, stripePaymentIntentId: "pi_e2e_d", amountCents: 7777, afterPayout: true, refundFailedAt: new Date() },
    ],
  });
});

test.afterAll(async () => {
  await cleanup();
  await prisma.$disconnect();
});

test("a failed refund is listed with its reason until an admin resolves it with a note", async ({ page }) => {
  await adminLogin(page);
  await page.goto("/admin/payouts");

  const row = page.getByTestId("failed-refund").filter({ hasText: "Failed Refund Athlete" });
  await expect(row).toBeVisible({ timeout: 15000 });
  await expect(row).toContainText("$48.23");
  await expect(row).toContainText("the card is expired or cancelled");
  await expect(row).toContainText(EVENT_TITLE);

  // Resolving needs a note saying how the athlete was paid back.
  const resolve = row.getByRole("button", { name: "Mark resolved" });
  await expect(resolve).toBeDisabled();
  await row.getByLabel("How Failed Refund Athlete was paid back").fill("Bank transfer, ref E2E-1.");
  await resolve.click();

  await expect(page.getByTestId("failed-refund").filter({ hasText: "Failed Refund Athlete" })).toHaveCount(0, { timeout: 15000 });
  const entry = await prisma.registration.findUnique({ where: { id: FAILED_ID } });
  expect(entry?.status).toBe("REFUNDED");
  expect(entry?.refundFailedAt).not.toBeNull();
  expect(entry?.refundFailureResolvedAt).not.toBeNull();
  const audit = await prisma.adminAuditLog.findFirst({ where: { targetId: FAILED_ID, action: "REFUND_FAILURE_RESOLVED" } });
  expect(audit?.meta).toMatchObject({ note: "Bank transfer, ref E2E-1." });
});

test("resolving a failed refund without a note is refused", async () => {
  const res = await fetch(`${BASE_URL}/api/admin/payouts/failed-refunds`, {
    method: "POST",
    headers: { Cookie: "__e2e_bypass=admin", "Content-Type": "application/json" },
    body: JSON.stringify({ registrationId: FAILED_ID, note: "" }),
  });
  expect(res.status).toBe(400);
  const entry = await prisma.registration.findUnique({ where: { id: FAILED_ID } });
  expect(entry?.refundFailureResolvedAt).toBeNull();
});

test("the amount an organiser owes after payout shows per event and drops as it is recovered", async ({ page }) => {
  await adminLogin(page);
  await page.goto("/admin/payouts");

  const event = page.getByTestId("owed-event").filter({ hasText: EVENT_TITLE });
  await expect(event).toBeVisible({ timeout: 15000 });
  // $48.23 refund + $48.23 lost dispute + $25.00 dispute fee. The refund
  // taken off before payout, and the one that failed, are not owed.
  await expect(event).toContainText("Apex Endurance Events");
  await expect(event).toContainText("$121.46");
  await expect(event).toContainText(ADJUSTMENTS.refund);
  await expect(event).not.toContainText(ADJUSTMENTS.beforePayout);
  await expect(event).not.toContainText(ADJUSTMENTS.failed);

  const refundLine = event.locator("li").filter({ hasText: ADJUSTMENTS.refund });
  await refundLine.getByRole("button", { name: "Mark recovered" }).click();

  await expect(event).toContainText("owes $73.23 of $121.46 ($48.23 recovered)", { timeout: 15000 });
  await expect(event).not.toContainText(ADJUSTMENTS.refund);
  const recovered = await prisma.paymentAdjustment.findUnique({ where: { stripeObjectId: ADJUSTMENTS.refund } });
  expect(recovered?.recoveredAt).not.toBeNull();

  const disputeLine = event.locator("li").filter({ hasText: ADJUSTMENTS.dispute });
  await disputeLine.getByRole("button", { name: "Mark recovered" }).click();
  await expect(page.getByTestId("owed-event").filter({ hasText: EVENT_TITLE })).toHaveCount(0, { timeout: 15000 });
});

test("only an admin can record a recovery", async () => {
  const adjustment = await prisma.paymentAdjustment.findUnique({ where: { stripeObjectId: ADJUSTMENTS.refund } });
  const res = await fetch(`${BASE_URL}/api/admin/payouts/recovery`, {
    method: "POST",
    headers: { Cookie: "__e2e_bypass=organiser", "Content-Type": "application/json" },
    body: JSON.stringify({ adjustmentId: adjustment!.id }),
  });
  expect(res.status).toBe(401);
  const after = await prisma.paymentAdjustment.findUnique({ where: { stripeObjectId: ADJUSTMENTS.refund } });
  expect(after?.recoveredAt).toBeNull();
});
