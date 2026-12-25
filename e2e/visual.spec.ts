import { test, expect, type Page } from "@playwright/test";
import {
  HOST_ID,
  NO_ANIMATION_CSS,
  installVisualEnvironment,
  installVisualMocks,
} from "./visualMocks";

/**
 * B8 visual reference tests. Every screen is rendered against the fixed API
 * answers in visualMocks.ts under a fixed clock (FIXED_NOW), with animations
 * off and self-hosted fonts, so the reference images contain no data of the
 * machine the tests run on and are reproducible here and in CI.
 *
 * Run via `npm run test:visual` (scripts/test-visual.sh): the script builds
 * the client with a fixed build date and version and runs this spec inside the
 * pinned Playwright image whose version matches @playwright/test exactly.
 * Reference images live in e2e/visual-references/ and are committed.
 *
 * Times are rendered in the browser's timezone; the runner pins TZ=UTC.
 */

const THEMES = ["light", "dark"] as const;
const WIDTHS = [1440, 390] as const;

async function settle(page: Page) {
  // Wait for the rows/content, not just the API: waitForDemo waited for the
  // API and measured too early (run B lesson).
  await page.evaluate(() => document.fonts.ready);
  await page.addStyleTag({ content: NO_ANIMATION_CSS });
  // Two frames so the no-animation style is applied before the capture.
  await page.evaluate(
    () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))),
  );
}

async function shot(page: Page, name: string) {
  await settle(page);
  await expect(page).toHaveScreenshot(`${name}.png`, {
    animations: "disabled",
    caret: "hide",
    scale: "css",
  });
}

for (const theme of THEMES) {
  for (const width of WIDTHS) {
    const height = width < 500 ? 844 : 900;
    const tag = `${theme}-${width}`;

    test.describe(`visual ${tag}`, () => {
      test.beforeEach(async ({ page }) => {
        await page.setViewportSize({ width, height });
        await installVisualEnvironment(page, theme);
      });

      test(`landing ${tag}`, async ({ page }) => {
        await installVisualMocks(page, { signedOut: true });
        await page.goto("/");
        await expect(
          page.getByRole("heading", { name: /self-hosted container management/i }).first(),
        ).toBeVisible();
        await shot(page, `landing-${tag}`);
      });

      test(`login ${tag}`, async ({ page }) => {
        await installVisualMocks(page, { signedOut: true });
        await page.goto("/login");
        await expect(page.getByText("Sign in to ContainerYard").first()).toBeVisible();
        await shot(page, `login-${tag}`);
      });

      test(`dashboard ${tag}`, async ({ page }) => {
        // Two fixed samples, so that the picture has the graphs in it.
        await installVisualMocks(page, { samples: 2 });
        await page.goto("/dashboard");
        await expect(
          page.getByTestId("container-list-scroll").locator("tbody tr").first(),
        ).toBeVisible({ timeout: 15000 });
        await expect(page.getByTestId("timeline-net")).toBeVisible({ timeout: 15000 });
        await shot(page, `dashboard-${tag}`);
      });

      test(`log drawer ${tag}`, async ({ page }) => {
        await installVisualMocks(page);
        await page.goto("/dashboard");
        const rows = page.getByTestId("container-list-scroll").locator("tbody tr");
        await expect(rows.first()).toBeVisible({ timeout: 15000 });
        // Live tail is off by default, so the drawer shows the fixed log
        // snapshot and needs no stream.
        await page.getByRole("button", { name: /view logs for/i }).first().click();
        await expect(page.getByText("server listening on :8080").first()).toBeVisible({
          timeout: 15000,
        });
        await shot(page, `log-drawer-${tag}`);
      });

      test(`host logs ${tag}`, async ({ page }) => {
        await installVisualMocks(page);
        await page.goto(`/hosts/${encodeURIComponent(HOST_ID)}/logs`);
        await expect(page.getByRole("heading", { name: "Host Logs" })).toBeVisible();
        await expect(page.getByText("Nginx Access Log").first()).toBeVisible({ timeout: 15000 });
        await shot(page, `host-logs-${tag}`);
      });

      test(`alerts ${tag}`, async ({ page }) => {
        await installVisualMocks(page);
        await page.goto("/alerts");
        await expect(page.getByTestId("alerts-page")).toBeVisible();
        await expect(page.getByText("API gateway down").first()).toBeVisible({ timeout: 15000 });
        await shot(page, `alerts-${tag}`);
      });

      test(`system ${tag}`, async ({ page }) => {
        await installVisualMocks(page);
        await page.goto("/system");
        await expect(page.getByTestId("system-page")).toBeVisible();
        // Fixed audit entries prove the fixed answers reached the page.
        await expect(page.getByText("Restart container").first()).toBeVisible({ timeout: 15000 });
        await shot(page, `system-${tag}`);
      });

      test(`demo dashboard ${tag}`, async ({ page }) => {
        // The demo answers from its own world; freeze the clock so the
        // made-up numbers do not drift between runs.
        await page.clock.setFixedTime(new Date("2026-01-15T12:00:00.000Z"));
        await page.goto("/demo");
        await expect(page.getByText("shop-api-1", { exact: true }).first()).toBeVisible({
          timeout: 15000,
        });
        await shot(page, `demo-dashboard-${tag}`);
      });

      test(`404 ${tag}`, async ({ page }) => {
        await installVisualMocks(page, { signedOut: true });
        await page.goto("/no-such-page");
        await expect(page.getByText(/404/).first()).toBeVisible();
        await shot(page, `404-${tag}`);
      });
    });
  }
}

