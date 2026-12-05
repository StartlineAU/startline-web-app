import { test, expect, type Page, type Request } from "@playwright/test";

/**
 * The place held while the athlete pays (#639). /api/checkout is mocked so the
 * hold length is under the test's control; everything else is the real page.
 *
 * A capped event answers checkout with `holdSeconds`, and the pay step counts
 * it down. When it runs out the card form is replaced by an "expired, start
 * again" panel. Going back, or starting again, gives the old hold back through
 * /api/checkout/release.
 *
 * The pay step needs NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY to render its form, so
 * these skip where Stripe is not configured.
 */

const REG = "/events/seed-event-001/register";
const months = [
  "January", "February", "March", "April", "May", "June",
  "July", "August", "September", "October", "November", "December",
];

/** Date of birth through the themed DatePicker, as checkout.spec.ts does it. */
async function pickDateOfBirth(page: Page, iso: string) {
  const [year, month, day] = iso.split("-").map(Number);
  await page.locator("#p0-dob").click();
  const header = page.getByRole("button", { name: new RegExp(`^(${months.join("|")}) \\d{4}$`) });
  await header.click();
  await page.getByRole("button", { name: String(year), exact: true }).click();
  for (let i = 0; i < 12; i++) {
    const text = await header.textContent();
    const viewMonth = months.findIndex((m) => text?.startsWith(m));
    if (viewMonth === month - 1) break;
    await page.getByRole("button", { name: viewMonth > month - 1 ? "Previous month" : "Next month" }).click();
  }
  await page.getByRole("button", { name: String(day), exact: true }).click();
}

/** Answer /api/checkout with each reply in turn; the last one repeats. */
async function mockCheckout(page: Page, ...replies: Record<string, unknown>[]) {
  let call = 0;
  await page.route("**/api/checkout", (route) => {
    const reply = replies[Math.min(call, replies.length - 1)];
    call += 1;
    return route.fulfill({ json: { amount: 54.45, platformFee: 4.45, participantCount: 1, ...reply } });
  });
}

/** Record what the page asks /api/checkout/release to give back. */
async function recordReleases(page: Page): Promise<string[]> {
  const released: string[] = [];
  await page.route("**/api/checkout/release", (route, request: Request) => {
    released.push((request.postDataJSON() as { clientSecret: string }).clientSecret);
    return route.fulfill({ json: { ok: true } });
  });
  return released;
}

/** Fill the one ticket's details and continue to the pay step. */
async function reachPayStep(page: Page) {
  await page.goto(REG);
  await page.getByRole("button", { name: /add one .* ticket/i }).first().click();
  await page.getByRole("button", { name: /^Continue/ }).click();
  await expect(page.locator("#p0-firstName")).toBeVisible();
  await page.locator("#p0-firstName").fill("Jordan");
  await page.locator("#p0-lastName").fill("Clarke");
  await page.locator("#p0-email").fill(`hold-${Date.now()}@example.com`);
  await pickDateOfBirth(page, "1994-03-20");
  await page.locator("#p0-ecName").fill("Sam Clarke");
  await page.locator("#p0-ecPhone").fill("0498 111 222");
  await page.getByRole("button", { name: /^Continue/ }).click();

  const review = page.getByTestId("registration-review");
  const unconfigured = page.getByText(/stripe is not configured/i);
  await expect(review.or(unconfigured).first()).toBeVisible({ timeout: 15000 });
  test.skip(await unconfigured.isVisible(), "NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY not set: the pay step has no form");
}

test.describe("held place during checkout (#639)", () => {
  test("counts down, then offers to start again once the hold runs out", async ({ page }) => {
    const released = await recordReleases(page);
    await mockCheckout(
      page,
      { clientSecret: "pi_first_secret_abc", paymentIntentId: "pi_first", holdSeconds: 3 },
      { clientSecret: "pi_second_secret_abc", paymentIntentId: "pi_second", holdSeconds: 840 },
    );
    await reachPayStep(page);

    const countdown = page.getByTestId("hold-countdown");
    await expect(countdown).toBeVisible();
    await expect(countdown).toContainText(/0:0[0-3]/);

    // Out of time: the card form is gone and nothing can be paid.
    const expired = page.getByTestId("hold-expired");
    await expect(expired).toBeVisible({ timeout: 10000 });
    await expect(expired).toContainText(/held place has expired/i);
    await expect(expired).toContainText(/haven't been charged/i);
    await expect(page.getByTestId("registration-review")).toHaveCount(0);

    // Starting again gives the old hold back first, then holds afresh.
    await expired.getByRole("button", { name: /start again/i }).click();
    await expect(page.getByTestId("hold-countdown")).toContainText(/1[34]:\d\d/);
    expect(released).toEqual(["pi_first_secret_abc"]);
  });

  test("going back from the pay step gives the held place back", async ({ page }) => {
    const released = await recordReleases(page);
    await mockCheckout(page, { clientSecret: "pi_back_secret_abc", paymentIntentId: "pi_back", holdSeconds: 840 });
    await reachPayStep(page);
    await expect(page.getByTestId("hold-countdown")).toBeVisible();

    await page.getByRole("button", { name: /^Back$/ }).click();
    await expect(page.locator("#p0-firstName")).toBeVisible();
    await expect.poll(() => released).toEqual(["pi_back_secret_abc"]);
  });

  test("shows no countdown when the event holds nothing", async ({ page }) => {
    // An uncapped event: checkout answers without holdSeconds.
    await mockCheckout(page, { clientSecret: "pi_open_secret_abc", paymentIntentId: "pi_open" });
    await reachPayStep(page);
    await expect(page.getByTestId("registration-review")).toBeVisible();
    await expect(page.getByTestId("hold-countdown")).toHaveCount(0);
  });
});
