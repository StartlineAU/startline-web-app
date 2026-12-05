import { test, expect } from "@playwright/test";
import { PrismaClient } from "@prisma/client";
import { PrismaPg } from "@prisma/adapter-pg";
import { argosScreenshot } from "@argos-ci/playwright";
import { organiserLogin, organiserMemberLogin, openOrganiserSettings, pickTime, expectOrganiserDashboard, ensureDatabaseUrl, openDetail, pickSingleDayToday } from "./helpers";

ensureDatabaseUrl();

const prisma = new PrismaClient({
  adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL }),
});

const SETUP_EMAIL = "harper.jones@startline.test";

async function deleteOrganisersCreatedBy(email: string): Promise<void> {
  const user = await prisma.user.findUnique({ where: { email }, select: { id: true } });
  if (!user) return;
  const memberships = await prisma.organiserMember.findMany({
    where: { userId: user.id },
    select: { organiserId: true },
  });
  await prisma.organiser.deleteMany({
    where: { id: { in: memberships.map((m) => m.organiserId) } },
  });
}

test.describe("organiser setup", () => {
  test.afterEach(async () => {
    await deleteOrganisersCreatedBy(SETUP_EMAIL);
  });

  test("requires contact details when creating a profile", async ({ page }) => {
    await page.context().addCookies([
      { name: "__e2e_bypass", value: "athlete", domain: "localhost", path: "/", sameSite: "Lax" },
    ]);
    await page.goto("/organiser-setup");
    await page.waitForLoadState("networkidle");

    await page.getByRole("button", { name: /continue/i }).click();

    await page.getByPlaceholder(/Apex Endurance/i).fill("E2E Setup Org");
    await page.getByRole("button", { name: /create organiser profile/i }).click();
    await expect(page.getByText(/please enter a contact name/i)).toBeVisible();

    await page.getByPlaceholder(/full name/i).fill("E2E Contact");
    await page.getByPlaceholder(/events@yourorg/i).fill("e2e@example.com");
    await page.getByPlaceholder(/\+61/i).fill("0412000000");
    await page.getByRole("button", { name: /create organiser profile/i }).click();
    await expect(page).toHaveURL(/\/organiser\/dashboard/, { timeout: 15000 });
  });

  test("setup API rejects missing contact details", async ({ request }) => {
    const res = await request.post("/api/organiser/setup", {
      headers: { Cookie: "__e2e_bypass=athlete" },
      data: { orgName: "X" },
    });
    expect(res.status()).toBe(400);
    const data = await res.json();
    expect(data.error).toMatch(/contact details are required/i);
  });

  test("setup API returns the existing organisation instead of creating another", async ({ request }) => {
    const res = await request.post("/api/organiser/setup", {
      headers: { Cookie: "__e2e_bypass=organiser" },
      data: { orgName: "Should Not Be Created", contactName: "X", contactEmail: "x@e.com", phone: "0400000000" },
    });
    expect(res.ok()).toBeTruthy();
    expect((await res.json()).orgName).toBe("Apex Endurance Events");
  });
});



test.describe("organiser login", () => {
  test("signs in via modal and redirects to dashboard", async ({ page }) => {

    await organiserLogin(page);

    await expectOrganiserDashboard(page);
  });

  test("landing page offers sign-up and sign-in to an unrecognised visitor", async ({ page }) => {
    await page.goto("/organiser");
    await page.waitForLoadState("networkidle");

    await expect(page.getByRole("heading", { name: /organiser/i })).toBeVisible();
    await expect(page.getByText(/sign up for a free user account/i)).toBeVisible();
    await expect(page.getByRole("link", { name: /get started/i })).toBeVisible();
    await expect(page.getByRole("button", { name: /sign in/i })).toBeVisible();
  });
});

test.describe("new listing editor", () => {
  test("new listing editor visual snapshot", async ({ page }) => {

    await organiserLogin(page);
    await page.goto("/organiser/new-listing");
    await expect(page.getByRole("textbox", { name: "Event title" })).toBeVisible();
    await argosScreenshot(page, "new-listing-editor");
  });

  test("new listing editor with details filled visual snapshot", async ({ page }) => {

    await organiserLogin(page);
    await page.goto("/organiser/new-listing");
    await page.getByRole("textbox", { name: "Event title" }).fill("E2E Visual Test Event");
    await pickSingleDayToday(page);
    await openDetail(page, "time");
    await pickTime(page, "Start time", { hour: "9", minute: "00", period: "AM" });
    await openDetail(page, "location");
    await page.getByPlaceholder(/start typing an address/i).fill("1 Test St, Sydney NSW 2000");
    await page.getByLabel("Ticket price").fill("50");
    await argosScreenshot(page, "new-listing-editor-details");
  });

  test("new listing checklist visual snapshot", async ({ page }) => {

    await organiserLogin(page);
    await page.goto("/organiser/new-listing");
    await page.getByRole("textbox", { name: "Event title" }).fill("E2E Visual Test Event");
    await page.getByTestId("checklist-toggle").click();
    await expect(page.getByTestId("checklist")).toBeVisible();
    await argosScreenshot(page, "new-listing-checklist");
  });

  test("location preview map shows empty state before address is selected", async ({ page }) => {
    await organiserLogin(page);
    await page.goto("/organiser/new-listing");
    await openDetail(page, "location");

    await expect(page.getByTestId("location-preview-empty")).toBeVisible();
    await expect(page.getByText(/select an address above to preview the location/i)).toBeVisible();
  });
});

test.describe("organiser dashboard", () => {
  test("dashboard visual snapshot", async ({ page }) => {

    await organiserLogin(page);
    await page.waitForLoadState("networkidle");
    await page.waitForTimeout(2000);
    await argosScreenshot(page, "organiser-dashboard");
  });

  test("dashboard shows stats and events after login", async ({ page }) => {

    await organiserLogin(page);

    await expectOrganiserDashboard(page);
    await expect(page.getByText("Followers")).toBeVisible();
    await expect(page.getByText("Revenue (est.)")).toBeVisible();
    await expect(page.getByText(/Trend/i).first()).toBeVisible();
    await expect(page.getByLabel("Time range")).toBeVisible();
    await expect(page.getByLabel("Event")).toBeVisible();
    await expect(page.getByLabel("Metric")).toBeVisible();

    await page.getByLabel("Metric").click();
    await page.getByRole("option", { name: "Followers" }).click();
    await expect(page.getByText("New followers")).toBeVisible();
    await expect(page.getByLabel("Event")).toHaveCount(0);

    await expect(page.getByText("Your upcoming events")).toBeVisible();
  });

  test("dashboard has view my events button", async ({ page }) => {

    await organiserLogin(page);

    await expect(page.getByRole("link", { name: /view my events/i })).toBeVisible();
  });
});

test.describe("organiser pages", () => {
  test("organiser landing page visual snapshot", async ({ page }) => {
    await page.goto("/organiser");
    await page.waitForLoadState("networkidle");
    await argosScreenshot(page, "organiser-landing");
  });

  test("organiser listings page visual snapshot", async ({ page }) => {

    await organiserLogin(page);
    await page.goto("/organiser/listings");
    await page.waitForLoadState("networkidle");
    await argosScreenshot(page, "organiser-listings");
  });

  test("organiser event dashboard visual snapshot", async ({ page }) => {

    await organiserLogin(page);
    await page.goto("/organiser/events/seed-event-001/dashboard");
    await page.waitForLoadState("networkidle");
    await argosScreenshot(page, "organiser-event-dashboard");
  });

  test("ticket tiers show fill progress per tier", async ({ page }) => {
    await organiserLogin(page);
    await page.goto("/organiser/events/seed-event-001/dashboard");

    await expect(page.getByText("Ticket tiers")).toBeVisible();
    await expect(page.getByText("Sold / Cap").first()).toBeVisible();

    const bars = page.getByRole("progressbar");
    await expect(bars).toHaveCount(3);
    await expect(page.getByRole("progressbar", { name: /^Early Bird: \d+ of 80 sold$/ })).toBeVisible();
    await expect(page.getByRole("progressbar", { name: /^General: \d+ of 150 sold$/ })).toBeVisible();
    await expect(page.getByRole("progressbar", { name: /^Late Entry: \d+ of 90 sold$/ })).toBeVisible();
  });

  test("posting an announcement saves it and sends it by email", async ({ page }) => {
    const title = `E2E announcement ${Date.now()}`;
    try {
      await organiserLogin(page);
      await page.goto("/organiser/events/seed-event-001/dashboard?panel=announce");

      await page.getByLabel("Title").fill(title);
      const editor = page.locator('[contenteditable="true"]');
      await editor.click();
      await editor.pressSequentially("The transition area opens at 5am.");

      const posted = page.waitForResponse(
        (res) => res.url().includes("/announcements") && res.request().method() === "POST",
      );
      await page.getByRole("button", { name: "Post announcement" }).click();
      const response = await posted;
      expect(response.status()).toBe(201);

      const body = await response.json();
      expect(body.title).toBe(title);
      expect(typeof body.emailed).toBe("number");

      await expect(page.getByText(title)).toBeVisible();
      await expect(page.getByTestId("announcement-post-notice")).toContainText("Posted");
    } finally {
      await prisma.announcement.deleteMany({ where: { eventId: "seed-event-001", title } });
    }
  });

  test("announcement editor applies bold formatting to new text", async ({ page }) => {
    await organiserLogin(page);
    await page.goto("/organiser/events/seed-event-001/dashboard?panel=announce");

    const editor = page.locator('[contenteditable="true"]');
    await expect(editor).toBeVisible();
    await editor.click();
    await page.getByRole("button", { name: /bold/i }).click();
    await editor.pressSequentially("Hello bold");

    expect(await editor.innerHTML()).toMatch(/<(b|strong)[\s>]/i);
  });

  test("event dashboard leads with registrations and one primary action", async ({ page }) => {
    await organiserLogin(page);
    await page.goto("/organiser/events/seed-event-001/dashboard");

    const manage = page.getByRole("button", { name: "Manage registrations" });
    await expect(manage).toBeVisible();
    await expect(page.getByRole("button", { name: "Check-in QR" })).toBeVisible();
    await expect(page.getByRole("button", { name: "New announcement" })).toHaveCount(1);

    const regs = page.getByRole("heading", { name: "Registrations" });
    const anns = page.getByRole("heading", { name: "Announcements" });
    await expect(regs).toBeVisible();
    const order = await regs.evaluate(
      (a, b) => !!(a.compareDocumentPosition(b as Node) & Node.DOCUMENT_POSITION_FOLLOWING),
      await anns.elementHandle(),
    );
    expect(order).toBe(true);

    await page.getByRole("button", { name: "New announcement" }).click();
    await page.waitForURL("**panel=announce");
    const dialog = page.getByRole("dialog");
    await expect(dialog.getByText("Notify registered athletes")).toBeVisible();
    await dialog.getByRole("button", { name: "Cancel" }).click();
    await expect(dialog).toHaveCount(0);
    await expect(page).not.toHaveURL(/panel=announce/);
  });

  test("profile settings reposition Done saves and confirms", async ({ page }) => {
    await organiserLogin(page);
    await page.goto("/organiser/profile");

    await openOrganiserSettings(page);
    await expect(page.getByText("Cover photo")).toBeVisible();

    await page.getByRole("button", { name: "Reposition" }).first().click();
    await page.getByRole("button", { name: "Done" }).first().click();

    await expect(page.getByText("Saved")).toBeVisible();
  });

  test("settings modal notification switches save, and it closes on Manage payments", async ({ page }) => {
    await organiserLogin(page);
    await page.goto("/organiser/profile");

    const settings = await openOrganiserSettings(page);
    await settings.getByRole("button", { name: "Notifications", exact: true }).click();
    const registrations = settings.getByRole("switch", { name: "New registration" });
    await expect(settings.getByRole("switch", { name: "Event approved" })).toHaveAttribute("aria-checked", "true");
    await expect(settings.getByRole("switch", { name: "Event rejected" })).toHaveAttribute("aria-checked", "true");
    await expect(registrations).toHaveAttribute("aria-checked", "true");

    try {
      const save = settings.getByRole("button", { name: /^save$/i });
      await expect(save).toBeDisabled();
      await registrations.click();
      await expect(registrations).toHaveAttribute("aria-checked", "false");
      const unsaved = await (await page.request.get("/api/organiser/profile")).json();
      expect(unsaved.notifyNewRegistration).toBe(true);

      await Promise.all([
        page.waitForResponse(r => r.url().includes("/api/organiser/profile") && r.request().method() === "PATCH" && r.ok()),
        save.click(),
      ]);
      await expect(settings.getByText("Saved")).toBeVisible();
      const profile = await (await page.request.get("/api/organiser/profile")).json();
      expect(profile.notifyNewRegistration).toBe(false);
      expect(profile.notifyEventApproved).toBe(true);
    } finally {
      const restored = await page.request.patch("/api/organiser/profile", { data: { notifyNewRegistration: true } });
      expect(restored.ok()).toBe(true);
    }

    await settings.getByRole("button", { name: "Payments", exact: true }).click();
    await settings.getByRole("link", { name: "Manage payments" }).click();
    await expect(page).toHaveURL(/\/organiser\/payments/);
    await expect(settings).toHaveCount(0);
  });

  test("only the owner can change whether managers are notified", async ({ page, browser }) => {
    test.slow();
    await organiserLogin(page);

    await expect.poll(async () => {
      try {
        return (await page.request.patch("/api/organiser/profile", { data: { notifyManagers: true } })).ok();
      } catch { return false; }
    }).toBe(true);

    await page.goto("/organiser/profile");
    const settings = await openOrganiserSettings(page);
    await settings.getByRole("button", { name: "Notifications", exact: true }).click();
    const toggle = settings.getByRole("switch", { name: "Include managers" });
    await expect(toggle).toBeEnabled();
    await expect(toggle).toHaveAttribute("aria-checked", "true");

    try {
      await toggle.click();
      await expect(toggle).toHaveAttribute("aria-checked", "false");
      await Promise.all([
        page.waitForResponse(r => r.url().includes("/api/organiser/profile") && r.request().method() === "PATCH" && r.ok()),
        settings.getByRole("button", { name: /^save$/i }).click(),
      ]);

      const managerContext = await browser.newContext();
      const manager = await managerContext.newPage();
      await organiserMemberLogin(manager);

      const refused = await manager.request.patch("/api/organiser/profile", { data: { notifyManagers: true } });
      expect(refused.status()).toBe(403);
      const feed = await (await manager.request.get("/api/organiser/notifications")).json();
      expect(feed.notifications).toEqual([]);

      await manager.goto("/organiser/profile");
      const managerSettings = await openOrganiserSettings(manager);
      await managerSettings.getByRole("button", { name: "Notifications", exact: true }).click();
      await expect(managerSettings.getByRole("switch", { name: "Include managers" })).toBeDisabled();
      await expect(managerSettings.getByRole("switch", { name: "New registration" })).toBeDisabled();
      const refusedKind = await manager.request.patch("/api/organiser/profile", { data: { notifyNewRegistration: false } });
      expect(refusedKind.status()).toBe(403);
      await expect(managerSettings.getByText("Only the owner can change this.")).toBeVisible();
      await expect(managerSettings.getByRole("button", { name: /^save$/i })).toHaveCount(0);
      await managerContext.close();
    } finally {
      await expect.poll(async () => {
        try {
          return (await page.request.patch("/api/organiser/profile", { data: { notifyManagers: true } })).ok();
        } catch { return false; }
      }).toBe(true);
    }
  });

  test("organiser payments page visual snapshot", async ({ page }) => {

    await organiserLogin(page);
    await page.goto("/organiser/payments");
    await page.waitForLoadState("networkidle");
    await argosScreenshot(page, "organiser-payments");
  });

  test("top nav distinguishes Organisation from My profile", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await organiserLogin(page);
    const orgNav = page.locator("nav").getByRole("link", { name: "Organisation", exact: true });
    await expect(orgNav).toBeVisible();
    await Promise.all([
      page.waitForURL(/\/organiser\/profile/),
      orgNav.click(),
    ]);
  });

  test("phone nav has one menu holding everything", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 800 });
    await organiserLogin(page);
    await page.goto("/organiser/dashboard");

    const nav = page.locator("nav");
    const toggle = nav.getByRole("button", { name: "Toggle menu" });
    await expect(toggle).toBeVisible();
    await expect(nav.locator("button:visible")).toHaveCount(2);

    await toggle.click();
    for (const name of ["Dashboard", "Listings", "Organisation", "Members", "Payments", "Home", "Athlete profile"]) {
      await expect(nav.getByRole("link", { name, exact: true }).last()).toBeVisible();
    }
    await expect(nav.getByRole("button", { name: "Apex Endurance Events", exact: true })).toBeVisible();
    await expect(nav.getByRole("button", { name: "Settings", exact: true })).toBeVisible();
    await expect(nav.getByRole("button", { name: "Sign Out", exact: true })).toBeVisible();
  });

  test("payments page shows ABN field for Stripe connection", async ({ page }) => {
    await organiserLogin(page);
    await page.goto("/organiser/payments");
    await page.waitForLoadState("domcontentloaded");
    await expect(page.getByText(/ABN or ACN/i).first()).toBeVisible({ timeout: 20000 });
    await expect(page.getByPlaceholder("12 345 678 901")).toBeVisible();
  });

  test("payments date of birth uses the themed calendar", async ({ page }) => {
    await organiserLogin(page);
    await page.goto("/organiser/payments");
    const dob = page.locator("#organiser-dob");
    await expect(dob).toBeVisible({ timeout: 20000 });
    await expect(page.locator('input[type="date"]')).toHaveCount(0);

    await dob.click();
    const header = page.getByRole("button", { name: /^[A-Z][a-z]+ \d{4}$/ });
    await expect(header).toBeVisible();
    await header.click();
    await expect(page.getByRole("button", { name: "1990", exact: true })).toBeVisible();
  });

  test("payments page waits on Stripe instead of offering setup again", async ({ page }) => {
    await page.route("**/api/organiser/profile", async (route) => {
      if (route.request().method() !== "GET") return route.continue();
      const res = await route.fetch();
      const body = await res.json();
      await route.fulfill({ response: res, json: { ...body, stripeAccountId: "acct_e2e_review", stripeOnboardingComplete: false } });
    });
    await page.route("**/api/organiser/stripe/status", (route) =>
      route.fulfill({ json: { connected: true, chargesEnabled: false, payoutsEnabled: false, actionRequired: false } }));

    await organiserLogin(page);
    await page.goto("/organiser/payments");

    await expect(page.getByText(/stripe is reviewing your details/i)).toBeVisible({ timeout: 20000 });
    await expect(page.getByRole("button", { name: /continue stripe setup/i })).toHaveCount(0);
    await expect(page.getByRole("button", { name: /connect with stripe/i })).toHaveCount(0);
    await expect(page.getByRole("button", { name: /check again/i })).toBeVisible();
  });

  test("payments page still offers setup when Stripe needs more from the organiser", async ({ page }) => {
    await page.route("**/api/organiser/profile", async (route) => {
      if (route.request().method() !== "GET") return route.continue();
      const res = await route.fetch();
      const body = await res.json();
      await route.fulfill({ response: res, json: { ...body, stripeAccountId: "acct_e2e_due", stripeOnboardingComplete: false } });
    });
    await page.route("**/api/organiser/stripe/status", (route) =>
      route.fulfill({ json: { connected: true, chargesEnabled: false, payoutsEnabled: false, actionRequired: true } }));

    await organiserLogin(page);
    await page.goto("/organiser/payments");

    await expect(page.getByRole("button", { name: /continue stripe setup/i }).first()).toBeVisible({ timeout: 20000 });
    await expect(page.getByText(/stripe is reviewing your details/i)).toHaveCount(0);
  });

  test("Stripe return page is dark and tells review apart from unfinished setup", async ({ page }) => {
    let actionRequired = false;
    await page.route("**/api/organiser/stripe/status", (route) =>
      route.fulfill({ json: { connected: true, chargesEnabled: false, payoutsEnabled: false, actionRequired } }));

    await organiserLogin(page);
    await page.goto("/organiser/payments/return");
    await expect(page.getByRole("heading", { name: /stripe is reviewing/i })).toBeVisible({ timeout: 20000 });

    const bg = await page.locator("main").first().evaluate((el) => getComputedStyle(el).backgroundColor);
    const [r, g, b] = (bg.match(/\d+/g) ?? []).map(Number);
    expect(r + g + b).toBeLessThan(150);

    actionRequired = true;
    await page.reload();
    await expect(page.getByRole("heading", { name: /not quite finished/i })).toBeVisible({ timeout: 20000 });
    await expect(page.getByRole("link", { name: /back to payments/i })).toBeVisible();
  });

  test("new listing information card supports multiple PDFs with labels, reorder and remove", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await organiserLogin(page);
    await page.goto("/organiser/new-listing");
    await expect(page.getByText("Event information", { exact: true })).toBeVisible({ timeout: 10000 });
    await expect(page.getByText(/add pdfs/i)).toBeVisible();

    const pdfInput = page.locator('input[type="file"][accept="application/pdf"]');
    await pdfInput.setInputFiles([
      { name: "course-map.pdf", mimeType: "application/pdf", buffer: Buffer.from("%PDF-1.4 course map") },
      { name: "rules.pdf", mimeType: "application/pdf", buffer: Buffer.from("%PDF-1.4 rules") },
    ]);

    await expect(page.getByText(/course-map\.pdf/i)).toBeVisible();
    await expect(page.getByText(/rules\.pdf/i)).toBeVisible();

    await page.getByPlaceholder(/label \(e\.g\. course map\)/i).nth(0).fill("Course Map");
    await expect(page.getByRole("button", { name: "Remove PDF" }).first()).toBeVisible();
    await expect(page.getByRole("button", { name: "Move up" }).first()).toBeDisabled();
    await page.getByRole("button", { name: "Move down" }).first().click();

    await page.getByRole("button", { name: "Remove PDF" }).nth(1).click();
    await expect(page.getByText(/course-map\.pdf/i)).not.toBeVisible();
    await expect(page.getByText(/rules\.pdf/i)).toBeVisible();
  });

  test("organiser guide page is gone from the nav and the route", async ({ page }) => {

    await organiserLogin(page);
    await page.goto("/organiser/dashboard");
    await expect(page.getByRole("link", { name: "Listings", exact: true }).first()).toBeVisible();
    await expect(page.getByRole("link", { name: "Guide", exact: true })).toHaveCount(0);

    const res = await page.goto("/organiser/how-it-works");
    expect(res?.status()).toBe(404);
  });

  test("organiser profile page visual snapshot", async ({ page }) => {

    await organiserLogin(page);
    await page.goto("/organiser/profile");
    await page.waitForLoadState("networkidle");
    await argosScreenshot(page, "organiser-profile");
  });
});

test.describe("organiser header logo", () => {
  test("takes an organiser from the dashboard to the Startline home page", async ({ page }) => {
    await organiserLogin(page);
    const logo = page.locator("nav").getByRole("link", { name: "Startline home" }).first();
    await expect(logo).toHaveAttribute("href", "/");
    await logo.click();
    await expect(page).toHaveURL(/localhost:\d+\/$/);
  });

  test("the organiser portal footer has no organiser login button", async ({ page }) => {
    await organiserLogin(page);
    await expect(page.locator("footer").getByRole("link", { name: "Organiser Login" })).toHaveCount(0);
  });
});
