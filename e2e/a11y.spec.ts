import path from "node:path";
import { fileURLToPath } from "node:url";
import { test, expect, type Page } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";

/**
 * B8: axe (WCAG 2.2 AA tags) on every route and on every dialog, menu and
 * drawer in its open state, as ADMIN, as VIEWER and signed out, both themes,
 * 390 and 1440 px. Zero violations; the app is fixed, not the rule list.
 * Sessions come from the shared global setup (no extra logins).
 */

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ADMIN = path.join(__dirname, ".auth", "admin.json");
const VIEWER = path.join(__dirname, ".auth", "viewer.json");

const AA_TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"];
const THEMES = ["light", "dark"] as const;
const WIDTHS = [1440, 390] as const;

const NO_ANIMATION_CSS =
  "*, *::before, *::after { animation-duration: 0s !important; animation-delay: 0s !important; transition-duration: 0s !important; transition-delay: 0s !important; }";

async function scan(page: Page, label: string) {
  // Dialogs fade/zoom in over ~200ms; scanning mid-animation blends the
  // colors with the backdrop and produces false contrast failures. Kill the
  // animations first (this jumps any running animation to its end state).
  await page.addStyleTag({ content: NO_ANIMATION_CSS });
  await page.evaluate(() => document.fonts.ready);
  const results = await new AxeBuilder({ page }).withTags(AA_TAGS).analyze();
  const violations = results.violations.map((v) => ({
    id: v.id,
    impact: v.impact,
    help: v.help,
    nodes: v.nodes.slice(0, 6).map((n) => ({
      target: n.target,
      summary: (n.failureSummary ?? "").split("\n").slice(1, 4).join(" | "),
    })),
  }));
  expect(violations, `${label} — axe violations:\n${JSON.stringify(violations, null, 2)}`).toEqual([]);
}

async function open(page: Page, theme: string, width: number, route: string, ready: () => Promise<void>) {
  await page.addInitScript((t) => localStorage.setItem("containeryard-theme", t), theme);
  await page.setViewportSize({ width, height: width < 500 ? 844 : 900 });
  await page.goto(route);
  await ready();
}

/** The id of the first DOCKER host, read through the page session. */
async function dockerHostId(page: Page): Promise<string> {
  return page.evaluate(async () => {
    const hosts = (await (await fetch("/api/hosts")).json()) as Array<{ id: string; provider: string }>;
    const host = hosts.find((h) => h.provider === "DOCKER") ?? hosts[0];
    return host.id;
  });
}

test.describe("a11y: signed out", () => {
  for (const theme of THEMES) {
    for (const width of WIDTHS) {
      test(`public routes, ${theme}, ${width}px`, async ({ page }) => {
        const routes: Array<[string, string, () => Promise<void>]> = [
          [
            "landing",
            "/",
            () =>
              expect(page.getByRole("heading", { name: /self-hosted container management/i }).first()).toBeVisible(),
          ],
          ["login", "/login", () => expect(page.getByText("Sign in to ContainerYard").first()).toBeVisible()],
          [
            "styleguide",
            "/styleguide",
            () => expect(page.getByRole("heading", { name: "Style Guide" }).first()).toBeVisible(),
          ],
          ["404", "/no-such-page", () => expect(page.getByText(/404/).first()).toBeVisible()],
        ];
        for (const [name, route, ready] of routes) {
          await open(page, theme, width, route, ready);
          await scan(page, `signed-out ${name} ${theme} ${width}`);
        }
      });
    }
  }
});

test.describe("a11y: VIEWER", () => {
  test.use({ storageState: VIEWER });
  for (const theme of THEMES) {
    for (const width of WIDTHS) {
      test(`viewer routes, ${theme}, ${width}px`, async ({ page }) => {
        await open(page, theme, width, "/dashboard", () =>
          expect(page.getByRole("heading", { name: "Dashboard" })).toBeVisible(),
        );
        await scan(page, `viewer dashboard ${theme} ${width}`);

        await page.goto("/alerts");
        await expect(page.getByTestId("alerts-page")).toBeVisible();
        await scan(page, `viewer alerts ${theme} ${width}`);

        await page.goto("/system");
        await expect(page.getByTestId("system-page")).toBeVisible();
        await scan(page, `viewer system ${theme} ${width}`);

        const hostId = await dockerHostId(page);
        await page.goto(`/hosts/${encodeURIComponent(hostId)}/logs`);
        await expect(page.getByRole("heading", { name: "Host Logs" })).toBeVisible();
        await page.waitForTimeout(1500); // the 403 answer arrives async
        await scan(page, `viewer hostlogs ${theme} ${width}`);
      });
    }
  }
});

test.describe("a11y: ADMIN routes", () => {
  test.use({ storageState: ADMIN });
  for (const theme of THEMES) {
    for (const width of WIDTHS) {
      test(`admin routes, ${theme}, ${width}px`, async ({ page }) => {
        await open(page, theme, width, "/dashboard", () =>
          expect(page.getByRole("heading", { name: "Dashboard" })).toBeVisible(),
        );
        await expect(page.getByTestId("container-list-scroll").locator("tbody tr").first()).toBeVisible({
          timeout: 15000,
        });
        await scan(page, `admin dashboard ${theme} ${width}`);

        const hostId = await dockerHostId(page);
        await page.goto(`/hosts/${encodeURIComponent(hostId)}/logs`);
        await expect(page.getByRole("heading", { name: "Host Logs" })).toBeVisible();
        await page.waitForTimeout(1500);
        await scan(page, `admin hostlogs ${theme} ${width}`);

        await page.goto("/alerts");
        await expect(page.getByTestId("alerts-page")).toBeVisible();
        await scan(page, `admin alerts ${theme} ${width}`);

        await page.goto("/system");
        await expect(page.getByTestId("system-page")).toBeVisible();
        await page.waitForTimeout(1500);
        await scan(page, `admin system ${theme} ${width}`);
      });
    }
  }
});

test.describe("a11y: ADMIN overlays in their open state", () => {
  test.use({ storageState: ADMIN });
  for (const theme of THEMES) {
    for (const width of WIDTHS) {
      test(`header dialogs and dashboard overlays, ${theme}, ${width}px`, async ({ page }) => {
        await open(page, theme, width, "/dashboard", () =>
          expect(page.getByRole("heading", { name: "Dashboard" })).toBeVisible(),
        );
        const rows = page.getByTestId("container-list-scroll").locator("tbody tr");
        await expect(rows.first()).toBeVisible({ timeout: 15000 });

        // About dialog
        await page.getByTestId("button-about").click();
        await expect(page.getByRole("dialog")).toBeVisible();
        await scan(page, `about dialog ${theme} ${width}`);
        await page.keyboard.press("Escape");
        await expect(page.getByRole("dialog")).toHaveCount(0);

        // Users dialog (ADMIN only)
        await page.getByTestId("button-users").click();
        await expect(page.getByRole("dialog")).toBeVisible();
        await scan(page, `users dialog ${theme} ${width}`);
        await page.keyboard.press("Escape");
        await expect(page.getByRole("dialog")).toHaveCount(0);

        // Change password dialog
        await page.getByTestId("button-change-password").click();
        await expect(page.getByRole("dialog")).toBeVisible();
        await scan(page, `change-password dialog ${theme} ${width}`);
        await page.keyboard.press("Escape");
        await expect(page.getByRole("dialog")).toHaveCount(0);

        // Row actions menu (open state)
        const firstRow = rows.first();
        const actionsButton = firstRow.getByRole("button", { name: /^Actions for / });
        await actionsButton.scrollIntoViewIfNeeded();
        await actionsButton.click();
        const menu = page.getByRole("menu");
        await expect(menu).toBeVisible();
        await scan(page, `row actions menu ${theme} ${width}`);
        await page.keyboard.press("Escape");
        await expect(menu).toHaveCount(0);

        // Log drawer (open state)
        const logsButton = firstRow.getByRole("button", { name: /^View logs for / });
        await logsButton.scrollIntoViewIfNeeded();
        await logsButton.click();
        await expect(page.getByRole("dialog")).toBeVisible();
        await page.waitForTimeout(1500); // the stream and first lines arrive async
        await scan(page, `log drawer ${theme} ${width}`);
        await page.keyboard.press("Escape");
        await expect(page.getByRole("dialog")).toHaveCount(0);

        // Inspect dialog (open state)
        const inspectButton = firstRow.getByRole("button", { name: /^Inspect / });
        await inspectButton.scrollIntoViewIfNeeded();
        await inspectButton.click();
        await expect(page.getByRole("dialog")).toBeVisible();
        await page.waitForTimeout(1000);
        await scan(page, `inspect dialog ${theme} ${width}`);
        await page.keyboard.press("Escape");
        await expect(page.getByRole("dialog")).toHaveCount(0);
      });

      test(`alert forms and clean-up dialog, ${theme}, ${width}px`, async ({ page }) => {
        await open(page, theme, width, "/alerts", () => expect(page.getByTestId("alerts-page")).toBeVisible());

        // Channel form (open state)
        await page.getByTestId("button-new-channel").click();
        await expect(page.getByTestId("channel-dialog")).toBeVisible();
        await scan(page, `channel dialog ${theme} ${width}`);
        await page.keyboard.press("Escape");
        await expect(page.getByTestId("channel-dialog")).toHaveCount(0);

        // Rule form (open state)
        await page.getByTestId("button-new-rule").click();
        await expect(page.getByTestId("rule-dialog")).toBeVisible();
        await scan(page, `rule dialog ${theme} ${width}`);
        await page.keyboard.press("Escape");
        await expect(page.getByTestId("rule-dialog")).toHaveCount(0);

        // Delete confirmation (open state): create a channel, open its delete
        // dialog, scan, then confirm the delete (cleanup).
        const channelName = `a11y-scan-${Date.now()}`;
        await page.getByTestId("button-new-channel").click();
        await page.getByTestId("input-channel-name").fill(channelName);
        await page.getByTestId("input-channel-url").fill("https://hooks.example.invalid/a11y");
        await page.getByTestId("button-save-channel").click();
        await expect(page.getByTestId("channel-dialog")).toBeHidden();
        const row = page.getByTestId(/^channel-row-/).filter({ hasText: channelName });
        await expect(row).toBeVisible();
        await page.getByLabel(`Delete channel ${channelName}`).click();
        await expect(page.getByTestId("dialog-delete-alert-item")).toBeVisible();
        await scan(page, `delete confirm dialog ${theme} ${width}`);
        await page.getByTestId("button-confirm-delete").click();
        await expect(row).toBeHidden();

        // Clean-up preview dialog on /system. The image endpoints are answered
        // in the browser (same pattern as e2e/system.spec.ts), so no real
        // Docker image list is read and no removal can ever reach the real
        // Docker; the dialog is only opened and cancelled.
        const fakeId = `sha256:${"a".repeat(64)}`;
        await page.route(/\/api\/hosts\/[^/]+\/images\/dangling$/, (route) =>
          route.fulfill({
            json: {
              total: 1,
              images: [{ id: fakeId, createdAt: new Date().toISOString(), size: 1000, uniqueSize: 500 }],
            },
          }),
        );
        await page.route(/\/api\/hosts\/[^/]+\/images\/cleanup$/, (route) =>
          route.fulfill({ json: { results: [{ id: fakeId, outcome: "kept", reason: "a11y scan never confirms" }] } }),
        );
        await page.goto("/system");
        await expect(page.getByTestId("system-page")).toBeVisible();
        const cleanupButton = page.getByTestId("button-preview-cleanup");
        await expect(cleanupButton).toBeVisible({ timeout: 15000 });
        await cleanupButton.click();
        const dialog = page.getByTestId("dialog-cleanup");
        await expect(dialog).toBeVisible();
        await scan(page, `cleanup dialog ${theme} ${width}`);
        await page.getByRole("button", { name: "Cancel" }).click();
        await expect(dialog).toBeHidden();
      });
    }
  }
});
