import { test, expect, type Page } from "@playwright/test";
import { PrismaClient } from "@prisma/client";
import { PrismaPg } from "@prisma/adapter-pg";
import { ensureDatabaseUrl, organiserLogin } from "./helpers";

// Check-in is per entry (#624). One athlete holding a solo place and a team
// place is racing twice: each entry checks in on its own, the screens say
// which entry each check-in was for, and only the same entry twice is refused.

ensureDatabaseUrl();

const prisma = new PrismaClient({
  adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL }),
});

const EVENT_ID = "e2e-checkin-per-entry-event";
const TEAM_ID = "e2e-checkin-per-entry-team";
const SOLO_ID = "e2e-checkin-per-entry-solo";
const TEAM_REG_ID = "e2e-checkin-per-entry-team-place";
const FRIEND_ID = "e2e-checkin-per-entry-friend";
const ATHLETE_EMAIL = "tom.whitfield@startline.test"; // the `member` bypass identity
const ATHLETE_NAME = "Tom Whitfield";
const TEAM_NAME = "E2E Harbour Hounds";
const TEAM_LABEL = `Team of 2 · Team ${TEAM_NAME}`;

async function setBypass(page: Page, value: string): Promise<void> {
  await page.context().addCookies([
    { name: "__e2e_bypass", value, domain: "localhost", path: "/", sameSite: "Lax" },
  ]);
}

async function cleanUp() {
  // Registrations block deleting their event (onDelete: Restrict).
  await prisma.registration.deleteMany({ where: { eventId: EVENT_ID } });
  await prisma.team.deleteMany({ where: { eventId: EVENT_ID } });
  await prisma.event.delete({ where: { id: EVENT_ID } }).catch(() => {});
}

async function ticketToken(id: string): Promise<string> {
  const row = await prisma.registration.findUniqueOrThrow({ where: { id }, select: { ticketToken: true } });
  return row.ticketToken;
}

async function checkedInAt(id: string): Promise<Date | null> {
  const row = await prisma.registration.findUniqueOrThrow({ where: { id }, select: { checkedInAt: true } });
  return row.checkedInAt;
}

test.beforeAll(async () => {
  await cleanUp();

  const organiser = await prisma.organiser.findFirst({
    where: { orgName: "Apex Endurance Events" },
    select: { id: true },
  });
  expect(organiser, "seeded organiser should exist").toBeTruthy();
  const user = await prisma.user.findUnique({ where: { email: ATHLETE_EMAIL }, select: { id: true } });
  expect(user, `seeded user ${ATHLETE_EMAIL} should exist`).toBeTruthy();

  // Starts in 30 minutes, so the default one-hour window is open now.
  const startsAtUtc = new Date(Date.now() + 30 * 60 * 1000);
  await prisma.event.create({
    data: {
      id: EVENT_ID,
      organiserId: organiser!.id,
      status: "APPROVED",
      title: "E2E Per-entry Check-in",
      discipline: "running",
      eventDate: new Date().toISOString().slice(0, 10),
      startTime: "07:30",
      endTime: "12:00",
      timeZone: "Australia/Sydney",
      startsAtUtc,
      endsAtUtc: new Date(startsAtUtc.getTime() + 3 * 60 * 60 * 1000),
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

  await prisma.team.create({
    data: { id: TEAM_ID, eventId: EVENT_ID, name: TEAM_NAME, ticketLabel: "Team of 2", size: 2 },
  });

  const base = {
    eventId: EVENT_ID,
    organiserId: organiser!.id,
    userId: user!.id,
    amountCents: 0,
    platformFeeCents: 0,
    feeStructure: "athlete",
    status: "CONFIRMED" as const,
  };
  // The same person, the same email, two races.
  await prisma.registration.create({
    data: { ...base, id: SOLO_ID, athleteName: ATHLETE_NAME, athleteEmail: ATHLETE_EMAIL, waveLabel: "Solo" },
  });
  await prisma.registration.create({
    data: {
      ...base,
      id: TEAM_REG_ID,
      athleteName: ATHLETE_NAME,
      athleteEmail: ATHLETE_EMAIL,
      waveLabel: "Team of 2",
      teamId: TEAM_ID,
    },
  });
  // The teammate's place, bought on Tom's account. It is not his to check in.
  await prisma.registration.create({
    data: {
      ...base,
      id: FRIEND_ID,
      athleteName: "Alex Teammate",
      athleteEmail: "alex.teammate@startline.test",
      waveLabel: "Team of 2",
      teamId: TEAM_ID,
    },
  });
});

test.afterAll(async () => {
  await cleanUp();
  await prisma.$disconnect();
});

test.beforeEach(async () => {
  await prisma.registration.updateMany({ where: { eventId: EVENT_ID }, data: { checkedInAt: null } });
});

test("someone with two entries chooses which one to check in, then checks in both", async ({ page }) => {
  await setBypass(page, "member");
  await page.goto(`/checkin/${EVENT_ID}`);

  // Nothing is picked for them: both of their own entries are offered, the
  // teammate's place is not.
  await expect(page.getByRole("heading", { name: "Choose an entry" })).toBeVisible();
  const options = page.getByTestId("checkin-entry-option");
  await expect(options).toHaveCount(2);
  await expect(options.filter({ hasText: "Solo" })).toBeVisible();
  await expect(options.filter({ hasText: TEAM_LABEL })).toBeVisible();
  await expect(page.getByText("Alex Teammate")).toHaveCount(0);

  // Solo first. The screen says which entry it is.
  await options.filter({ hasText: "Solo" }).click();
  await expect(page).toHaveURL(new RegExp(`registration=${SOLO_ID}`));
  await expect(page.getByTestId("checkin-entry-label")).toHaveText("Solo");
  await page.getByRole("button", { name: "Check In" }).click();
  await expect(page.getByText("You're checked in")).toBeVisible();
  expect(await checkedInAt(SOLO_ID)).not.toBeNull();
  expect(await checkedInAt(TEAM_REG_ID)).toBeNull();

  // The team entry is still its own check-in.
  const others = page.getByTestId("checkin-other-entries");
  await expect(others).toContainText(TEAM_LABEL);
  await others.getByTestId("checkin-entry-option").click();
  await expect(page.getByTestId("checkin-entry-label")).toHaveText(TEAM_LABEL);
  await page.getByRole("button", { name: "Check In" }).click();
  await expect(page.getByText("You're checked in")).toBeVisible();
  expect(await checkedInAt(TEAM_REG_ID)).not.toBeNull();
});

test("the same entry cannot be checked in twice", async ({ page }) => {
  await setBypass(page, "member");

  const first = await page.request.post(`/api/checkin/${EVENT_ID}`, { data: { registrationId: SOLO_ID } });
  expect(first.status()).toBe(200);
  const firstAt = await checkedInAt(SOLO_ID);
  expect(firstAt).not.toBeNull();

  const again = await page.request.post(`/api/checkin/${EVENT_ID}`, { data: { registrationId: SOLO_ID } });
  expect(again.status()).toBe(409);
  expect(await again.json()).toMatchObject({ code: "ALREADY_CHECKED_IN" });
  expect((await checkedInAt(SOLO_ID))?.getTime()).toBe(firstAt!.getTime());

  // The other entry under the same email is a separate race and still checks in.
  const team = await page.request.post(`/api/checkin/${EVENT_ID}`, { data: { registrationId: TEAM_REG_ID } });
  expect(team.status()).toBe(200);
});

test("self check-in asks which entry and never checks in someone else's place", async ({ page }) => {
  await setBypass(page, "member");

  const unnamed = await page.request.post(`/api/checkin/${EVENT_ID}`);
  expect(unnamed.status()).toBe(409);
  expect(await unnamed.json()).toMatchObject({ code: "CHOOSE_ENTRY" });

  const friend = await page.request.post(`/api/checkin/${EVENT_ID}`, { data: { registrationId: FRIEND_ID } });
  expect(friend.status()).toBe(404);
  expect(await checkedInAt(FRIEND_ID)).toBeNull();
});

test("the organiser scanner checks in each ticket and says which entry it was", async ({ page }) => {
  await organiserLogin(page);

  const solo = await page.request.post(`/api/organiser/events/${EVENT_ID}/scan`, {
    data: { qr: `SLT1:${await ticketToken(SOLO_ID)}` },
  });
  expect(await solo.json()).toMatchObject({
    result: "checked_in",
    registration: { id: SOLO_ID, entryLabel: "Solo" },
  });

  const team = await page.request.post(`/api/organiser/events/${EVENT_ID}/scan`, {
    data: { qr: `SLT1:${await ticketToken(TEAM_REG_ID)}` },
  });
  expect(await team.json()).toMatchObject({
    result: "checked_in",
    registration: { id: TEAM_REG_ID, teamName: TEAM_NAME, entryLabel: TEAM_LABEL },
  });

  // The solo ticket again is refused, and its first time stands.
  const before = await checkedInAt(SOLO_ID);
  const again = await page.request.post(`/api/organiser/events/${EVENT_ID}/scan`, {
    data: { qr: `SLT1:${await ticketToken(SOLO_ID)}` },
  });
  expect(await again.json()).toMatchObject({ result: "already_checked_in" });
  expect((await checkedInAt(SOLO_ID))?.getTime()).toBe(before!.getTime());

  // The scan screen names the entry, not only the person.
  await page.goto(`/organiser/events/${EVENT_ID}/scan`);
  await page.getByRole("button", { name: /Enter code/ }).click();
  await page.getByLabel("Ticket code").fill(await ticketToken(TEAM_REG_ID));
  await page.getByRole("button", { name: "Check in", exact: true }).click();
  const status = page.getByRole("status").filter({ hasText: "Already checked in" });
  await expect(status).toBeVisible();
  await expect(status).toContainText(`${ATHLETE_NAME} · ${TEAM_LABEL}`);
});

test("the organiser roster shows a check-in on each of a person's entries", async ({ page }) => {
  await setBypass(page, "member");
  for (const id of [SOLO_ID, TEAM_REG_ID]) {
    const res = await page.request.post(`/api/checkin/${EVENT_ID}`, { data: { registrationId: id } });
    expect(res.status()).toBe(200);
  }

  await organiserLogin(page);
  await page.goto(`/organiser/events/${EVENT_ID}/dashboard?panel=manage`);
  const tomRows = page.getByRole("row").filter({ hasText: ATHLETE_NAME });
  await expect(tomRows).toHaveCount(2);
  await expect(tomRows.getByTestId("multi-entry-badge")).toHaveCount(2);
  await expect(tomRows.getByTestId("roster-check-in")).toHaveCount(2);
  await expect(tomRows.filter({ hasText: "Solo" })).toHaveCount(1);
  await expect(tomRows.filter({ hasText: TEAM_NAME })).toHaveCount(1);
});

test("the ticket on Activity says what self check-in is, per entry", async ({ page }) => {
  await setBypass(page, "member");
  await page.goto("/activity");
  await page
    .locator(`[data-testid="registration-entry"][data-event-id="${EVENT_ID}"]`)
    .getByTestId("event-card")
    .click();
  const dialog = page.getByTestId("ticket-dialog");

  // Each of Tom's own entries has its own check-in, with copy saying what it does.
  await expect(dialog.getByTestId("activity-check-in")).toHaveCount(2);
  await expect(dialog.getByTestId("activity-check-in-help").first()).toContainText("Self check-in is open");
  await expect(dialog.getByTestId("ticket-team").first()).toHaveText(`Team ${TEAM_NAME}`);

  // The teammate's place says who checks it in instead of offering a button.
  await expect(dialog.getByTestId("activity-check-in-other")).toContainText("Alex Teammate checks in");

  // Checking in one entry leaves the other one open.
  await dialog.getByTestId("activity-check-in").first().click();
  await page.getByRole("button", { name: "Check In" }).click();
  await expect(page.getByText("You're checked in")).toBeVisible();
  await expect(page.getByTestId("checkin-other-entries").getByText("Check in", { exact: true })).toBeVisible();
});
