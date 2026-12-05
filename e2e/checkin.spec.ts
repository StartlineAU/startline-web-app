import { test, expect, type Page } from "@playwright/test";
import { readFileSync } from "fs";
import { PrismaClient } from "@prisma/client";
import { PrismaPg } from "@prisma/adapter-pg";
import { ensureDatabaseUrl, organiserLogin } from "./helpers";

// Reads only DATABASE_URL (loading the whole file would leak NEXT_PUBLIC_* vars
// into the shared worker env) and strips dotenv quotes, which left Prisma
// trying to reach a host called "base" when the value was quoted.
ensureDatabaseUrl();

const prisma = new PrismaClient({
  adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL }),
});

const EVENT_ID = "e2e-checkin-event";
const REG_ID = "e2e-checkin-registration";
const USER_EMAIL = "tom.whitfield@startline.test";
const ATHLETE_NAME = "Tom Whitfield";
const BASE_URL = process.env.E2E_BASE_URL ?? "http://localhost:3000";

const STORED_START = new Date(Date.now() + 30 * 60 * 1000);
const STORED_END = new Date(Date.now() + 3 * 60 * 60 * 1000);

async function setBypass(page: Page, value: string): Promise<void> {
  await page.context().addCookies([
    { name: "__e2e_bypass", value, domain: "localhost", path: "/", sameSite: "Lax" },
  ]);
}

// Generates (or reuses) the event's check-in QR and returns the encoded URL.
async function getCheckinUrl(page: Page): Promise<string> {
  await organiserLogin(page);
  await page.goto(`/organiser/events/${EVENT_ID}/dashboard`);
  await page.getByRole("button", { name: "Check-in QR" }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toBeVisible();
  const input = dialog.locator("input[readonly]");
  // The first call in CI cold-compiles the check-in-qr route and the qrcode
  // module, so give the URL a generous window before failing.
  await expect(input).toHaveValue(/\/checkin\//, { timeout: 30000 });
  return (await input.inputValue()).trim();
}

async function setWindow(startsAtUtc: Date, endsAtUtc: Date) {
  await prisma.event.update({
    where: { id: EVENT_ID },
    // Clearing the organiser's opening keeps each test on the default window.
    data: { startsAtUtc, endsAtUtc, checkInLeadMinutes: null },
  });
}

async function restoreWindow() {
  await setWindow(STORED_START, STORED_END);
}

test.beforeAll(async () => {
  // A dedicated event keeps the time-window tests independent of the seed
  // event's real date and of other specs running in parallel.
  const organiser = await prisma.organiser.findFirst({
    where: { orgName: "Apex Endurance Events" },
    select: { id: true },
  });
  expect(organiser, "seeded organiser should exist").toBeTruthy();

  const user = await prisma.user.findUnique({
    where: { email: USER_EMAIL },
    select: { id: true },
  });
  expect(user, `seeded user ${USER_EMAIL} should exist`).toBeTruthy();

  // Registrations block deleting their event (onDelete: Restrict).
  await prisma.registration.deleteMany({ where: { eventId: EVENT_ID } });
  await prisma.event.delete({ where: { id: EVENT_ID } }).catch(() => {});
  await prisma.event.create({
    data: {
      id: EVENT_ID,
      organiserId: organiser!.id,
      status: "APPROVED",
      title: "E2E Check-in Event",
      discipline: "running",
      eventDate: new Date().toISOString().slice(0, 10),
      startTime: "07:30",
      endTime: "12:00",
      timeZone: "Australia/Sydney",
      startsAtUtc: STORED_START,
      endsAtUtc: STORED_END,
      venue: "Test Venue",
      city: "Sydney",
      state: "nsw",
      format: "individual",
      level: "open",
      categories: [],
      waves: [],
      photos: [],
      registrationType: "startline",
      feeStructure: "athlete",
    },
  });
  await prisma.registration.create({
    data: {
      id: REG_ID,
      eventId: EVENT_ID,
      organiserId: organiser!.id,
      userId: user!.id,
      athleteName: ATHLETE_NAME,
      athleteEmail: USER_EMAIL,
      waveLabel: "General",
      amountCents: 0,
      platformFeeCents: 0,
      feeStructure: "athlete",
      status: "CONFIRMED",
    },
  });

  // Warm the check-in QR route (cold-compiles the qrcode module in CI) so the
  // first test's clock isn't spent on compilation. Generated code is persisted.
  await fetch(`${BASE_URL}/api/organiser/events/${EVENT_ID}/check-in-qr`, {
    method: "POST",
    headers: { Cookie: "__e2e_bypass=organiser" },
  }).catch(() => {});
});

test.afterAll(async () => {
  // Registrations block deleting their event (onDelete: Restrict).
  await prisma.registration.deleteMany({ where: { eventId: EVENT_ID } });
  await prisma.event.delete({ where: { id: EVENT_ID } }).catch(() => {});
  await prisma.$disconnect();
});

test.beforeEach(async () => {
  await prisma.registration.update({
    where: { id: REG_ID },
    data: { checkedInAt: null },
  });
  await restoreWindow();
});

test("organiser checks in the entry by scanning its ticket QR", async ({ page }) => {
  await organiserLogin(page);
  const registration = await prisma.registration.findUniqueOrThrow({
    where: { id: REG_ID },
    select: { ticketToken: true },
  });

  const res = await page.request.post(`/api/organiser/events/${EVENT_ID}/scan`, {
    data: { qr: `SLT1:${registration.ticketToken}` },
  });
  expect(res.status()).toBe(200);
  expect(await res.json()).toMatchObject({ result: "checked_in" });

  const updated = await prisma.registration.findUniqueOrThrow({
    where: { id: REG_ID },
    select: { checkedInAt: true },
  });
  expect(updated.checkedInAt).not.toBeNull();

  // A second scan is idempotent rather than moving the timestamp.
  const again = await page.request.post(`/api/organiser/events/${EVENT_ID}/scan`, {
    data: { qr: `SLT1:${registration.ticketToken}` },
  });
  expect(again.status()).toBe(200);
  expect(await again.json()).toMatchObject({ result: "already_checked_in" });
});

test("organiser generates a scannable check-in QR for their event", async ({ page }) => {
  const url = await getCheckinUrl(page);
  expect(new URL(url).pathname).toMatch(new RegExp(`^/checkin/${EVENT_ID}/`));
  // The QR image itself renders inside the dialog.
  await expect(page.getByRole("dialog").getByRole("img", { name: /Check-in QR code/ })).toBeVisible();
});

test("downloads a print-ready A4 check-in poster", async ({ page }) => {
  await getCheckinUrl(page);
  const dialog = page.getByRole("dialog");

  const [download] = await Promise.all([
    page.waitForEvent("download"),
    dialog.getByRole("link", { name: /download a4 pdf/i }).click(),
  ]);

  // #473 presented as a `pdf.txt` download: the route had failed in the deployed
  // standalone build. Assert the response itself, not only the saved bytes.
  const pdfResponse = await page.request.get(
    `/api/organiser/events/${EVENT_ID}/check-in-qr/pdf`,
  );
  expect(pdfResponse.status()).toBe(200);
  expect(pdfResponse.headers()["content-type"]).toContain("application/pdf");
  expect(pdfResponse.headers()["content-disposition"]).toMatch(/-check-in-qr\.pdf/i);

  expect(download.suggestedFilename()).toMatch(/-check-in-qr\.pdf$/i);
  const file = await download.path();
  expect(file).toBeTruthy();
  const bytes = readFileSync(file!);
  expect(bytes.subarray(0, 5).toString("latin1")).toBe("%PDF-");
});

test("downloads a branded QR image", async ({ page }) => {
  await getCheckinUrl(page);
  const dialog = page.getByRole("dialog");

  const [download] = await Promise.all([
    page.waitForEvent("download"),
    dialog.getByRole("button", { name: /download qr image/i }).click(),
  ]);

  expect(download.suggestedFilename()).toMatch(/-check-in-qr\.png$/i);
  const file = await download.path();
  expect(file).toBeTruthy();
  const bytes = readFileSync(file!);
  expect(bytes.subarray(0, 8)).toEqual(
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  );
  // The PNG is composed at 1200×1200 (IHDR width/height live at 16 and 20).
  expect(bytes.readUInt32BE(16)).toBe(1200);
  expect(bytes.readUInt32BE(20)).toBe(1200);
});

test("logged-out visitor scanning the QR is prompted to sign in", async ({ page }) => {
  const url = await getCheckinUrl(page);
  await page.context().clearCookies();
  await page.goto(url);
  await expect(page.getByText("Sign in to check in")).toBeVisible();
  await expect(page.getByRole("button", { name: "Sign in", exact: true })).toBeVisible();
});

test("a user not registered for the event sees a clear error", async ({ page }) => {
  const url = await getCheckinUrl(page);
  await page.context().clearCookies();
  await setBypass(page, "avery"); // avery.quinn@startline.test — not registered for this event
  await page.goto(url);
  await expect(page.getByText("You're not registered for this event")).toBeVisible();
});

test("check-in is blocked before it opens", async ({ page }) => {
  const url = await getCheckinUrl(page);
  const beforeOpenStart = new Date(Date.now() + 2 * 60 * 60 * 1000);
  const beforeOpenEnd = new Date(Date.now() + 4 * 60 * 60 * 1000);

  try {
    await setWindow(beforeOpenStart, beforeOpenEnd);
    await setBypass(page, "member");
    await page.goto(url);

    await expect(page.getByText("Check-in isn't open yet")).toBeVisible();
    await expect(page.getByRole("button", { name: "Check In" })).toHaveCount(0);

    const res = await page.request.post(`/api/checkin/${EVENT_ID}`, {
      data: { registrationId: REG_ID },
    });
    expect(res.status()).toBe(409);
    expect((await res.json()).checkIn.state).toBe("before");
  } finally {
    await restoreWindow();
  }
});

test("organiser opens check-in early and the athlete can check in (#543)", async ({ page }) => {
  const url = await getCheckinUrl(page);
  const laterStart = new Date(Date.now() + 2 * 24 * 60 * 60 * 1000);
  const laterEnd = new Date(laterStart.getTime() + 3 * 60 * 60 * 1000);

  try {
    await setWindow(laterStart, laterEnd);

    // The dashboard offers the choice and starts on the default.
    await page.goto(`/organiser/events/${EVENT_ID}/dashboard`);
    const menu = page.getByRole("combobox", { name: "When check-in opens" });
    await expect(menu).toContainText("1 hour before start (default)");
    await expect(page.getByText(/Athletes can check in from/)).toBeVisible();

    await menu.click();
    await page.getByRole("option", { name: "Now" }).click();
    await expect(page.getByText(/Athletes can check in now/)).toBeVisible();

    // The choice is stored as a lead before the start, so after a reload it
    // shows as that length rather than "Now".
    await page.reload();
    await expect(page.getByRole("combobox", { name: "When check-in opens" })).toContainText(/2 days before start/);

    await page.context().clearCookies();
    await setBypass(page, "member");
    await page.goto(url);
    await page.getByRole("button", { name: "Check In" }).click();
    await expect(page.getByText("You're checked in")).toBeVisible();
  } finally {
    await restoreWindow();
  }
});

test("putting check-in back to the default closes the early window", async ({ page }) => {
  const laterStart = new Date(Date.now() + 2 * 24 * 60 * 60 * 1000);
  const laterEnd = new Date(laterStart.getTime() + 3 * 60 * 60 * 1000);

  try {
    await setWindow(laterStart, laterEnd);
    await organiserLogin(page);

    const opened = await page.request.patch(`/api/organiser/events/${EVENT_ID}/check-in`, {
      data: { open: 7 * 24 * 60 },
    });
    expect(opened.status()).toBe(200);
    expect((await opened.json()).checkIn).toMatchObject({ state: "open", custom: true });

    const reset = await page.request.patch(`/api/organiser/events/${EVENT_ID}/check-in`, {
      data: { open: 60 },
    });
    expect(reset.status()).toBe(200);
    expect((await reset.json()).checkIn).toMatchObject({ state: "before", custom: false });
  } finally {
    await restoreWindow();
  }
});

test("an early opening moves with the event when its start changes", async ({ page }) => {
  const start = new Date(Date.now() + 12 * 60 * 60 * 1000);
  const end = new Date(start.getTime() + 3 * 60 * 60 * 1000);

  try {
    await setWindow(start, end);
    await organiserLogin(page);

    const opened = await page.request.patch(`/api/organiser/events/${EVENT_ID}/check-in`, {
      data: { open: 24 * 60 },
    });
    expect((await opened.json()).checkIn).toMatchObject({ state: "open", leadMinutes: 24 * 60 });

    // Push the event a week later: check-in should close again until a day before.
    const movedStart = new Date(start.getTime() + 7 * 24 * 60 * 60 * 1000);
    await prisma.event.update({
      where: { id: EVENT_ID },
      data: { startsAtUtc: movedStart, endsAtUtc: new Date(movedStart.getTime() + 3 * 60 * 60 * 1000) },
    });

    await setBypass(page, "member");
    const res = await page.request.post(`/api/checkin/${EVENT_ID}`, { data: { registrationId: REG_ID } });
    expect(res.status()).toBe(409);
    const { checkIn } = await res.json();
    expect(checkIn.state).toBe("before");
    expect(Date.parse(checkIn.opensAt)).toBe(movedStart.getTime() - 24 * 60 * 60 * 1000);
  } finally {
    await restoreWindow();
  }
});

test("only the event's own organisation can change when check-in opens", async ({ page }) => {
  await setBypass(page, "user"); // Jade Nguyen, Coastal Fitness Collective
  const res = await page.request.patch(`/api/organiser/events/${EVENT_ID}/check-in`, {
    data: { open: "now" },
  });
  expect(res.status()).toBe(403);

  const event = await prisma.event.findUnique({ where: { id: EVENT_ID }, select: { checkInLeadMinutes: true } });
  expect(event?.checkInLeadMinutes).toBeNull();
});

test("an unsupported lead time is refused", async ({ page }) => {
  await organiserLogin(page);
  const res = await page.request.patch(`/api/organiser/events/${EVENT_ID}/check-in`, {
    data: { open: 5 },
  });
  expect(res.status()).toBe(400);
});

test("check-in is closed after the event ends", async ({ page }) => {
  const url = await getCheckinUrl(page);
  const endedStart = new Date(Date.now() - 2 * 60 * 60 * 1000);
  const endedEnd = new Date(Date.now() - 60 * 1000);

  try {
    await setWindow(endedStart, endedEnd);
    await setBypass(page, "member");
    await page.goto(url);

    await expect(page.getByText("Check-in is closed")).toBeVisible();

    const res = await page.request.post(`/api/checkin/${EVENT_ID}`, {
      data: { registrationId: REG_ID },
    });
    expect(res.status()).toBe(409);
    expect((await res.json()).checkIn.state).toBe("closed");
  } finally {
    await restoreWindow();
  }
});

test("Activity opens the athlete's registration-specific check-in page", async ({ page }) => {
  await setBypass(page, "member");
  await page.goto("/activity");

  // Check-in lives on the ticket the card opens (#552).
  await page
    .locator(`[data-testid="registration-entry"][data-event-id="${EVENT_ID}"]`)
    .getByTestId("event-card")
    .click();
  const checkIn = page.getByTestId("ticket-dialog").getByTestId("activity-check-in");
  await expect(checkIn).toBeVisible();

  // The ticket says what self check-in is, so it doesn't read as an accident (#624).
  await expect(page.getByTestId("ticket-dialog").getByTestId("activity-check-in-help")).toContainText(
    "Self check-in is open",
  );
  await checkIn.click();

  await expect(page).toHaveURL(new RegExp(`/checkin/${EVENT_ID}\\?registration=${REG_ID}`));
  await expect(page.getByRole("heading", { name: "Check in to this event" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Check In" })).toBeVisible();
});

test("signed-in registered athlete checks in and sees the confirmed state", async ({ page }) => {
  const url = await getCheckinUrl(page);
  await setBypass(page, "member"); // tom.whitfield@startline.test
  await page.goto(url);

  await expect(page.getByText("Check in to this event")).toBeVisible();
  await expect(page.getByRole("main").getByText(ATHLETE_NAME)).toBeVisible();

  await page.getByRole("button", { name: "Check In" }).click();
  await expect(page.getByText("You're checked in")).toBeVisible();

  // Re-visiting (or re-scanning) shows the already-checked-in state — no duplicate.
  await page.reload();
  await expect(page.getByText("You're checked in")).toBeVisible();
});

test("organiser dashboard shows the live checked-in count", async ({ page }) => {
  // Check in via the athlete API so the assertion doesn't depend on UI clicks.
  await setBypass(page, "member");
  const res = await page.request.post(`/api/checkin/${EVENT_ID}`, {
    data: { registrationId: REG_ID },
  });
  expect(res.ok()).toBeTruthy();
  const body = await res.json();
  expect(body.checkedInAt).toBeTruthy();

  await organiserLogin(page);
  await page.goto(`/organiser/events/${EVENT_ID}/dashboard`);
  await page.getByRole("button", { name: "Check-in QR" }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toBeVisible();
  await expect(dialog.getByText(/1 of \d+ checked in/)).toBeVisible();
});

test("the full organiser roster shows who has checked in", async ({ page }) => {
  await setBypass(page, "member");
  const res = await page.request.post(`/api/checkin/${EVENT_ID}`, {
    data: { registrationId: REG_ID },
  });
  expect(res.ok()).toBeTruthy();

  await organiserLogin(page);
  await page.goto(`/organiser/events/${EVENT_ID}/dashboard?panel=manage`);
  await expect(page.getByTestId("roster-check-in")).toBeVisible();
});
