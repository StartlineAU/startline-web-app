import { test, expect, type Page } from "@playwright/test";
import { organiserLogin } from "./helpers";


const S3_ORIGIN = "https://startline-staging-uploads.s3.ap-southeast-2.amazonaws.com";
const KEY = "uploads/org_1/cover/signed-object.jpg";
const CDN_URL = `https://cdn.example.test/${KEY}`;

const SIX_MB_JPEG = Buffer.concat([
  Buffer.from([0xff, 0xd8, 0xff, 0xe0]),
  Buffer.alloc(6 * 1024 * 1024, 0x7f),
]);

async function openProfileSettings(page: Page) {
  const settings = page.getByRole("dialog", { name: "Settings" });
  await expect(async () => {
    if (!(await settings.isVisible())) {
      await page.getByRole("button", { name: "Edit Profile" }).click({ timeout: 2000 });
    }
    await expect(settings).toBeVisible({ timeout: 2000 });
  }).toPass({ timeout: 30000 });
  await expect(settings.getByText("Cover photo")).toBeVisible({ timeout: 30000 });
}

test.describe("image upload", () => {
  test.slow();

  test("posts the file straight to S3 and has the server verify it", async ({ page }) => {
    let presignBody: Record<string, unknown> | null = null;
    let completeBody: Record<string, unknown> | null = null;
    let s3Posted = false;

    await page.route("**/api/upload/presign", async route => {
      presignBody = JSON.parse(route.request().postData() ?? "{}");
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          mode: "s3",
          url: `${S3_ORIGIN}/`,
          fields: { key: KEY, "Content-Type": "image/jpeg" },
          key: KEY,
          fileUrl: CDN_URL,
        }),
      });
    });

    await page.route(`${S3_ORIGIN}/**`, async route => {
      s3Posted = true;
      await route.fulfill({ status: 204, body: "" });
    });

    await page.route("**/api/upload/complete", async route => {
      completeBody = JSON.parse(route.request().postData() ?? "{}");
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ fileUrl: CDN_URL }),
      });
    });

    await page.route("**/api/organiser/profile", async route => {
      if (route.request().method() !== "PATCH") return route.fallback();
      await route.fulfill({ status: 200, contentType: "application/json", body: "{}" });
    });

    let proxied = false;
    await page.route("**/api/upload", async route => {
      proxied = true;
      await route.fulfill({ status: 500, contentType: "application/json", body: "{}" });
    });

    await organiserLogin(page);
    await page.goto("/organiser/profile");
    await openProfileSettings(page);

    await page.locator('input[type="file"]').first().setInputFiles({
      name: "pexels-runffwpu-5840726.jpg",
      mimeType: "image/jpeg",
      buffer: SIX_MB_JPEG,
    });

    await expect.poll(() => completeBody, { timeout: 20000 }).not.toBeNull();

    expect(proxied).toBe(false);
    expect(s3Posted).toBe(true);
    expect(presignBody).toMatchObject({ type: "cover", contentType: "image/jpeg" });
    expect(presignBody!.size).toBe(SIX_MB_JPEG.byteLength);
    expect(completeBody).toMatchObject({ key: KEY, type: "cover", contentType: "image/jpeg" });
  });

  test("surfaces the server's reason when a file is refused", async ({ page }) => {
    await page.route("**/api/upload/presign", route =>
      route.fulfill({
        status: 400,
        contentType: "application/json",
        body: JSON.stringify({ error: "Image must be 25 MB or smaller." }),
      })
    );

    await organiserLogin(page);
    await page.goto("/organiser/profile");
    await openProfileSettings(page);

    await page.locator('input[type="file"]').first().setInputFiles({
      name: "too-big.jpg",
      mimeType: "image/jpeg",
      buffer: SIX_MB_JPEG,
    });

    await expect(page.getByText("Image must be 25 MB or smaller.")).toBeVisible({ timeout: 20000 });
  });
});
