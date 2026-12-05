import { test, expect } from "@playwright/test";
import { organiserLogin } from "./helpers";

test.describe("ticket fee preview", () => {
  test("shows the organiser's net after the Stripe fee", async ({ page }) => {
    await organiserLogin(page);
    await page.goto("/organiser/new-listing");

    await page.getByLabel("Ticket price").fill("50");

    const summary = page.getByTestId("fee-breakdown").first();
    await expect(summary).toContainText("A$50.00");
    await summary.getByRole("button", { name: "About fees and payout" }).click();
    const preview = page.getByTestId("fee-breakdown-details");
    await expect(preview).toContainText("stays the price athletes see");
    const row = (label: string) => preview.locator(`[data-fee-row="${label}"]`);
    await expect(row("Athlete pays")).toContainText("A$53.43");
    await expect(row("You receive")).toContainText("A$48.76");
    await expect(row("Startline fee")).toContainText("A$3.43");
    await expect(row("Stripe fee")).toContainText("A$1.24");
  });
});
