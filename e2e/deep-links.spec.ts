import path from "node:path";
import { fileURLToPath } from "node:url";
import { test, expect } from "@playwright/test";
import { demoByService, waitForDemo } from "./demo";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
test.use({ storageState: path.join(__dirname, ".auth", "admin.json") });

/**
 * Shareable "log moment" deep links: /dashboard?host=…&container=…&timestamp=…
 * must open the logs drawer jumped to that moment. State-based waits only.
 */

const SERVICES = ["web", "api", "worker", "flaky", "migrate", "burner"];

test.describe("Log moment deep links", () => {
  test("opens the logs drawer jumped to the linked moment", async ({ page }) => {
    await page.goto("/dashboard");
    const host = await waitForDemo(page, SERVICES);
    const api = demoByService(host, "api");

    const timestamp = new Date(Date.now() - 5 * 60 * 1000).toISOString();
    const params = new URLSearchParams({
      host: host.id,
      container: api.id,
      timestamp,
      filters: "request",
    });
    await page.goto(`/dashboard?${params.toString()}`);

    const drawer = page.getByRole("dialog");
    await expect(drawer).toBeVisible({ timeout: 15000 });
    await expect(drawer.getByText("Jumped to moment:")).toBeVisible();
    await expect(drawer.getByTestId("log-line").first()).toBeVisible({ timeout: 15000 });
    // The link's grep filter is applied to the snapshot.
    await expect(
      drawer.getByText(/request served/).first(),
    ).toBeVisible({ timeout: 15000 });
    // The deep-link params are cleaned from the URL once resolved.
    await expect
      .poll(async () => new URL(page.url()).searchParams.has("container"), {
        message: "deep-link params cleaned from the URL",
      })
      .toBe(false);
  });
});
