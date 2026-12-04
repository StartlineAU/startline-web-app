import { test, expect, type Page } from "@playwright/test";
import { argosScreenshot } from "@argos-ci/playwright";

test.describe("events page", () => {
  test("renders events page with content", async ({ page }) => {
    await page.goto("/events");
    await page.waitForLoadState("networkidle");
    await expect(page.locator("main")).not.toBeEmpty();
  });

  test("events listing visual snapshot", async ({ page }) => {
    await page.goto("/events");
    await page.waitForLoadState("networkidle");
    await argosScreenshot(page, "events-listing");
  });

  test("search input is present", async ({ page }) => {
    await page.goto("/events");
    await page.waitForLoadState("networkidle");
    const searchInput = page.getByPlaceholder(/search|location|city/i);
    await expect(searchInput.first()).toBeVisible();
  });

  test("search toolbar is present", async ({ page }) => {
    await page.goto("/events");
    await page.waitForLoadState("networkidle");
    await expect(page.getByText("Event", { exact: true })).toBeVisible();
    await expect(page.getByText("Where", { exact: true })).toBeVisible();
  });

  // The toggle renders twice, once per breakpoint, and only one is ever
  // visible. Select on visibility rather than DOM order so the tests don't
  // depend on which breakpoint's filter bar happens to render first.
  const viewToggle = (page: Page, mode: "map" | "list") =>
    page.getByTestId(`view-mode-${mode}`).filter({ visible: true });

  test("selected map card offers a More info link through to the event", async ({ page }) => {
    await page.goto("/events?view=map");
    await page.waitForLoadState("networkidle");

    const moreInfo = page.getByTestId("event-more-info").filter({ visible: true });
    // In map mode a card selects rather than navigates, so the link only
    // appears once a card is chosen.
    await expect(moreInfo).toHaveCount(0);

    const card = page.locator("div.cursor-pointer").filter({ visible: true }).first();
    await card.click();
    await expect(moreInfo).toHaveCount(1);

    await moreInfo.first().click();
    await expect(page).toHaveURL(/\/events\/[^?]+$/);
  });

  // Back used to land on the list whichever tab the visitor had left (#340).
  test("back from an event opened on the map returns to the map", async ({ page }) => {
    await page.goto("/events");
    await expect(page.getByTestId("event-card").filter({ visible: true }).first()).toBeVisible({ timeout: 20000 });

    await viewToggle(page, "map").click();
    await expect(page).toHaveURL(/[?&]view=map/);

    await page.locator("div.cursor-pointer").filter({ visible: true }).first().click();
    await page.getByTestId("event-more-info").filter({ visible: true }).first().click();
    await expect(page).toHaveURL(/\/events\/[^?]+$/);

    await page.getByRole("link", { name: "Back to Events" }).click();
    await expect(page).toHaveURL(/\/events\?.*view=map/);
    await expect(viewToggle(page, "list")).toBeVisible();

    // Switching back drops the marker, so the list stays the default tab.
    await viewToggle(page, "list").click();
    await expect(page).not.toHaveURL(/view=map/);
  });

  test("offers other events beneath a set of results", async ({ page }) => {
    await page.goto("/events?view=list&type=running");
    await page.waitForLoadState("networkidle");

    // The filtered results come first, then a row of alternatives. The block
    // renders once per breakpoint with only one visible, so select on that.
    await expect(page.getByText("Other events you may like").filter({ visible: true }))
      .toBeVisible({ timeout: 10000 });
    const cards = page.locator('a[href^="/events/"]');
    expect(await cards.count()).toBeGreaterThan(5);
  });

  // Every list of cards on this page is one column at one width (#338). It
  // used to depend on where the list was: two squashed columns under "Other
  // events", narrower cards when a search came up empty, two columns in the
  // map tab and on a tablet.
  const cardWidths = (page: Page) =>
    page.getByTestId("event-card").filter({ visible: true }).evaluateAll((els) =>
      els.map((el) => {
        const r = el.getBoundingClientRect();
        return { left: Math.round(r.left), width: Math.round(r.width) };
      }));

  const expectOneColumn = async (page: Page) => {
    const cards = await cardWidths(page);
    expect(cards.length).toBeGreaterThan(1);
    expect(new Set(cards.map((c) => c.left)).size).toBe(1);
    expect(new Set(cards.map((c) => c.width)).size).toBe(1);
    return cards[0].width;
  };

  test("other events sit in a single column beside the detail pane", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/events?view=list&type=running");
    await page.waitForLoadState("networkidle");
    await expect(page.getByTestId("other-events").filter({ visible: true })).toBeVisible({ timeout: 10000 });
    await expectOneColumn(page);
  });

  test("an empty search suggests cards at the same size as real results", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/events?view=list");
    await page.waitForLoadState("networkidle");
    await expect(page.getByTestId("event-card").filter({ visible: true }).first()).toBeVisible({ timeout: 10000 });
    const resultWidth = await expectOneColumn(page);

    await page.goto("/events?view=list&what=zzzznomatch");
    await page.waitForLoadState("networkidle");
    await expect(page.getByTestId("suggested-events").filter({ visible: true })).toBeVisible({ timeout: 10000 });
    expect(await expectOneColumn(page)).toBe(resultWidth);
  });

  test("the map tab lists cards in a single column", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/events?view=map");
    await page.waitForLoadState("networkidle");
    await expect(page.getByTestId("event-card").filter({ visible: true }).first()).toBeVisible({ timeout: 10000 });
    await expectOneColumn(page);
  });

  test("a tablet lists cards in a single column", async ({ page }) => {
    await page.setViewportSize({ width: 900, height: 1100 });
    await page.goto("/events?view=list");
    await page.waitForLoadState("networkidle");
    await expect(page.getByTestId("event-card").filter({ visible: true }).first()).toBeVisible({ timeout: 10000 });
    await expectOneColumn(page);
  });

  // With a filter on, the phone toolbar's Clear All overflowed its scrolling
  // track and sat under the Map button. It now ends the active chips row.
  test("a phone can clear filters without the Map button in the way", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/events?view=list");
    await page.getByTestId("mobile-filters-open").click();
    const sheet = page.getByRole("dialog", { name: "Filters" });
    await sheet.locator("label").first().click();
    await sheet.getByRole("button", { name: /^Show/ }).click();

    const clear = page.getByTestId("mobile-clear-filters");
    await expect(clear).toBeVisible();
    const clearBox = (await clear.boundingBox())!;
    const mapBox = (await viewToggle(page, "map").boundingBox())!;
    const overlaps = clearBox.x < mapBox.x + mapBox.width && mapBox.x < clearBox.x + clearBox.width
      && clearBox.y < mapBox.y + mapBox.height && mapBox.y < clearBox.y + clearBox.height;
    expect(overlaps).toBe(false);

    await clear.click();
    await expect(clear).toHaveCount(0);
    await expect(page.getByTestId("mobile-filters-open")).not.toContainText(/\d/);
  });

  // On a phone the full footer covered most of the screen under the listing
  // (#338). App screens get the one-row portal footer; marketing pages keep
  // the full one.
  test("uses the compact footer on the events page and the full one on the home page", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    const tagline = page.locator("footer").getByText(/Fitness\s*Event Calendar/i);

    await page.goto("/events");
    await page.waitForLoadState("networkidle");
    await expect(page.locator("footer")).toBeAttached();
    await expect(tagline).toHaveCount(0);
    const height = await page.locator("footer").evaluate((el) => el.getBoundingClientRect().height);
    expect(height).toBeLessThan(260);

    // The compact footer keeps the way into the organiser portal.
    const organiserLogin = page.locator("footer").getByRole("link", { name: "Organiser Login" });
    await expect(organiserLogin).toBeVisible();
    await expect(organiserLogin).toHaveAttribute("href", "/organiser");

    await page.goto("/");
    await page.waitForLoadState("networkidle");
    await expect(tagline).toHaveCount(1);
  });

  test("load more appends the next page from the same source as the list", async ({ page }) => {
    const seedRes = await page.request.get("/api/events?limit=1");
    expect(seedRes.ok()).toBeTruthy();
    const { events: [base] } = await seedRes.json();
    test.skip(!base, "no seeded events available");

    const synthetic = Array.from({ length: 21 }, (_, i) => ({
      ...base,
      id: `pagination-${i}`,
      slug: null,
      title: `Pagination Event ${i + 1}`,
    }));

    await page.route("**/api/events?*", async (route) => {
      const url = new URL(route.request().url());
      if (url.pathname !== "/api/events") return route.continue();

      const pageNumber = Number(url.searchParams.get("page") ?? "1");
      const limit = Number(url.searchParams.get("limit") ?? "20");
      const start = (pageNumber - 1) * limit;
      const events = synthetic.slice(start, start + limit);

      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          events,
          total: synthetic.length,
          page: pageNumber,
          pageSize: limit,
          hasMore: start + events.length < synthetic.length,
          suggestions: [],
          otherEvents: [],
        }),
      });
    });

    await page.goto("/events?view=list");
    const cards = page.getByTestId("event-card").filter({ visible: true });
    await expect(cards).toHaveCount(20, { timeout: 15000 });

    await page.getByTestId("load-more-events").filter({ visible: true }).click();
    await expect(cards).toHaveCount(21);
    await expect(page.getByTestId("load-more-events")).toHaveCount(0);
  });

  test("omits the other-events row when every event is already listed", async ({ page }) => {
    await page.goto("/events?view=list");
    await page.waitForLoadState("networkidle");
    await expect(page.locator('a[href^="/events/"]').first()).toBeVisible({ timeout: 10000 });

    // Nothing is left over to suggest, so the row is not rendered at all.
    await expect(page.getByText("Other events you may like").filter({ visible: true }))
      .toHaveCount(0);
  });

  test("list/map view toggle is present", async ({ page }) => {
    await page.goto("/events");
    await page.waitForLoadState("networkidle");
    await expect(viewToggle(page, "list")).toBeVisible();
    await expect(viewToggle(page, "map")).toBeVisible();
  });

  test("switching to map mode shows map container", async ({ page }) => {
    await page.goto("/events");
    await page.waitForLoadState("networkidle");
    await viewToggle(page, "map").click();
    await expect(page.getByTestId("events-map")).toBeVisible();
  });

  test("map renders when geolocation is granted", async ({ page, context }) => {
    await context.grantPermissions(["geolocation"], { origin: "http://localhost:3000" });
    await context.setGeolocation({ latitude: -33.8688, longitude: 151.2093, accuracy: 5 });
    await page.goto("/events");
    await page.waitForLoadState("networkidle");
    await viewToggle(page, "map").click();
    await expect(page.getByTestId("events-map")).toBeVisible();
  });

  // A card opened from an earlier marker used to be painted underneath the
  // markers that came later in DOM order, so other event dots showed through
  // it on a phone (#481). The test supplies a spare Mapbox style because E2E
  // runs with a placeholder token; no tiles or network data are needed.
  test("the selected event pin renders above every other pin", async ({ page }) => {
    // This is the only spec that lets Mapbox finish loading, and pins render
    // only after its load event. In CI that means software WebGL on a runner
    // shared with a second worker and the dev server: passing runs already
    // took up to 18s, so a 20s wait failed on a slow one.
    test.slow();
    await page.setViewportSize({ width: 414, height: 768 });
    await page.route("https://api.mapbox.com/**", async (route) => {
      const { pathname } = new URL(route.request().url());
      if (pathname.startsWith("/styles/v1/")) {
        await route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({
            version: 8,
            sources: {},
            layers: [
              { id: "background", type: "background", paint: { "background-color": "#141414" } },
            ],
          }),
        });
        return;
      }
      await route.fulfill({ status: 204, body: "" });
    });
    await page.route("https://events.mapbox.com/**", (route) =>
      route.fulfill({ status: 204, body: "" }),
    );

    // Don't wait for the window load event: the dev-mode Mapbox bundle can hold
    // it past the test timeout on its own. The pin wait below is the real gate.
    await page.goto("/events?view=map", { waitUntil: "domcontentloaded" });
    const pins = page.getByRole("button", { name: /^View / }).filter({ visible: true });
    await expect(pins.first()).toBeVisible({ timeout: 90000 });
    await expect.poll(() => page.locator(".mapboxgl-marker").count()).toBeGreaterThan(1);
    // Several seed events share a city-centre coordinate. Pick the last pin so
    // the click starts on the topmost marker rather than one already covered.
    const pin = pins.last();

    const markerStack = () =>
      page.locator(".mapboxgl-marker").evaluateAll((markers) =>
        markers.map((marker) => ({
          selected: marker.querySelector("button")?.getAttribute("aria-pressed") === "true",
          zIndex: Number.parseInt(getComputedStyle(marker).zIndex || "0", 10),
        })),
      );
    const selectedIsOnTop = async () => {
      const stack = await markerStack();
      const selected = stack.find((marker) => marker.selected);
      return selected
        ? selected.zIndex > Math.max(...stack.filter((m) => !m.selected).map((m) => m.zIndex))
        : false;
    };

    await pin.click();
    await expect(pin).toHaveAttribute("aria-pressed", "true");
    await expect.poll(selectedIsOnTop).toBe(true);

    // Closing the card drops the marker back to the shared level.
    await pin.click();
    await expect(pin).toHaveAttribute("aria-pressed", "false");
    await expect
      .poll(async () => {
        const stack = await markerStack();
        // A pin under the resting cursor may still be hovered (z-index 1).
        // What matters is that no marker keeps the selected level (2).
        return stack.every((marker) => !marker.selected && marker.zIndex < 2);
      })
      .toBe(true);

    // The card itself stays open and usable, not covered by a neighbouring
    // marker's transparent 44px tap area.
    await pin.click();
    await expect(pin).toHaveAttribute("aria-pressed", "true");
    const selectedMarker = pin.locator(
      "xpath=ancestor::div[contains(@class, 'mapboxgl-marker')]",
    );
    const moreInfo = selectedMarker.getByRole("link", { name: "More Info" });
    await expect(moreInfo).toBeVisible();
    await moreInfo.click();
    await expect(page).toHaveURL(/\/events\/[^?]+$/);
  });
});

test.describe("event detail page", () => {
  test("event detail visual snapshot", async ({ page }) => {
    await page.goto("/events/seed-event-001");
    await page.waitForLoadState("networkidle");
    await argosScreenshot(page, "event-detail");
  });

  test("renders all event information PDFs as labelled downloads", async ({ page }) => {
    await page.goto("/events/seed-event-044");
    await page.waitForLoadState("networkidle");
    await expect(page.getByRole("heading", { name: /^Event information$/i })).toBeVisible();
    await expect(page.getByRole("link", { name: /course map/i })).toBeVisible();
    await expect(page.getByRole("link", { name: /athlete guide/i })).toBeVisible();
  });

  test("shows organiser reviews section when reviews exist", async ({ page }) => {
    await page.goto("/events/seed-event-001");
    await page.waitForLoadState("networkidle");
    await expect(page.getByRole("heading", { name: /^Reviews$/i })).toBeVisible();
    await expect(page.getByText(/Apex Endurance Events/i).first()).toBeVisible();
    await expect(page.getByRole("link", { name: /view all on organiser profile/i })).toBeVisible();
  });

  test("share control copies a clean slug URL", async ({ page, context }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await context.grantPermissions(["clipboard-read", "clipboard-write"]);
    await page.goto("/events/seed-event-001");
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible({ timeout: 20000 });
    await expect(page.getByRole("button", { name: /share event/i })).toBeVisible();
    await page.getByRole("button", { name: /share event/i }).click();
    await page.getByRole("button", { name: /copy link/i }).click();
    await expect(page.getByRole("button", { name: /link copied/i })).toBeVisible();
    const text = await page.evaluate(() => navigator.clipboard.readText());
    expect(text).toMatch(/\/events\/the-apex-throwdown-2026$/);
    expect(text).not.toContain("?");
  });

  test("event slug URL resolves to the event", async ({ page }) => {
    await page.goto("/events/sydney-harbour-10k");
    await expect(page.getByRole("heading", { level: 1, name: "Sydney Harbour 10K" })).toBeVisible({ timeout: 20000 });
  });

  test("legacy id URL still resolves to the same event", async ({ page }) => {
    await page.goto("/events/seed-event-005");
    await expect(page.getByRole("heading", { level: 1, name: "Sydney Harbour 10K" })).toBeVisible({ timeout: 20000 });
  });

  test("event card shows organiser name and rating", async ({ page }) => {
    await page.goto("/events?view=list");
    await page.waitForLoadState("networkidle");
    const organiserLink = page.getByRole("button", { name: /Apex Endurance Events/i }).first();
    await expect(organiserLink).toBeVisible();
    // Star rating chip is only rendered when the organiser has published reviews
    await expect(page.getByLabel(/Rated .+ out of 5 from \d+ reviews/i).first()).toBeVisible();
  });

  test("back to events button is visible and navigates to the listing", async ({ page }) => {
    await page.goto("/events/seed-event-001");
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible({ timeout: 20000 });
    const back = page.getByRole("link", { name: /back to events/i });
    await expect(back).toBeVisible();
    await back.click();
    await expect(page).toHaveURL(/\/events$/);
  });
});

test.describe("events price filter", () => {
  test("clicking the track moves the nearer endpoint", async ({ page }) => {
    await page.goto("/events?view=list");
    await page.waitForLoadState("networkidle");
    await page.getByRole("button", { name: /^Price$/ }).click();
    const panel = page.locator("[data-filter-panel]");
    const track = panel.locator(".relative.h-4");
    const box = await track.boundingBox();
    expect(box).not.toBeNull();
    // Click at 60% of the track — the max thumb snaps there.
    await page.mouse.click(box!.x + box!.width * 0.6, box!.y + box!.height / 2);
    await expect(panel.getByText(/^\$0 – \$\d+/)).toHaveText(/\$0 – \$1\d{2}/);
  });

  test("re-clicking the active Price pill clears the filter", async ({ page }) => {
    await page.goto("/events?view=list");
    await page.waitForLoadState("networkidle");
    const pricePill = page.getByRole("button", { name: /^Price$/ });
    await pricePill.click();
    // Set a range by moving the max thumb (drag from its default position)
    const maxThumb = page.locator('input[type="range"]').nth(1);
    await maxThumb.focus();
    await maxThumb.press("ArrowLeft");
    const priceChip = page.getByRole("button", { name: /^\$\d+ – \$\d+/ });
    await expect(priceChip).toBeVisible();
    // Dismiss the dropdown; the filter stays active.
    await page.keyboard.press("Escape");
    await expect(priceChip).toBeVisible();
    // Re-clicking the active pill removes the filter.
    await pricePill.click();
    await expect(priceChip).not.toBeVisible();
    await expect(page.getByRole("button", { name: /clear all/i })).not.toBeVisible();
  });
});

test.describe("static pages", () => {
  test("contact page renders", async ({ page }) => {
    await page.goto("/contact");
    await page.waitForLoadState("networkidle");
    await expect(page.locator("body")).not.toBeEmpty();
  });

  test("contact page visual snapshot", async ({ page }) => {
    await page.goto("/contact");
    await page.waitForLoadState("networkidle");
    await argosScreenshot(page, "contact-page");
  });
});
