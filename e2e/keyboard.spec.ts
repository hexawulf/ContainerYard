import path from "node:path";
import { fileURLToPath } from "node:url";
import { test, expect, type Page } from "@playwright/test";

/**
 * B8 keyboard walk: the dashboard, the log drawer, the alert forms and the
 * clean-up dialog must be operable by keyboard alone, with a visible focus
 * indicator, and focus must return to the control that opened an overlay
 * when it closes. Sessions come from the shared global setup.
 */

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ADMIN = path.join(__dirname, ".auth", "admin.json");

/** The focused element must show a visible focus indicator (outline or ring). */
async function expectVisibleFocus(page: Page, label: string) {
  const info = await page.evaluate(() => {
    const el = document.activeElement as HTMLElement | null;
    if (!el || el === document.body) return { tag: "BODY", outline: "", shadow: "" };
    const cs = getComputedStyle(el);
    return {
      tag: el.tagName,
      testid: el.dataset?.testid ?? "",
      text: (el.textContent ?? "").trim().slice(0, 40),
      outline: `${cs.outlineStyle} ${cs.outlineWidth}`,
      shadow: cs.boxShadow,
    };
  });
  const hasOutline = info.outline.includes("solid") && !info.outline.includes("0px");
  const hasShadow = info.shadow && info.shadow !== "none";
  expect(
    hasOutline || hasShadow,
    `${label}: focused <${info.tag}> "${info.text}" (testid=${info.testid}) shows no focus indicator (outline=${info.outline}, shadow=${info.shadow})`,
  ).toBe(true);
}

test.describe("keyboard walk (B8)", () => {
  test.use({ storageState: ADMIN });

  test("dashboard: skip link, header, toolbar and list are reachable with visible focus", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/dashboard");
    await expect(page.getByTestId("container-list-scroll").locator("tbody tr").first()).toBeVisible({ timeout: 15000 });

    // First Tab reveals the skip link, fully visible and focused.
    await page.keyboard.press("Tab");
    const skip = page.getByRole("link", { name: "Skip to content" });
    await expect(skip).toBeFocused();
    await expect(skip).toBeVisible();
    const box = await skip.boundingBox();
    expect(box!.width).toBeGreaterThanOrEqual(24);
    expect(box!.height).toBeGreaterThanOrEqual(24);
    await expectVisibleFocus(page, "skip link");

    // Tab reaches the header controls with a visible indicator.
    await page.keyboard.press("Tab");
    await expectVisibleFocus(page, "first header control");

    // Ctrl/Cmd+K focuses the container search (existing shortcut, C2).
    await page.keyboard.press("Control+k");
    await expect(page.getByLabel("Search containers by name")).toBeFocused();
    await expectVisibleFocus(page, "search input");

    // Tab from the search reaches the filter controls.
    await page.keyboard.press("Tab");
    await expectVisibleFocus(page, "control after search");
  });

  test("log drawer: opens by keyboard, scroll region focusable, Escape returns focus", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/dashboard");
    const rows = page.getByTestId("container-list-scroll").locator("tbody tr");
    await expect(rows.first()).toBeVisible({ timeout: 15000 });

    const logsButton = rows.first().getByRole("button", { name: /^View logs for / });
    await logsButton.scrollIntoViewIfNeeded();
    await logsButton.focus();
    await page.keyboard.press("Enter");
    const dialog = page.getByRole("dialog");
    await expect(dialog).toBeVisible();

    // The log scroll region is in the tab order (axe scrollable-region-focusable).
    const scrollRegion = dialog.locator("[data-testid$='-scroll'], .overflow-auto").first();
    await expect(scrollRegion).toBeVisible();
    // Tab until the scroll region takes focus (bounded loop).
    let reached = false;
    for (let i = 0; i < 25; i++) {
      await page.keyboard.press("Tab");
      const focused = await page.evaluate(() => document.activeElement?.className?.toString() ?? "");
      if (focused.includes("overflow-auto")) {
        reached = true;
        break;
      }
    }
    expect(reached, "the log scroll region must be reachable by Tab").toBe(true);
    await expectVisibleFocus(page, "log scroll region");

    // Escape closes the drawer and focus returns to the button that opened it.
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    await expect(logsButton).toBeFocused();
  });

  test("alert forms: rule dialog operable by keyboard, focus returns on close", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/alerts");
    await expect(page.getByTestId("alerts-page")).toBeVisible();

    const addRule = page.getByTestId("button-new-rule");
    await addRule.focus();
    await page.keyboard.press("Enter");
    const dialog = page.getByTestId("rule-dialog");
    await expect(dialog).toBeVisible();

    // The first field takes focus and shows an indicator; Tab moves on.
    await expect(page.getByTestId("input-rule-name")).toBeFocused();
    await expectVisibleFocus(page, "rule name input");
    await page.keyboard.press("Tab");
    await expectVisibleFocus(page, "control after rule name");

    // Escape closes and focus returns to the Add rule button.
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    await expect(addRule).toBeFocused();
  });

  test("clean-up dialog: keyboard reachable, cancel returns focus, nothing is sent", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    // Answer the image endpoints in the browser (same pattern as
    // e2e/system.spec.ts): no real Docker data, nothing can be removed.
    const fakeId = `sha256:${"b".repeat(64)}`;
    let posted = 0;
    await page.route(/\/api\/hosts\/[^/]+\/images\/dangling$/, (route) =>
      route.fulfill({ json: { total: 1, images: [{ id: fakeId, createdAt: new Date().toISOString(), size: 1000, uniqueSize: 500 }] } }),
    );
    await page.route(/\/api\/hosts\/[^/]+\/images\/cleanup$/, (route) => {
      posted += 1;
      return route.fulfill({ json: { results: [] } });
    });

    await page.goto("/system");
    await expect(page.getByTestId("system-page")).toBeVisible();
    const preview = page.getByTestId("button-preview-cleanup");
    await expect(preview).toBeVisible({ timeout: 15000 });
    await preview.focus();
    await page.keyboard.press("Enter");
    const dialog = page.getByTestId("dialog-cleanup");
    await expect(dialog).toBeVisible();

    // Tab reaches the dialog buttons with a visible indicator.
    let sawButton = false;
    for (let i = 0; i < 15; i++) {
      await page.keyboard.press("Tab");
      const tag = await page.evaluate(() => document.activeElement?.tagName ?? "");
      if (tag === "BUTTON") {
        sawButton = true;
        break;
      }
    }
    expect(sawButton, "a dialog button must be reachable by Tab").toBe(true);
    await expectVisibleFocus(page, "clean-up dialog button");

    // Escape closes; focus returns to the preview button; nothing was posted.
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    await expect(preview).toBeFocused();
    expect(posted).toBe(0);
  });
});
