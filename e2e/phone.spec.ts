import path from "node:path";
import { fileURLToPath } from "node:url";
import { test, expect } from "@playwright/test";
import { demoByService, noHorizontalOverflow, waitForDemo } from "./demo";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
test.use({ storageState: path.join(__dirname, ".auth", "admin.json") });

/**
 * Phone safety net at 390x844: the dashboard renders without horizontal
 * overflow and every demo container row is reachable by scrolling.
 *
 * Note: document.scrollHeight is intentionally NOT asserted stable here —
 * on the 6.2.5 baseline it shifts ~20 px a few seconds after load (late
 * metrics content); that defect is tracked for the design-refresh package.
 */

const SERVICES = ["web", "api", "worker", "flaky", "migrate", "burner"];
const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

test.describe("Phone viewport (390x844)", () => {
  test("dashboard has no horizontal overflow and all demo rows are reachable", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/dashboard");
    const host = await waitForDemo(page, SERVICES);

    await expect
      .poll(async () => noHorizontalOverflow(page), { message: "no horizontal overflow at 390px" })
      .toBe(true);

    for (const c of host.demo) {
      const row = page.getByRole("row", { name: new RegExp(esc(c.name)) });
      await expect(row).toBeVisible();
      // Reachable by scrolling: the row can be scrolled into view inside the viewport width.
      await row.scrollIntoViewIfNeeded();
      const box = await row.boundingBox();
      expect(box).not.toBeNull();
      expect(box!.x).toBeGreaterThanOrEqual(0);
      expect(box!.x + box!.width).toBeLessThanOrEqual(390);
    }
  });

  test("log drawer fits the phone viewport", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/dashboard");
    const host = await waitForDemo(page, SERVICES);
    const api = demoByService(host, "api");

    await page.getByLabel(`View logs for ${api.name}`).click();
    const drawer = page.getByRole("dialog");
    await expect(drawer).toBeVisible();
    await expect(drawer.getByTestId("log-line").first()).toBeVisible({ timeout: 15000 });
    await expect
      .poll(async () => noHorizontalOverflow(page), { message: "no horizontal overflow with the drawer open" })
      .toBe(true);
    const box = await drawer.boundingBox();
    expect(box).not.toBeNull();
    expect(box!.width).toBeLessThanOrEqual(390);
  });
});
