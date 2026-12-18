import path from "node:path";
import { fileURLToPath } from "node:url";
import { test, expect } from "@playwright/test";
import { demoByService, waitForDemo } from "./demo";

/**
 * D6 end-to-end: Docker healthchecks are visible. The demo workload has a
 * healthy web container and a worker whose healthcheck always fails, so the
 * table and the detail panel must show "unhealthy" instead of plain green
 * "running". Added in the server-numbers package; the A2 specs are untouched.
 */

const __dirname = path.dirname(fileURLToPath(import.meta.url));
test.use({ storageState: path.join(__dirname, ".auth", "admin.json") });

const SERVICES = ["web", "api", "worker", "flaky", "migrate", "burner"];
const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

test.describe("Docker healthchecks in the dashboard", () => {
  test("an unhealthy container shows unhealthy, not plain running", async ({ page }) => {
    await page.goto("/dashboard");
    const host = await waitForDemo(page, SERVICES);
    const worker = demoByService(host, "worker");
    const web = demoByService(host, "web");

    const workerRow = page.getByRole("row", { name: new RegExp(esc(worker.name)) });
    // The worker healthcheck fails every 5s (2 retries): unhealthy within ~20s.
    await expect(workerRow.getByText("unhealthy", { exact: true })).toBeVisible({ timeout: 45000 });

    // The healthy web container keeps showing its Docker state.
    const webRow = page.getByRole("row", { name: new RegExp(esc(web.name)) });
    await expect(webRow.getByText("unhealthy", { exact: true })).toHaveCount(0);
    await expect(webRow).toBeVisible();
  });

  test("the detail panel shows unhealthy for the failing container", async ({ page }) => {
    await page.goto("/dashboard");
    const host = await waitForDemo(page, SERVICES);
    const worker = demoByService(host, "worker");

    const workerRow = page.getByRole("row", { name: new RegExp(esc(worker.name)) });
    await expect(workerRow.getByText("unhealthy", { exact: true })).toBeVisible({ timeout: 45000 });
    await workerRow.click();
    // The detail panel is the card titled "Container overview" (CardTitle
    // renders a div, so match by text, not by heading role); its status pill
    // is sentence-case like every other pill since the 7.0 ui-foundation.
    const overview = page
      .locator(".shadcn-card")
      .filter({ has: page.getByText("Container overview", { exact: true }) });
    await expect(overview.getByText("unhealthy", { exact: true })).toBeVisible({ timeout: 15000 });
  });
});
