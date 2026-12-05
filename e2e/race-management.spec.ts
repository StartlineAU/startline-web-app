import { test, expect, type Locator } from "@playwright/test";
import { PrismaClient } from "@prisma/client";
import { PrismaPg } from "@prisma/adapter-pg";
import { ensureDatabaseUrl, organiserLogin, resetRegistration } from "./helpers";

const EVENT_ID = "seed-event-001";
const DASHBOARD = `/organiser/events/${EVENT_ID}/dashboard`;
const MANAGE = `${DASHBOARD}?panel=manage`;

async function pickResultTime(dialog: Locator, hours: number, minutes: number, seconds: number) {
  for (const [label, value] of [["Hours", hours], ["Minutes", minutes], ["Seconds", seconds]] as const) {
    await dialog.getByRole("button", { name: label, exact: true }).click();
    const text = label === "Hours" ? String(value) : String(value).padStart(2, "0");
    await dialog.getByRole("option").filter({ hasText: new RegExp(`^${text}$`) }).click();
  }
}

test.describe("race management", () => {
  test("opens race management on the event dashboard", async ({ page }) => {
    await organiserLogin(page);
    await page.goto(DASHBOARD);
    await page.waitForLoadState("networkidle");

    await page.getByRole("button", { name: /manage registrations/i }).click();
    await page.waitForURL(`**panel=manage**`);
    await expect(page.getByRole("button", { name: /back to overview/i })).toBeVisible();
    await expect(page.getByRole("button", { name: /before race/i })).toBeVisible();
    await expect(page.getByText("Alex Turner").first()).toBeVisible();
  });

  test("legacy /registrations URL redirects into dashboard manage panel", async ({ page }) => {
    await organiserLogin(page);
    await page.goto(`/organiser/events/${EVENT_ID}/registrations`);
    await page.waitForURL(`**/dashboard?panel=manage`);
    await expect(page.getByRole("button", { name: /before race/i })).toBeVisible();
  });

  test("searches the allocation board across every wave", async ({ page }) => {
    await organiserLogin(page);
    await page.goto(MANAGE);
    await page.waitForLoadState("networkidle");

    await page.getByPlaceholder(/search any wave/i).fill("Alex Turner");
    await expect(page.getByText("Alex Turner")).toBeVisible();
    await expect(page.getByText("Bree Collins")).toHaveCount(0);
  });

  test("wave builder keeps rules tucked away until asked for (#554)", async ({ page }) => {
    await organiserLogin(page);
    await page.goto(MANAGE);
    await page.getByRole("button", { name: /manage waves/i }).click();

    const dialog = page.getByRole("dialog", { name: /build start waves/i });
    await expect(dialog).toBeVisible();

    await expect(dialog.getByText("finish up to 50 min")).toBeVisible();
    await expect(dialog.getByLabel("Minimum finish minutes for Wave A")).toBeVisible();

    await dialog.getByRole("button", { name: /add another wave/i }).click();
    await expect(dialog.getByLabel("Wave name for Wave D")).toBeVisible();
    await expect(dialog.getByLabel("Maximum athletes in Wave D")).toBeVisible();
    await expect(dialog.getByLabel("Minimum finish minutes for Wave D")).toHaveCount(0);
    const rulesToggle = dialog.getByRole("button", { name: /add rules/i });
    await expect(rulesToggle).toHaveAttribute("aria-expanded", "false");

    await rulesToggle.click();
    const waveDRules = dialog.getByRole("group", { name: "Rules for Wave D" });
    await expect(waveDRules.getByLabel("Minimum finish minutes for Wave D")).toBeVisible();
    await waveDRules.getByRole("button", { name: "Female", exact: true }).click();
    await expect(dialog.getByText(/^For: Female/)).toBeVisible();

    await waveDRules.getByRole("button", { name: /clear rules/i }).click();
    await expect(dialog.getByText(/^For: Anyone/)).toBeVisible();

    await dialog.getByRole("button", { name: /^close$/i }).first().click();
    await expect(dialog).toHaveCount(0);
  });

  test("moves an athlete into a wave in bulk", async ({ page }) => {
    await organiserLogin(page);
    await resetRegistration(page, "Oscar De Luca", { startWaveId: null });
    await page.goto(MANAGE);
    await page.waitForLoadState("networkidle");

    await page.getByRole("checkbox", { name: /select oscar de luca/i }).click();
    await page.getByLabel(/destination wave/i).click();
    await page.getByRole("option", { name: "Wave A" }).click();
    await page.getByRole("button", { name: /^move$/i }).click();

    await expect(page.getByText(/moved 1 athlete to wave a/i)).toBeVisible();
    await page.getByPlaceholder(/search any wave/i).fill("Oscar De Luca");
    await expect(page.getByText("Oscar De Luca")).toBeVisible();
    await expect(page.getByText("Wave A", { exact: true })).toBeVisible();
  });

  test("drags an athlete into another wave", async ({ page }) => {
    await organiserLogin(page);
    await page.goto(MANAGE);
    await page.waitForLoadState("networkidle");

    const handle = page.getByRole("button", { name: /drag dana wilson/i });
    await expect(handle).toBeVisible();
    const waveC = page.getByText("Wave C", { exact: true });
    await expect(waveC).toBeVisible();

    await handle.scrollIntoViewIfNeeded();
    const hb = (await handle.boundingBox())!;
    await page.mouse.move(hb.x + hb.width / 2, hb.y + hb.height / 2);
    await page.mouse.down();
    await page.mouse.move(hb.x + 30, hb.y + 30, { steps: 4 });

    const vh = page.viewportSize()!.height;
    for (let i = 0; i < 10; i++) {
      await page.mouse.move(hb.x + 30, vh - 6, { steps: 2 });
      await page.waitForTimeout(120);
    }
    const tb = (await waveC.boundingBox())!;
    await page.mouse.move(tb.x + tb.width / 2, tb.y + tb.height / 2, { steps: 8 });
    await page.mouse.up();

    await page.getByPlaceholder(/search any wave/i).fill("Dana Wilson");
    await expect(page.getByText("1 match")).toBeVisible();
    await expect(page.getByText("Wave C", { exact: true })).toBeVisible();
  });

  test("edits wave and bib for an athlete from the board", async ({ page }) => {
    await organiserLogin(page);
    await page.goto(MANAGE);
    await page.waitForLoadState("networkidle");

    await page.getByPlaceholder(/search any wave/i).fill("Oscar De Luca");
    await page.getByRole("button", { name: /edit oscar de luca/i }).click();

    const editDialog = page.getByRole("dialog");
    await editDialog.getByLabel(/start wave/i).click();
    await editDialog.getByRole("option", { name: /^Wave B/ }).click();
    await editDialog.getByLabel(/bib number/i).fill("777");
    await editDialog.getByRole("button", { name: /^save$/i }).click();

    await expect(page.getByRole("dialog")).toHaveCount(0);
    await expect(page.getByText("#777")).toBeVisible();

    await page.reload();
    await page.waitForLoadState("networkidle");
    await page.getByPlaceholder(/search any wave/i).fill("Oscar De Luca");
    await expect(page.getByText("#777")).toBeVisible();
  });

  test("auto-scrolls during a drag so off-screen waves stay reachable", async ({ page }) => {
    await organiserLogin(page);
    await page.goto(MANAGE);
    await page.waitForLoadState("networkidle");

    const handle = page.getByRole("button", { name: /drag dana wilson/i });
    await handle.scrollIntoViewIfNeeded();
    const hb = (await handle.boundingBox())!;
    const vh = page.viewportSize()!.height;

    await page.mouse.move(hb.x + hb.width / 2, hb.y + hb.height / 2);
    await page.mouse.down();
    await page.mouse.move(hb.x + 30, hb.y + 30, { steps: 4 });
    const before = await page.evaluate(() => window.scrollY);
    for (let i = 0; i < 10; i++) {
      await page.mouse.move(hb.x + 30, vh - 6, { steps: 2 });
      await page.waitForTimeout(120);
    }
    const after = await page.evaluate(() => window.scrollY);
    await page.mouse.up();

    expect(after).toBeGreaterThan(before);
  });

  test("moves an athlete with the keyboard from the drag handle", async ({ page }) => {
    await organiserLogin(page);
    await page.goto(MANAGE);
    await page.waitForLoadState("networkidle");

    const handle = page.getByRole("button", { name: /drag george kim/i });
    await handle.scrollIntoViewIfNeeded();
    await handle.focus();

    await page.keyboard.press("Enter");
    await expect(page.getByText("Moving George Kim", { exact: true })).toBeVisible();

    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("Enter");
    await expect(page.getByText(/moved 1 athlete to/i)).toBeVisible();
  });

  test("Escape cancels a keyboard move without changing the wave", async ({ page }) => {
    await organiserLogin(page);
    await page.goto(MANAGE);
    await page.waitForLoadState("networkidle");

    const handle = page.getByRole("button", { name: /drag ivy martin/i });
    await handle.scrollIntoViewIfNeeded();
    await handle.focus();
    await page.keyboard.press("Enter");
    await expect(page.getByText("Moving Ivy Martin", { exact: true })).toBeVisible();

    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("Escape");

    await expect(page.getByText("Moving Ivy Martin", { exact: true })).toHaveCount(0);
    await expect(page.getByText(/moved \d+ athlete/i)).toHaveCount(0);
  });

  test("edit dialog wave change regroups the board without a refresh", async ({ page }) => {
    await organiserLogin(page);
    await page.goto(MANAGE);
    await page.waitForLoadState("networkidle");

    await page.getByPlaceholder(/search any wave/i).fill("Leo Robinson");
    await page.getByRole("button", { name: /edit leo robinson/i }).click();
    const dialog = page.getByRole("dialog");
    await dialog.getByLabel(/start wave/i).click();
    await dialog.getByRole("option", { name: /^Wave A/ }).click();
    await dialog.getByRole("button", { name: /^save$/i }).click();
    await expect(dialog).toHaveCount(0);

    const row = page.locator("div", { hasText: /^Leo Robinson/ }).last();
    await expect(row.getByText("Wave A", { exact: true })).toBeVisible();
  });

  test("finish time is picked from dropdowns, so junk can never be saved", async ({ page }) => {
    await organiserLogin(page);
    await page.goto(MANAGE);
    await page.waitForLoadState("networkidle");
    await page.getByRole("button", { name: /after race/i }).click();

    const block = page
      .locator("div.flex.items-center.gap-2", { hasText: "Jack Thompson" })
      .filter({ hasText: /@/ })
      .first();
    await block.getByRole("button", { name: /add result|edit result/i }).click();

    const dialog = page.getByRole("dialog");
    await expect(dialog.getByRole("textbox", { name: /^time$/i })).toHaveCount(0);
    await pickResultTime(dialog, 1, 8, 22);
    await dialog.getByRole("button", { name: /save result/i }).click();
    await expect(dialog).toHaveCount(0);
    await expect(block.getByText("1:08:22").locator("visible=true")).toBeVisible();
  });

  test("rejects an unreadable estimated finish instead of wiping it", async ({ page }) => {
    await organiserLogin(page);
    await page.goto(MANAGE);
    await page.waitForLoadState("networkidle");

    await page.getByPlaceholder(/search any wave/i).fill("Kara Adams");
    await page.getByRole("button", { name: /edit kara adams/i }).click();
    const dialog = page.getByRole("dialog");
    await dialog.getByLabel(/estimated finish/i).fill("whenever");
    await dialog.getByRole("button", { name: /^save$/i }).click();

    await expect(dialog).toHaveCount(1);
    await expect(dialog.getByText(/must look like/i)).toBeVisible();
  });

  test.fixme("results import preview reports unmatched athletes and unreadable times", async ({ page }) => {
    await organiserLogin(page);
    await page.goto(MANAGE);
    await page.waitForLoadState("networkidle");
    await page.getByRole("button", { name: /after race/i }).click();

    await page.getByRole("button", { name: /import results/i }).click();
    const dialog = page.getByRole("dialog");
    await dialog.getByLabel(/or paste rows/i).fill(
      "email,time,placement\n" +
      "eli.patel@example.com,44:12,5\n" +
      "hannah.jones@example.com,not-a-time,6\n" +
      "nobody@nowhere.com,30:00,9"
    );
    await dialog.getByRole("button", { name: /preview pasted data/i }).click();

    await expect(dialog.getByText(/2 matched/i)).toBeVisible();
    await expect(dialog.getByText(/1 unmatched/i)).toBeVisible();
    await expect(dialog.getByText(/1 invalid/i)).toBeVisible();
    await expect(dialog.getByRole("button", { name: /apply \d+ changes?/i })).toBeDisabled();

    await dialog.getByLabel(/time for hannah jones/i).fill("45:00");
    await expect(dialog.getByRole("button", { name: /apply 2 changes/i })).toBeEnabled();
    await dialog.getByRole("button", { name: /apply 2 changes/i }).click();

    await expect(dialog).toHaveCount(0);
    await expect(page.getByText(/updated 2 results/i)).toBeVisible();
  });

  test("every wave-builder input has an accessible name", async ({ page }) => {
    await organiserLogin(page);
    await page.goto(MANAGE);

    await page.getByRole("button", { name: /manage waves/i }).click();
    await expect(page.getByRole("dialog")).toBeVisible();

    const unlabelled = await page.evaluate(() => {
      const d = document.querySelector('[role="dialog"]')!;
      return [...d.querySelectorAll("input")].filter((i) => {
        const id = i.getAttribute("id");
        return !(
          (id && d.querySelector(`label[for="${id}"]`)) ||
          i.closest("label") ||
          i.getAttribute("aria-label") ||
          i.getAttribute("aria-labelledby")
        );
      }).length;
    });
    expect(unlabelled).toBe(0);
  });

  test("an optimistic move rolls back and reports the error when the server fails", async ({ page }) => {
    await organiserLogin(page);
    await page.goto(MANAGE);
    await page.waitForLoadState("networkidle");

    await page.route("**/registrations/move", (route) =>
      route.fulfill({
        status: 500,
        contentType: "application/json",
        body: JSON.stringify({ error: "Server exploded." }),
      }),
    );

    await page.getByPlaceholder(/search any wave/i).fill("Fatima Hassan");
    const before = await page.locator("div", { hasText: /^Fatima Hassan/ }).last().innerText();

    await page.getByRole("checkbox", { name: /select fatima hassan/i }).click();
    await page.getByLabel(/destination wave/i).click();
    await page.getByRole("option", { name: "Wave A" }).click();
    await page.getByRole("button", { name: /^move$/i }).click();

    await expect(page.getByText(/server exploded/i)).toBeVisible();
    expect(await page.locator("div", { hasText: /^Fatima Hassan/ }).last().innerText()).toBe(before);
  });

  test("exports Excel workbook from Export menu", async ({ page }) => {
    test.setTimeout(60_000);
    await organiserLogin(page);
    await page.goto(MANAGE);
    await page.waitForLoadState("networkidle");

    await page.getByRole("button", { name: /^export$/i }).click();
    const [download] = await Promise.all([
      page.waitForEvent("download"),
      page.getByRole("menuitem", { name: /excel workbook/i }).click(),
    ]);
    expect(download.suggestedFilename()).toMatch(/\.xlsx$/i);
  });

  test("exports PDF start list from Export menu", async ({ page }) => {
    test.setTimeout(60_000);
    await organiserLogin(page);
    await page.goto(MANAGE);
    await page.waitForLoadState("networkidle");

    await page.getByRole("button", { name: /^export$/i }).click();
    const [download] = await Promise.all([
      page.waitForEvent("download"),
      page.getByRole("menuitem", { name: /pdf start list/i }).click(),
    ]);
    expect(download.suggestedFilename()).toMatch(/\.pdf$/i);
  });

  test("sets a race result via dialog", async ({ page }) => {
    await organiserLogin(page);
    await page.goto(MANAGE);
    await page.waitForLoadState("networkidle");
    await page.getByRole("button", { name: /after race/i }).click();

    await expect(page.getByText("Wave C").first()).toBeVisible();

    const athleteBlock = page
      .locator("div.flex.items-center.gap-2", { hasText: "Alex Turner" })
      .filter({ hasText: /alex\.turner@|@example\.com/i })
      .first();
    await athleteBlock.getByRole("button", { name: /add result|edit result/i }).click();

    const dialog = page.getByRole("dialog");
    await expect(dialog.getByText(/division/i).first()).toBeVisible();
    await pickResultTime(dialog, 0, 55, 1);
    await dialog.getByLabel(/placement/i).fill("1");
    await expect(dialog.getByText("Shows as 1st")).toBeVisible();
    await dialog.getByRole("button", { name: /save result/i }).click();

    await expect(dialog).toHaveCount(0);
    const updated = page
      .locator("div.flex.items-center.gap-2", { hasText: "Alex Turner" })
      .filter({ hasText: /@/ })
      .first();
    await expect(updated.getByText(/55:01/).locator("visible=true")).toBeVisible();
    await expect(updated.getByText(/^1st$/).locator("visible=true")).toBeVisible();
  });

  test.fixme("imports results pasted from a spreadsheet", async ({ page }) => {
    await organiserLogin(page);
    await page.goto(MANAGE);
    await page.waitForLoadState("networkidle");
    await page.getByRole("button", { name: /after race/i }).click();

    await page.getByRole("button", { name: /import results/i }).click();
    const dialog = page.getByRole("dialog");
    await dialog.getByLabel(/or paste rows/i).fill(
      "email\ttime\tplacement\n" +
      "bree.collins@example.com\t42:10\t3rd / 12"
    );
    await dialog.getByRole("button", { name: /preview pasted data/i }).click();
    await expect(dialog.getByText(/1 matched/i)).toBeVisible();
    await expect(dialog.getByText(/1 changed/i)).toBeVisible();
    await dialog.getByRole("button", { name: /apply 1 change/i }).click();

    await expect(dialog).toHaveCount(0);
    await expect(page.getByText(/updated 1 result/i)).toBeVisible();
    await expect(
      page
        .locator("div.flex.items-center.gap-2", { hasText: "Bree Collins" })
        .filter({ hasText: /@/ })
        .first()
        .getByText(/42:10/),
    ).toBeVisible();
  });

  test("a refund-requested athlete moves to the Refunds tab and leaves the board", async ({ page }) => {
    await organiserLogin(page);

    ensureDatabaseUrl();
    const prisma = new PrismaClient({
      adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL }),
    });
    const where = { eventId: EVENT_ID, athleteName: "Cameron Nguyen" };
    try {
      const flagged = await prisma.registration.updateMany({ where, data: { status: "REFUND_REQUESTED" } });
      expect(flagged.count, "expected Cameron Nguyen's seeded entry").toBeGreaterThan(0);

      await page.goto(MANAGE);
      await page.waitForLoadState("networkidle");

      await page.getByRole("button", { name: /refunds/i }).click();
      const refundRow = page.locator("tr", { hasText: "Cameron Nguyen" });
      await expect(refundRow).toBeVisible();
      await expect(refundRow.getByText(/refund requested/i)).toBeVisible();

      await page.getByRole("button", { name: /before race/i }).click();
      await page.getByPlaceholder(/search any wave/i).fill("Cameron Nguyen");
      await expect(page.getByText("Cameron Nguyen")).toHaveCount(0);
    } finally {
      await prisma.registration.updateMany({ where, data: { status: "CONFIRMED" } });
      await prisma.$disconnect();
    }
  });
});

test.describe("athlete refund requests", () => {
  async function ownRegistrations(page: import("@playwright/test").Page) {
    await organiserLogin(page);
    const res = await page.request.get("/api/user/registrations");
    expect(res.ok()).toBeTruthy();
    const { registrations } = await res.json();
    return registrations as { id: string; status: string; event: { eventDate: string } }[];
  }

  test("refuses a refund on an event that has already happened", async ({ page }) => {
    const regs = await ownRegistrations(page);
    const today = new Date().toISOString().slice(0, 10);
    const past = regs.find((r) => r.status === "CONFIRMED" && r.event.eventDate < today);
    test.skip(!past, "no seeded past-event registration for this user");

    const res = await page.request.post(`/api/user/registrations/${past!.id}/refund-request`);
    expect(res.status()).toBe(409);
    expect((await res.json()).error).toMatch(/already taken place/i);

    const after = await ownRegistrations(page);
    expect(after.find((r) => r.id === past!.id)?.status).toBe("CONFIRMED");
  });

  test("refund request is idempotent", async ({ page }) => {
    const regs = await ownRegistrations(page);
    const today = new Date().toISOString().slice(0, 10);
    const upcoming = regs.find((r) => r.status === "CONFIRMED" && r.event.eventDate >= today);
    test.skip(!upcoming, "no seeded upcoming registration for this user");

    const first = await page.request.post(`/api/user/registrations/${upcoming!.id}/refund-request`);
    expect(first.status()).toBe(200);
    expect((await first.json()).status).toBe("REFUND_REQUESTED");

    const second = await page.request.post(`/api/user/registrations/${upcoming!.id}/refund-request`);
    expect(second.status()).toBe(200);
    expect((await second.json()).alreadyRequested).toBe(true);
  });
});

test.describe("athlete public profile race history", () => {
  test("renders race history for seeded athlete", async ({ page }) => {
    await page.goto("/profile/jade-nguyen");
    await page.waitForLoadState("networkidle");
    await expect(page.getByRole("heading", { name: "jade-nguyen" })).toBeVisible();
    await expect(page.getByText(/race history/i)).toBeVisible();
    await expect(page.getByText(/apex bay run|00:42:10/i).first()).toBeVisible();
  });

  test("shows not-found for unknown username", async ({ page }) => {
    await page.goto("/profile/no-such-athlete-xyz");
    await page.waitForLoadState("networkidle");
    await expect(page.getByText(/profile not found/i)).toBeVisible();
  });

  test("an organiser-entered result renders on the athlete public profile", async ({ page }) => {
    await organiserLogin(page);
    const clear = async () =>
      page.request.patch(`/api/organiser/events/${EVENT_ID}/results`, {
        data: { results: [{ athleteEmail: "jade.nguyen@startline.test", resultTime: null, resultPlacement: null }] },
      });
    const clearRes = await clear().catch(() => null) ?? await clear();
    expect(clearRes.ok()).toBeTruthy();

    await page.goto(MANAGE);
    await page.waitForLoadState("networkidle");
    await page.getByRole("button", { name: /after race/i }).click();
    await expect(page.getByRole("button", { name: /add result|edit result/i }).first()).toBeVisible();

    await page.getByPlaceholder(/^search by name/i).fill("jade.nguyen");
    await page.getByRole("button", { name: /add result|edit result/i }).first().click();

    const dialog = page.getByRole("dialog");
    await pickResultTime(dialog, 0, 57, 30);
    await dialog.getByLabel(/placement/i).fill("22");
    await dialog.getByRole("button", { name: /save result/i }).click();
    await expect(dialog).toHaveCount(0);

    await page.goto("/profile/jade-nguyen");
    await page.waitForLoadState("networkidle");
    await expect(page.getByText("57:30").locator("visible=true")).toBeVisible();
    await expect(page.getByText("22nd").locator("visible=true")).toBeVisible();
  });
});
