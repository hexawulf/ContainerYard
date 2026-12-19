import { defineConfig } from "@playwright/test";

/**
 * B8 visual reference tests (e2e/visual.spec.ts). Standalone on purpose:
 * no global setup, no real server, no storage state — every API answer comes
 * from e2e/visualMocks.ts and auth is mocked, so the run needs nothing from
 * the machine it executes on.
 *
 * Must run inside the pinned Playwright image whose version matches
 * @playwright/test in node_modules (see scripts/test-visual.sh); reference
 * images are only reproducible inside that image.
 */
export default defineConfig({
  testDir: "./e2e",
  testMatch: "visual.spec.ts",
  fullyParallel: false,
  workers: 1,
  retries: 0,
  forbidOnly: !!process.env.CI,
  reporter: process.env.CI ? [["list"]] : "list",
  // The script serves the fixed build itself; no webServer here so the same
  // config works unchanged here and in CI.
  use: {
    baseURL: process.env.BASE_URL || "http://127.0.0.1:4173",
    trace: "off",
    video: "off",
    screenshot: "off",
  },
  snapshotPathTemplate: "{testDir}/visual-references/{arg}{ext}",
  expect: {
    timeout: 15 * 1000,
    toHaveScreenshot: {
      // Anti-flakiness thresholds are deliberately tight: the inputs are
      // fixed (clock, API answers, fonts, animations off), so any visible
      // difference is a real regression.
      maxDiffPixels: 0,
      threshold: 0.2,
    },
  },
  navigationTimeout: 60 * 1000,
});
