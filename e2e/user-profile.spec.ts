import { test, expect } from "@playwright/test";
import { PrismaClient } from "@prisma/client";
import { PrismaPg } from "@prisma/adapter-pg";
import { ensureDatabaseUrl } from "./helpers";

ensureDatabaseUrl();

const prisma = new PrismaClient({
  adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL }),
});

const BYPASS_COOKIE = { name: "__e2e_bypass", value: "1", domain: "localhost", path: "/", sameSite: "Lax" as const };

const COASTAL_ORG = "Coastal Fitness Collective";

async function coastalOrganiserId(page: import("@playwright/test").Page): Promise<string> {
  const { events } = await (await page.request.get("/api/events")).json();
  const event = events.find((e: { organizer?: string; organiser?: { orgName?: string } }) =>
    e.organizer === COASTAL_ORG || e.organiser?.orgName === COASTAL_ORG
  );
  expect(event, "expected a Coastal Fitness Collective event in /api/events").toBeTruthy();
  return event.organiserId;
}

test.describe("public profile", () => {
  test("matches signed-in profile layout without edit controls", async ({ page }) => {
    const candidates = ["jade-nguyen", "sarah-mitchell", "sweet"];
    let username: string | null = null;
    for (const candidate of candidates) {
      const res = await page.request.get(`/api/user/profile/${candidate}`);
      if (res.ok()) {
        username = candidate;
        break;
      }
    }
    test.skip(!username, "no public profile available for e2e");

    await page.goto(`/profile/${username}`);
    await page.waitForLoadState("domcontentloaded");

    await expect(page.getByRole("heading", { name: username!, exact: true })).toBeVisible();
    await expect(page.getByRole("heading", { name: /race history/i })).toBeVisible();
    await expect(page.getByRole("button", { name: /edit profile/i })).toHaveCount(0);
    await expect(page.getByText(/events attended/i)).toHaveCount(0);
  });
});

test.describe("user profile: heading without a handle", () => {
  const EMAIL = "profile.test@startline.test";

  test.beforeAll(async () => {
    await prisma.user.upsert({
      where: { email: EMAIL },
      update: { cognitoSub: "dev-bypass-profile-test", username: null, name: null },
      create: { cognitoSub: "dev-bypass-profile-test", email: EMAIL, username: null, name: null },
    });
  });

  test.afterAll(async () => {
    await prisma.user.deleteMany({ where: { email: EMAIL } });
    await prisma.$disconnect();
  });

  test.beforeEach(async ({ page }) => {
    await page.context().addCookies([{ ...BYPASS_COOKIE, value: "profile" }]);
  });

  test("falls back to the account name", async ({ page }) => {
    await prisma.user.update({ where: { email: EMAIL }, data: { name: "Profile Test Athlete" } });
    await page.goto("/profile");
    await expect(page.getByRole("heading", { level: 1, name: "Profile Test Athlete", exact: true })).toBeVisible();
  });

  test("falls back to the email prefix when there is no name either", async ({ page }) => {
    await prisma.user.update({ where: { email: EMAIL }, data: { name: null } });
    await page.goto("/profile");
    await expect(page.getByRole("heading", { level: 1, name: "profile.test", exact: true })).toBeVisible();
  });

  test("a new username shows in the page heading and the navbar at once", async ({ page }) => {
    test.slow();
    await page.setViewportSize({ width: 1440, height: 900 });
    await prisma.user.update({ where: { email: EMAIL }, data: { name: "Profile Test Athlete", username: null } });
    const handle = `profile-test-${Date.now().toString(36)}`;
    try {
      await page.goto("/profile");
      const trigger = page.getByTestId("user-menu");
      await expect(trigger).toContainText("Profile Test Athlete", { timeout: 30000 });

      await page.getByRole("button", { name: /edit profile/i }).click();
      const username = page.getByPlaceholder("e.g. john-doe");
      await username.fill(handle);
      const settings = page.getByRole("dialog", { name: "Settings" });
      await expect(settings.locator("svg.text-green-500")).toBeVisible({ timeout: 15000 });
      await settings.getByRole("button", { name: "Save", exact: true }).click();
      await expect(settings.getByText("Saved")).toBeVisible();

      await expect(page.getByRole("heading", { level: 1, name: handle, exact: true })).toBeVisible({ timeout: 15000 });
      await expect(trigger).toContainText(handle, { timeout: 15000 });
    } finally {
      await prisma.user.update({ where: { email: EMAIL }, data: { name: null, username: null } });
    }
  });
});

test.describe("user profile: race history", () => {
  test.beforeEach(async ({ page }) => {
    await page.context().addCookies([BYPASS_COOKIE]);
  });

  test("username field turns a typed space into a hyphen", async ({ page }) => {
    await page.goto("/profile");
    await page.getByRole("button", { name: /edit profile/i }).click();

    const username = page.getByPlaceholder("e.g. john-doe");
    await username.fill("");
    await username.pressSequentially("Hugo ");
    await expect(username).toHaveValue("hugo-");
    await expect(page.getByText(/(start|end) with a (hyphen|letter)/i)).toHaveCount(0);
    await username.pressSequentially("Shrowder");
    await expect(username).toHaveValue("hugo-shrowder");
    await expect(page.getByText(/no spaces or symbols/i)).toHaveCount(0);

    await username.pressSequentially(" ");
    await username.blur();
    await expect(username).toHaveValue("hugo-shrowder");
  });

  test("shows KStats and chronological race history from completed registrations", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/profile");
    await page.waitForLoadState("networkidle");

    await expect(page.getByRole("heading", { name: /race history/i })).toBeVisible();
    await expect(page.getByRole("button", { name: /edit profile/i })).toBeVisible();
    await expect(page.getByText("The Apex Throwdown 2025")).toBeVisible();
    await expect(page.getByText("Apex Bay Run")).toBeVisible();

    await expect(page.getByText("5th", { exact: true }).last()).toBeVisible();
    await expect(page.getByText("02:01:12", { exact: true }).last()).toBeVisible();

    await page.getByRole("button", { name: /edit profile/i }).click();
    const dialog = page.getByRole("dialog");
    await expect(dialog).toBeVisible();
    await expect(dialog.getByText(/profile photo/i)).toBeVisible();
    await expect(dialog.getByText(/^Public profile$/).first()).toBeVisible();
    await expect(dialog.getByText(/user id/i)).toHaveCount(0);
    await expect(dialog.getByText(/location/i)).toHaveCount(0);
    await expect(dialog.getByLabel(/full name/i)).toHaveCount(0);
    await dialog.getByRole("button", { name: "Personal details" }).click();
    await expect(dialog.getByText(/prefill your own event registrations/i)).toBeVisible();
    await expect(dialog.getByLabel(/full name/i)).toBeVisible();
    await expect(dialog.getByLabel(/^phone$/i)).toBeVisible();
    await expect(dialog.getByLabel(/date of birth/i)).toBeVisible();
    await expect(dialog.getByLabel(/^gender$/i)).toBeVisible();
    await expect(dialog.getByLabel(/emergency contact name/i)).toBeVisible();
    await expect(dialog.getByLabel(/emergency contact phone/i)).toBeVisible();
    await dialog.getByRole("button", { name: "Profile", exact: true }).click();

    await dialog.getByPlaceholder("A short line about you as an athlete").fill("#testing");
    await dialog.getByRole("button", { name: /^save$/i }).click();
    await expect(dialog.getByText("Saved")).toBeVisible({ timeout: 10000 });
    await dialog.getByRole("button", { name: "Close settings" }).click();
    await expect(dialog).toBeHidden();
    await expect(page.getByText("#testing").last()).toBeVisible();
  });

  test("saving an event from the listing appears on the activity Saved tab", async ({ page }) => {
    await page.goto("/events?view=list");
    const card = page.getByTestId("event-card").first();
    await expect(card).toBeVisible({ timeout: 15000 });
    const eventId = (await card.getAttribute("data-event-id"))!;
    const title = await card.locator("h3").innerText();

    await page.request.delete("/api/user/saved-events", { data: { eventId } });
    await page.reload();
    await expect(card).toBeVisible({ timeout: 15000 });

    await card.locator('[aria-label="Save event"]').click();
    await expect(card.locator('[aria-label="Unsave event"]')).toBeVisible();

    await page.goto("/activity");
    await page.waitForLoadState("networkidle");

    await page.getByRole("button", { name: /saved/i }).click();
    await expect(page.getByText(title, { exact: false }).first()).toBeVisible({ timeout: 15000 });

    await page.request.delete("/api/user/saved-events", { data: { eventId } });
  });

  test("Following tab lists followed organisers and can unfollow", async ({ page }) => {
    const coastalId = await coastalOrganiserId(page);
    await page.request.post(`/api/public/organisers/${coastalId}/follow`);

    await page.goto("/activity");
    await page.waitForLoadState("networkidle");

    await page.getByRole("button", { name: /following/i }).click();

    const coastalCard = page.locator(".bg-dark.border.border-dark-lighter.rounded-2xl", {
      hasText: COASTAL_ORG,
    });
    await expect(coastalCard).toBeVisible();

    await coastalCard.getByRole("button", { name: /unfollow/i }).click();
    await expect(coastalCard).not.toBeVisible();
  });
});
