import path from "node:path";
import { fileURLToPath } from "node:url";
import { test, expect } from "@playwright/test";
import { demoByService, waitForDemo, type DockerHost } from "./demo";

/**
 * D1 end-to-end: the container list and the stacks view refresh by
 * themselves. Pausing a container through the app's own action API must show
 * up in the table within 6 seconds, without a reload, and unpausing must
 * show up again. Added in the client-truth package; A2/A3 specs untouched.
 */

const __dirname = path.dirname(fileURLToPath(import.meta.url));
test.use({ storageState: path.join(__dirname, ".auth", "admin.json") });

const SERVICES = ["web", "api", "worker", "flaky", "migrate", "burner"];
const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Calls the app's own action API inside the page session (CSRF included). */
async function action(page: import("@playwright/test").Page, host: DockerHost, containerId: string, name: string) {
  const status = await page.evaluate(
    async ({ hostId, id, actionName }) => {
      const { csrfToken } = await (await fetch("/api/auth/csrf")).json();
      const res = await fetch(`/api/hosts/${encodeURIComponent(hostId)}/containers/${encodeURIComponent(id)}/actions`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-csrf-token": csrfToken },
        body: JSON.stringify({ action: actionName }),
      });
      return res.status;
    },
    { hostId: host.id, id: containerId, actionName: name },
  );
  expect(status).toBe(200);
}

test.describe("Self-refreshing list (D1)", () => {
  test("pause and unpause show in the table and stacks view within 6 seconds", async ({ page }) => {
    await page.goto("/dashboard");
    const host = await waitForDemo(page, SERVICES);
    const burner = demoByService(host, "burner");
    const row = page.getByRole("row", { name: new RegExp(esc(burner.name)) });
    await expect(row).toBeVisible();

    try {
      // Pause through the app API; the table must follow without a reload.
      await action(page, host, burner.id, "pause");
      await expect(row.getByText("paused", { exact: true })).toBeVisible({ timeout: 6000 });

      // The stacks view refreshes too.
      await page.getByRole("tab", { name: "Stacks" }).click();
      const toggles = page.getByRole("button", { name: /^(Expand|Collapse) / });
      await expect(toggles.first()).toBeVisible({ timeout: 15000 });
      const expand = page.getByRole("button", { name: /^Expand / });
      while ((await expand.count()) > 0) {
        await expand.first().click();
      }
      await expect(page.getByText(burner.name).locator("..").getByText("paused", { exact: true })).toBeVisible({
        timeout: 6000,
      });

      // Back to the table, unpause, and the row must follow again.
      await page.getByRole("tab", { name: "Containers" }).click();
      await action(page, host, burner.id, "unpause");
      await expect(row.getByText("running", { exact: true })).toBeVisible({ timeout: 6000 });
    } finally {
      // Never leave the demo workload paused, even when an assertion fails.
      await action(page, host, burner.id, "unpause").catch(() => {});
    }
  });
});
