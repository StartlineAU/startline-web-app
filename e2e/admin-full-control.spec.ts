import { test, expect } from "@playwright/test";
import { pickTime, openDetail, pickSingleDayToday, chooseDiscipline } from "./helpers";
import { adminLogin } from "./helpers";

const ts = () => Date.now().toString().slice(-6);
const futureDate = (days: number) => new Date(Date.now() + days * 86400000).toISOString().slice(0, 10);

async function getApexOrganiserId(page: import("@playwright/test").Page): Promise<string> {
  const res = await page.request.get("/api/admin/organisers");
  expect(res.ok()).toBeTruthy();
  const orgs = await res.json();
  const apex = orgs.find((o: { orgName: string | null }) => o.orgName === "Apex Endurance Events");
  expect(apex).toBeTruthy();
  return apex.id;
}

async function createEventViaApi(
  page: import("@playwright/test").Page,
  title: string,
  organiserId: string,
  submit = false,
): Promise<string> {
  const res = await page.request.post("/api/admin/events", {
    data: {
      title,
      discipline: "running",
      eventDate: futureDate(120),
      startTime: "08:00",
      endTime: "10:00",
      venue: "Test Venue",
      address: "1 Test St, Sydney NSW 2000",
      city: "Sydney",
      state: "nsw",
      format: "individual",
      level: "moderate",
      categories: ["10K"],
      cap: 200,
      waves: [{ label: "General", price: "50" }],
      refundPolicy: "No refunds",
      registrationType: "external",
      registrationUrl: "https://example.com/reg",
      submit,
      organiserId,
    },
  });
  expect(res.ok()).toBeTruthy();
  const body = await res.json();
  return body.id;
}

test.describe("admin event creation", () => {
  test("events page exposes create and edit actions", async ({ page }) => {
    await adminLogin(page);
    await page.goto("/admin/events?status=APPROVED");

    await expect(page.getByRole("link", { name: /create event/i })).toBeVisible();
    await expect(page.getByRole("link", { name: /edit/i }).first()).toBeVisible();
  });

  test("create page shows organiser selector with seeded organisers", async ({ page }) => {
    await adminLogin(page);
    await page.goto("/admin/events/create");
    await page.waitForLoadState("networkidle");

    await expect(page.getByRole("heading", { name: /create event/i })).toBeVisible();
    const select = page.locator("select").first();
    await expect(select).toBeVisible();
    await expect(select).toContainText("Apex Endurance Events");
    await expect(page.getByRole("textbox", { name: "Event title" })).toBeVisible();
  });

  test("admin can fill the listing editor and save a draft", async ({ page }) => {
    await adminLogin(page);
    const organiserId = await getApexOrganiserId(page);
    const title = `E2E Admin Wizard ${ts()}`;

    await page.goto("/admin/events/create");
    await page.waitForLoadState("networkidle");
    await page.locator("select").first().selectOption(organiserId);

    await chooseDiscipline(page, "Running");
    await page.getByRole("textbox", { name: "Event title" }).fill(title);

    await page.getByRole("textbox", { name: "Event description" }).fill(`E2E description for ${title}`);
    await page.getByLabel("Ticket category name").fill("Standard Entry");
    await page.getByLabel("Ticket price").fill("50");
    await page.getByLabel("Tickets available", { exact: true }).fill("1000");

    await pickSingleDayToday(page);
    await openDetail(page, "time");
    await pickTime(page, "Start time", { hour: "9", minute: "00", period: "AM" });
    await openDetail(page, "location");
    await page.getByPlaceholder(/start typing an address/i).fill("1 Test St, Sydney NSW 2000");
    await page.getByPlaceholder(/e.g. Melbourne/i).fill("Sydney");
    await page.getByRole("combobox", { name: /state/i }).click();
    await page.getByRole("option", { name: /NSW/ }).click();
    await expect(page.getByTestId("event-format")).toContainText("Individual");
    await openDetail(page, "divisions");
    await page.getByRole("button", { name: /^10km$/i }).click();
    await openDetail(page, "intensity");
    await page.getByRole("button", { name: /^moderate/i }).click();

    await page.getByRole("button", { name: /save draft/i }).first().click();
    await page.waitForURL("**/admin/events", { timeout: 20000 });
  });

  test("creating an event on behalf of a verified organiser goes live and is attributed to them", async ({ page }) => {
    await adminLogin(page);
    const organiserId = await getApexOrganiserId(page);
    const title = `E2E Admin Event ${ts()}`;

    const eventId = await createEventViaApi(page, title, organiserId, true);

    await page.goto("/admin/events?status=APPROVED");
    await expect(page.getByText(title, { exact: false })).toBeVisible({ timeout: 10000 });

    const evtRes = await page.request.get(`/api/admin/events/${eventId}`);
    expect(evtRes.ok()).toBeTruthy();
    const evt = await evtRes.json();
    expect(evt.organiserId).toBe(organiserId);

    const auditRes = await page.request.get("/api/admin/audit?action=CREATE_EVENT&limit=50");
    const audit = await auditRes.json();
    const logs = Array.isArray(audit.logs) ? audit.logs : [];
    expect(logs.some((l: { meta: { title?: string } | null }) => l.meta?.title === title)).toBeTruthy();
  });
});

test.describe("admin event editing", () => {
  test("can edit a live (APPROVED) event without losing live status", async ({ page }) => {
    await adminLogin(page);
    const organiserId = await getApexOrganiserId(page);
    const originalTitle = `E2E Live Edit ${ts()}`;
    const newTitle = `${originalTitle} — edited`;

    const eventId = await createEventViaApi(page, originalTitle, organiserId, true);

    await page.goto(`/admin/events/${eventId}/edit`);
    await page.waitForLoadState("networkidle");
    await expect(page.getByRole("heading", { name: /edit event/i })).toBeVisible();
    await expect(page.getByPlaceholder(/Apex Throwdown/i)).toHaveValue(originalTitle);

    await page.getByPlaceholder(/Apex Throwdown/i).fill(newTitle);
    await page.getByRole("button", { name: /save changes/i }).click();
    await page.waitForURL("**/admin/events**", { timeout: 20000 });

    await expect.poll(async () => {
      const res = await page.request.get(`/api/admin/events/${eventId}`);
      if (!res.ok()) return null;
      const ev = await res.json() as { title: string; status: string };
      return `${ev.status}:${ev.title}`;
    }, { timeout: 15000 }).toBe(`APPROVED:${newTitle}`);
  });

  test("can edit a draft event", async ({ page }) => {
    await adminLogin(page);
    const organiserId = await getApexOrganiserId(page);
    const originalTitle = `E2E Draft Edit ${ts()}`;
    const newTitle = `${originalTitle} — edited`;

    const eventId = await createEventViaApi(page, originalTitle, organiserId, false);

    await page.goto(`/admin/events/${eventId}/edit`);
    await page.waitForLoadState("networkidle");
    await expect(page.getByPlaceholder(/Apex Throwdown/i)).toHaveValue(originalTitle);

    await page.getByPlaceholder(/Apex Throwdown/i).fill(newTitle);
    await page.getByRole("button", { name: /save draft/i }).first().click();
    await page.waitForURL("**/admin/events**", { timeout: 20000 });
  });
});

test.describe("admin user editing", () => {
  test("can edit a user's name and see the update in the list", async ({ page }) => {
    await adminLogin(page);
    const newName = `E2E Updated User ${ts()}`;

    await page.goto("/admin/users");
    await page.waitForLoadState("networkidle");

    await page.getByPlaceholder(/search by name, email, or username/i).fill("harper.jones@startline.test");
    await page.getByRole("button", { name: /search/i }).click();

    await expect(page.getByRole("button", { name: /edit/i })).toHaveCount(1, { timeout: 15000 });

    await page.getByRole("button", { name: /edit/i }).first().click();
    await expect(page.getByText("Edit user")).toBeVisible();

    await page.getByPlaceholder("Full name").fill(newName);

    await page.getByRole("button", { name: /save changes/i }).click();

    await expect(page.getByText("Edit user")).not.toBeVisible({ timeout: 10000 });
    await expect(page.getByText(newName, { exact: false })).toBeVisible({ timeout: 15000 });

    const auditRes = await page.request.get("/api/admin/audit?action=EDIT_USER&limit=50");
    const audit = await auditRes.json();
    const logs = Array.isArray(audit.logs) ? audit.logs : [];
    expect(
      logs.some((l: { meta: { fields?: string[] } | null }) =>
        Array.isArray(l.meta?.fields) && l.meta!.fields!.includes("name")),
    ).toBeTruthy();
  });
});
