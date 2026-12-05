import { defineConfig, devices } from "@playwright/test";

export default defineConfig({
  testDir: "./e2e",
  timeout: process.env.CI ? 45000 : 30000,
  expect: { timeout: 15000 },
  fullyParallel: false,
  forbidOnly: !!process.env.CI,
  retries: 1,
  workers: process.env.CI ? 2 : undefined,
  reporter: "list",
  use: {
    baseURL: "http://localhost:3000",
    trace: "on-first-retry",
  },
  projects: [
    {
      name: "chromium",
      use: { ...devices["Desktop Chrome"] },
    },
  ],
  webServer: process.env.CI
    ? undefined
    : {
        command: "npx cross-env NEXT_PUBLIC_COGNITO_USER_POOL_ID=ap-southeast-2_test NEXT_PUBLIC_COGNITO_CLIENT_ID=testclientid NEXT_PUBLIC_COGNITO_LINK_CLIENT_ID=testlinkclientid NEXT_PUBLIC_MAPBOX_ACCESS_TOKEN=pk_test NEXT_PUBLIC_COGNITO_DOMAIN=sl-e2e.auth.ap-southeast-2.amazoncognito.com NEXT_PUBLIC_SOCIAL_SIGN_IN=google,apple ENTRY_CLAIM_SECRET=e2e-entry-claim-secret EVENT_LIFECYCLE_SECRET=e2e-event-lifecycle-secret CI=true pnpm dev -p 3000",
        url: "http://localhost:3000/admin/login",
        reuseExistingServer: true,
        timeout: 90000,
      },
});
