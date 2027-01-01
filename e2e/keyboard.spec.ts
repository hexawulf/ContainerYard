import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { test, expect, type Locator, type Page } from "@playwright/test";
import { demoByService, waitForDemo } from "./demo";

/**
 * B8 keyboard walk: the dashboard, the log drawer, the alert forms and the
 * clean-up dialog must be operable by keyboard alone, with a visible focus
 * indicator, and focus must return to the control that opened an overlay
 * when it closes. Sessions come from the shared global setup.
 */

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ADMIN = path.join(__dirname, ".auth", "admin.json");
const SERVICES = ["web", "api", "worker", "flaky", "migrate", "burner"];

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

/**
 * Closes an overlay with Escape. For a few milliseconds after a nested overlay
 * opens, Radix still sends Escape to the one below it: wait until the focus is
 * inside and two frames have passed, which is faster than any person.
 */
async function escapeFrom(page: Page, dialog: Locator) {
  await expect(dialog.locator(":focus")).toHaveCount(1);
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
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
    // The demo "api" writes a line every few seconds. The first row can be any
    // container of the test host, also a stopped one with an empty log.
    const { name } = demoByService(await waitForDemo(page, SERVICES), "api");
    const logsButton = page.getByRole("button", { name: `View logs for ${name}`, exact: true });
    await expect(logsButton).toBeVisible({ timeout: 15000 });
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

    // The graphs open the logs too: the arrow keys choose a time, Enter opens it.
    await page.getByRole("row", { name: new RegExp(name) }).click();
    const graph = page.getByTestId("timeline-cpu");
    const samples = () =>
      graph.locator("polyline").evaluateAll((l) => l.reduce((n, e) => n + Number(e.getAttribute("data-samples")), 0));
    await expect.poll(samples, { timeout: 20_000 }).toBeGreaterThanOrEqual(2);
    await page.getByTestId("timeline-mem").focus();
    await page.keyboard.press("Shift+Tab");
    await expect(graph).toBeFocused();
    await expectVisibleFocus(page, "CPU graph");
    const newest = await graph.getAttribute("aria-label");
    await page.keyboard.press("Home");
    await expect(graph).not.toHaveAttribute("aria-label", newest!);
    await page.keyboard.press("Enter");
    await expect(dialog).toBeVisible();
    await expect(dialog.getByText("Jumped to moment:")).toBeVisible();
    await escapeFrom(page, dialog);
    await expect(graph).toBeFocused();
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

  test("row menu: focus returns to the menu button after a cancelled confirmation and after an action", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    // No action reaches Docker: the answer comes from the browser, late enough
    // that the button is busy for a moment.
    await page.route(/\/api\/hosts\/[^/]+\/containers\/[^/]+\/actions$/, async (route) => {
      await new Promise((r) => setTimeout(r, 400));
      await route.fulfill({ json: { state: "running" } });
    });
    await page.goto("/dashboard");
    const button = page.getByRole("button", { name: /^Actions for .*migrate/ }).first();
    await button.waitFor();
    const openMenu = async () => {
      await button.scrollIntoViewIfNeeded();
      await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
      await button.focus();
      await page.keyboard.press("Enter");
      await expect(page.getByRole("menuitem").first()).toBeFocused();
    };

    await openMenu();
    await page.keyboard.press("ArrowUp"); // wraps to the last item: Remove
    await page.keyboard.press("Enter");
    const confirm = page.getByTestId("dialog-confirm-remove");
    await escapeFrom(page, confirm);
    await expect(button).toBeFocused();

    await openMenu();
    await page.keyboard.press("Enter"); // Start, which asks no question
    await expect(page.getByText(/ started$/).first()).toBeVisible();
    await expect(button).toBeFocused();
  });

  test("saved searches: focus returns to its button and the log drawer stays open", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/dashboard");
    await page
      .getByRole("button", { name: /^View logs for / })
      .first()
      .click();
    const button = page.getByRole("button", { name: "Saved Searches" });
    await button.focus();
    await page.keyboard.press("Enter");
    await escapeFrom(page, page.getByTestId("dialog-saved-searches"));
    await expect(button).toBeFocused();
  });

  test("user administration: focus returns from the reset and delete dialogs", async ({ page }) => {
    const viewer = JSON.parse(fs.readFileSync(path.join(__dirname, ".auth", "viewer-creds.json"), "utf8")) as {
      email: string;
    };
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/dashboard");
    await page.getByTestId("button-users").click();
    for (const [button, dialog] of [
      [`button-reset-password-${viewer.email}`, "reset-password-dialog"],
      [`button-delete-user-${viewer.email}`, "delete-user-dialog"],
    ]) {
      await page.getByTestId(button).focus();
      await page.keyboard.press("Enter");
      await escapeFrom(page, page.getByTestId(dialog));
      await expect(page.getByTestId(button)).toBeFocused();
    }
  });

  test("host log viewer: focus returns to the card's button", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.route(/\/api\/hosts\/[^/]+\/logs$/, (route) =>
      route.fulfill({
        json: {
          logs: [{ name: "sample", title: "Sample Log", kind: "file", path: "/var/log/sample.log", exists: true }],
        },
      }),
    );
    await page.route(/\/api\/hosts\/[^/]+\/logs\/sample/, (route) => route.fulfill({ json: { content: "one line" } }));
    await page.goto("/hosts/local/logs");
    const button = page.getByRole("button", { name: "View Logs" });
    await button.focus();
    await page.keyboard.press("Enter");
    await escapeFrom(page, page.getByRole("dialog"));
    await expect(button).toBeFocused();
  });

  test("clean-up dialog: keyboard reachable, cancel returns focus, nothing is sent", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    // Answer the image endpoints in the browser (same pattern as
    // e2e/system.spec.ts): no real Docker data, nothing can be removed.
    const fakeId = `sha256:${"b".repeat(64)}`;
    let posted = 0;
    await page.route(/\/api\/hosts\/[^/]+\/images\/dangling$/, (route) =>
      route.fulfill({
        json: { total: 1, images: [{ id: fakeId, createdAt: new Date().toISOString(), size: 1000, uniqueSize: 500 }] },
      }),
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
