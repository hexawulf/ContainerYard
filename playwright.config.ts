import { defineConfig, devices } from "@playwright/test";

export default defineConfig({
  testDir: "./e2e",
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  // No retries anywhere: the specs wait for states (expect auto-retry and
  // expect.poll), so a retry would only hide a real timing bug.
  retries: 0,
  // One shared admin + viewer session per run (the login rate limiter allows
  // 10 logins per 15 minutes per client); see e2e/global-setup.ts.
  globalSetup: "./e2e/global-setup.ts",
  globalTeardown: "./e2e/global-teardown.ts",
  workers: process.env.CI ? 1 : undefined,
  reporter: process.env.CI
    ? [["list"], ["html", { open: "never" }], ["json", { outputFile: "test-results/e2e.json" }]]
    : "html",
  use: {
    baseURL: process.env.BASE_URL || "http://127.0.0.1:4173",
    trace: "on-first-retry",
    // Hosts where Playwright cannot download its pinned browser (e.g. Ubuntu 26.04 arm64)
    // can point at an existing Chromium build.
    launchOptions: process.env.PW_CHROMIUM_PATH ? { executablePath: process.env.PW_CHROMIUM_PATH } : {},
  },
  projects: [
    {
      name: "chromium",
      use: { ...devices["Desktop Chrome"] },
    },
  ],
  expect: {
    timeout: 10 * 1000,
  },
  navigationTimeout: 60 * 1000,
});
