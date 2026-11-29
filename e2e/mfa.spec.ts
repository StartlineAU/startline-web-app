import { test, expect } from "@playwright/test";
import { goToHomepage } from "./helpers";

test.describe("MFA sign-in flow", () => {
  test("admin login page renders form elements", async ({ page }) => {
    await page.goto("/admin/login");
    await page.waitForLoadState("networkidle");
    await expect(page.getByPlaceholder(/admin@startlineau/i)).toBeVisible();
    await expect(page.locator('input[type="password"]').first()).toBeVisible();
    await expect(page.getByRole("button", { name: /sign in/i })).toBeVisible();
  });

  test("admin MFA setup explains the QR code and offers the setup key", async ({ page }) => {
    // No Cognito pool in CI. Answer the two calls the setup step makes so the
    // screen can be tested without a real password or authenticator app.
    await page.route(/https:\/\/cognito-idp\.[^/]+\//, async (route) => {
      const headers = {
        "access-control-allow-origin": "*",
        "access-control-allow-headers": "*",
        "access-control-allow-methods": "POST, OPTIONS",
        "access-control-expose-headers": "x-amzn-requestid, x-amzn-errortype",
      };
      if (route.request().method() === "OPTIONS") {
        await route.fulfill({ status: 204, headers });
        return;
      }

      const target = route.request().headers()["x-amz-target"] ?? "";
      const body = target.endsWith(".InitiateAuth")
        ? {
            ChallengeName: "MFA_SETUP",
            Session: "sign-in-session",
            ChallengeParameters: {
              USERNAME: "marcus.stirling@startline.test",
              MFAS_CAN_SETUP: '["SOFTWARE_TOKEN_MFA"]',
            },
          }
        : target.endsWith(".AssociateSoftwareToken")
          ? { Session: "associate-session", SecretCode: "JBSWY3DPEHPK3PXP" }
          : { message: "unexpected Cognito call" };

      await route.fulfill({
        status: target.endsWith(".AssociateSoftwareToken") || target.endsWith(".InitiateAuth") ? 200 : 400,
        headers: { ...headers, "content-type": "application/x-amz-json-1.1" },
        body: JSON.stringify(body),
      });
    });

    await page.goto("/admin/login");
    await page.getByPlaceholder(/admin@startlineau/i).fill("marcus.stirling@startline.test");
    await page.locator('input[type="password"]').first().fill("Password1!");
    await page.getByRole("button", { name: /sign in/i }).click();

    await expect(page.getByText(/open your authenticator app and add a new account/i)).toBeVisible();
    await expect(page.getByText(/scan the qr code below/i)).toBeVisible();
    await expect(page.getByAltText("Authenticator app QR code")).toBeVisible();

    await page.getByRole("button", { name: /show setup key/i }).click();
    await expect(page.getByText("Enter this key manually")).toBeVisible();
    await expect(page.getByText("JBSW Y3DP EHPK 3PXP")).toBeVisible();
    await expect(page.getByRole("button", { name: "Copy setup key" })).toBeVisible();

    await page.getByRole("button", { name: /show qr code/i }).click();
    await expect(page.getByAltText("Authenticator app QR code")).toBeVisible();
  });

  test("security settings redirect for unauthenticated users", async ({ page }) => {
    await page.goto("/settings/security");
    await page.waitForLoadState("networkidle");
    await expect(page).not.toHaveURL(/\/settings\/security/);
  });
});
