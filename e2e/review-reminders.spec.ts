import { test, expect, type Page } from "@playwright/test";
import { PrismaClient } from "@prisma/client";
import { PrismaPg } from "@prisma/adapter-pg";
import { ensureDatabaseUrl } from "./helpers";

// Post-event review reminders (#637): the lifecycle worker asks each athlete
// who raced a finished event, once, the morning after; the reminder lands on
// the organiser's review form for that event, and the review posts.
//
// Every test runs against its own organisation, so seed reviews (one per
// athlete per organiser) never hide a reminder.

ensureDatabaseUrl();

const prisma = new PrismaClient({
  adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL }),
});

const HARPER_EMAIL = "harper.jones@startline.test";
const created = { organiserIds: [] as string[], eventIds: [] as string[] };

async function loginAs(page: Page, identity: string) {
  await page.context().addCookies([
    { name: "__e2e_bypass", value: identity, domain: "localhost", path: "/", sameSite: "Lax" },
  ]);
}

function sweep(page: Page, secret: string) {
  return page.request.post("/api/internal/events/lifecycle?sweep=1", {
    headers: { "x-event-lifecycle-secret": secret },
  });
}

/**
 * Sweep until this event's reminders are handled. One sweep looks at a
 * bounded number of events, oldest first, and a fresh database's first
 * sweeps are spent closing the seed's past events.
 */
async function sweepUntilHandled(page: Page, secret: string, eventId: string) {
  for (let i = 0; i < 10; i++) {
    const res = await sweep(page, secret);
    expect(res.ok(), await res.text()).toBe(true);
    const event = await prisma.event.findUniqueOrThrow({ where: { id: eventId } });
    if (event.reviewRemindersSentAt) return;
  }
  throw new Error(`Review reminders for ${eventId} were not handled after 10 sweeps`);
}

/**
 * An organisation with one finished event. It ended 36 hours ago, so its
 * morning after has come wherever the clock is, and it is inside the window.
 */
async function finishedEvent(title: string) {
  const stamp = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const organiser = await prisma.organiser.create({
    data: { email: `review.reminders.${stamp}@startline.test`, orgName: `Reminder Org ${stamp}`, status: "APPROVED", verified: true },
  });
  created.organiserIds.push(organiser.id);

  const endsAtUtc = new Date(Date.now() - 36 * 60 * 60 * 1000);
  const startsAtUtc = new Date(endsAtUtc.getTime() - 3 * 60 * 60 * 1000);
  const day = startsAtUtc.toISOString().slice(0, 10);
  const event = await prisma.event.create({
    data: {
      organiserId: organiser.id,
      status: "ARCHIVED",
      title,
      discipline: "Running",
      eventDate: day,
      startTime: "07:00",
      endTime: "10:00",
      timeZone: "Australia/Sydney",
      startsAtUtc,
      endsAtUtc,
      venue: "Albert Park",
      city: "Melbourne",
      state: "VIC",
      format: "Individual",
      level: "All levels",
      categories: [],
      waves: [{ label: "General", price: "0" }],
      // NOT NULL with no default in the database; Prisma sends null without it.
      photos: [],
    },
  });
  created.eventIds.push(event.id);
  return { organiser, event };
}

async function enter(
  event: { id: string; organiserId: string },
  data: { userId?: string | null; athleteUserId?: string | null; athleteName: string; athleteEmail: string; status?: "CONFIRMED" | "REFUNDED" },
) {
  return prisma.registration.create({
    data: {
      eventId: event.id,
      organiserId: event.organiserId,
      waveLabel: "General",
      amountCents: 0,
      platformFeeCents: 0,
      feeStructure: "athlete",
      status: data.status ?? "CONFIRMED",
      userId: data.userId ?? null,
      athleteUserId: data.athleteUserId ?? null,
      athleteName: data.athleteName,
      athleteEmail: data.athleteEmail,
    },
  });
}

test.afterEach(async () => {
  const { eventIds, organiserIds } = created;
  if (eventIds.length > 0) {
    await prisma.userNotification.deleteMany({ where: { eventId: { in: eventIds } } });
    await prisma.registration.deleteMany({ where: { eventId: { in: eventIds } } });
  }
  if (organiserIds.length > 0) {
    // Reviews and events go with their organisation.
    await prisma.review.deleteMany({ where: { organiserId: { in: organiserIds } } });
    await prisma.event.deleteMany({ where: { organiserId: { in: organiserIds } } });
    await prisma.organiser.deleteMany({ where: { id: { in: organiserIds } } });
  }
  await prisma.user.update({ where: { email: HARPER_EMAIL }, data: { notifyReviewReminders: true } });
  created.eventIds = [];
  created.organiserIds = [];
});

test.afterAll(async () => {
  await prisma.$disconnect();
});

test.describe("review reminders", () => {
  // The worker needs the shared secret. CI without it skips these.
  test.beforeEach(() => {
    test.skip(!process.env.EVENT_LIFECYCLE_SECRET, "EVENT_LIFECYCLE_SECRET is not set");
  });

  test("an athlete is reminded once, and the reminder leads to a posted review", async ({ page }) => {
    test.slow();
    const secret = process.env.EVENT_LIFECYCLE_SECRET!;
    const harper = await prisma.user.findUniqueOrThrow({ where: { email: HARPER_EMAIL } });
    const title = `E2E Reminder Run ${Date.now()}`;
    const { organiser, event } = await finishedEvent(title);
    const entry = await enter(event, {
      userId: harper.id,
      athleteUserId: harper.id,
      athleteName: "Harper Jones",
      athleteEmail: harper.email,
    });

    // Two overlapping sweeps: one reminder.
    const [first, second] = await Promise.all([sweep(page, secret), sweep(page, secret)]);
    expect(first.ok(), await first.text()).toBe(true);
    expect(second.ok(), await second.text()).toBe(true);
    await sweepUntilHandled(page, secret, event.id);
    expect((await sweep(page, secret)).ok()).toBe(true);

    const notices = await prisma.userNotification.findMany({
      where: { userId: harper.id, eventId: event.id, type: "REVIEW_REMINDER" },
    });
    expect(notices).toHaveLength(1);
    expect(notices[0].title).toBe(`How was ${title}?`);
    const stamped = await prisma.registration.findUniqueOrThrow({ where: { id: entry.id } });
    expect(stamped.reviewReminderSentAt).not.toBeNull();

    // Activity: the notice, and a "Leave a review" on the entry.
    await loginAs(page, "athlete");
    await page.goto("/activity");
    await expect(page.getByText(`How was ${title}?`)).toBeVisible({ timeout: 30_000 });
    const prompt = page.locator(`[data-testid="review-prompt"][data-event-id="${event.id}"]`);
    await expect(prompt).toBeVisible();
    await expect(prompt.getByRole("link", { name: /Leave a review/ })).toHaveAttribute(
      "href",
      `/organisers/${organiser.id}?review=${event.id}#reviews`,
    );

    // The notice goes to the form for that event.
    await page.getByRole("link", { name: new RegExp(`How was ${title}`) }).click();
    await expect(page).toHaveURL(new RegExp(`/organisers/${organiser.id}`), { timeout: 30_000 });
    const form = page.getByRole("heading", { name: "Write a Review" });
    // TEMP diagnostics (#637)
    await page.waitForTimeout(8000);
    console.log("REVIEW_DIAG url:", page.url());
    console.log("REVIEW_DIAG dialogs:", await page.getByRole("dialog").count(), "headings:", (await page.getByRole("heading").allInnerTexts()).join(" | "));
    console.log("REVIEW_DIAG reviews:", (await page.locator("#reviews").innerText().catch((e) => String(e))).slice(0, 300).replace(/\s+/g, " "));
    await expect(form).toBeVisible({ timeout: 30_000 });
    await expect(page.getByRole("combobox", { name: "Event attended" })).toContainText(title);
    // The link is spent: a reload does not reopen the form.
    await expect(page).not.toHaveURL(/[?&]review=/);

    await page.getByRole("button", { name: "5 stars" }).first().click();
    await page.getByPlaceholder("Summarise your experience…").fill("Brilliantly run");
    await page.getByPlaceholder(/What was the event like/).fill("Clear course, quick bag drop, friendly marshals.");
    const [posted] = await Promise.all([
      page.waitForResponse((r) => r.url().includes(`/api/public/reviews/${organiser.id}`) && r.request().method() === "POST"),
      page.getByRole("button", { name: "Submit review" }).click(),
    ]);
    expect(posted.status(), await posted.text()).toBe(201);
    await expect(page.getByText("Review submitted!")).toBeVisible();

    const review = await prisma.review.findFirstOrThrow({ where: { organiserId: organiser.id, userId: harper.id } });
    expect(review.eventId).toBe(event.id);
    expect(review.isVerified).toBe(true);

    // Reviewed: the race no longer asks.
    await page.goto("/activity");
    await expect(page.getByText(`How was ${title}?`)).toBeVisible({ timeout: 30_000 });
    await expect(prompt).toHaveCount(0);
  });

  test("a teammate entered by email is reminded, and the buyer of the places is not", async ({ page }) => {
    const secret = process.env.EVENT_LIFECYCLE_SECRET!;
    const harper = await prisma.user.findUniqueOrThrow({ where: { email: HARPER_EMAIL } });
    const sarah = await prisma.user.findUniqueOrThrow({ where: { email: "sarah.mitchell@startline.test" } });
    const { event } = await finishedEvent(`E2E Reminder Group ${Date.now()}`);
    // Sarah bought a place for Harper under Harper's email. Sarah did not race.
    await enter(event, { userId: sarah.id, athleteName: "Harper Jones", athleteEmail: HARPER_EMAIL.toUpperCase() });

    await sweepUntilHandled(page, secret, event.id);

    const notices = await prisma.userNotification.findMany({ where: { eventId: event.id, type: "REVIEW_REMINDER" } });
    expect(notices.map((n) => n.userId)).toEqual([harper.id]);
  });

  test("nobody is reminded who opted out or whose entry was refunded", async ({ page }) => {
    const secret = process.env.EVENT_LIFECYCLE_SECRET!;
    const harper = await prisma.user.findUniqueOrThrow({ where: { email: HARPER_EMAIL } });
    const jade = await prisma.user.findUniqueOrThrow({ where: { email: "jade.nguyen@startline.test" } });
    const { event } = await finishedEvent(`E2E Reminder Skip ${Date.now()}`);
    await enter(event, { userId: harper.id, athleteUserId: harper.id, athleteName: "Harper Jones", athleteEmail: harper.email });
    await enter(event, { userId: jade.id, athleteUserId: jade.id, athleteName: "Jade Nguyen", athleteEmail: jade.email, status: "REFUNDED" });

    // Harper turns reminders off in Settings -> Alerts.
    await loginAs(page, "athlete");
    await page.goto("/?settings=alerts");
    const settings = page.getByRole("dialog", { name: "Settings" });
    await expect(settings).toBeVisible({ timeout: 30_000 });
    await settings.getByRole("switch", { name: "Review reminders" }).click();
    await Promise.all([
      page.waitForResponse((r) => r.url().includes("/api/user/profile") && r.request().method() === "PUT" && r.ok()),
      settings.getByRole("button", { name: /^save$/i }).click(),
    ]);
    expect((await prisma.user.findUniqueOrThrow({ where: { id: harper.id } })).notifyReviewReminders).toBe(false);

    await sweepUntilHandled(page, secret, event.id);

    expect(await prisma.userNotification.count({ where: { eventId: event.id, type: "REVIEW_REMINDER" } })).toBe(0);
    // Handled: later sweeps stop looking at the event.
    const closed = await prisma.event.findUniqueOrThrow({ where: { id: event.id } });
    expect(closed.reviewRemindersSentAt).not.toBeNull();
    // The refunded entry was never claimed either.
    expect(await prisma.registration.count({ where: { eventId: event.id, reviewReminderSentAt: { not: null } } })).toBe(0);
  });
});

// No worker involved, so this runs without the secret.
test.describe("review links", () => {
  test("a signed-out athlete is asked to sign in and lands back on the form", async ({ page }) => {
    const harper = await prisma.user.findUniqueOrThrow({ where: { email: HARPER_EMAIL } });
    const title = `E2E Reminder Sign In ${Date.now()}`;
    const { organiser, event } = await finishedEvent(title);
    await enter(event, { userId: harper.id, athleteUserId: harper.id, athleteName: "Harper Jones", athleteEmail: harper.email });

    // The email's link, opened signed out.
    const link = `/organisers/${organiser.id}?review=${event.id}#reviews`;
    await page.goto(link);
    const signIn = page.getByRole("dialog").filter({ has: page.getByRole("button", { name: "Sign In", exact: true }) });
    await expect(signIn).toBeVisible({ timeout: 30_000 });
    await expect(page.getByRole("heading", { name: "Write a Review" })).toHaveCount(0);
    // Kept while signed out, because Google and Apple return to this URL.
    await expect(page).toHaveURL(/[?&]review=/);

    // Coming back signed in, as a provider sign-in does, opens the form.
    await loginAs(page, "athlete");
    await page.reload();
    await expect(page.getByRole("heading", { name: "Write a Review" })).toBeVisible({ timeout: 30_000 });
    await expect(page.getByRole("combobox", { name: "Event attended" })).toContainText(title);
  });
});
