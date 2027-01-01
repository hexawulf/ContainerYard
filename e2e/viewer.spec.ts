import path from "node:path";
import { fileURLToPath } from "node:url";
import { test, expect } from "@playwright/test";
import { demoByService, waitForDemo } from "./demo";

/**
 * VIEWER role safety net: the dashboard renders read-only — no lifecycle
 * action buttons, no Host Logs link, no log download buttons.
 * The viewer session comes from e2e/global-setup.ts (storage state).
 */

const __dirname = path.dirname(fileURLToPath(import.meta.url));
test.use({ storageState: path.join(__dirname, ".auth", "viewer.json") });

const SERVICES = ["web", "api", "worker", "flaky", "migrate", "burner"];
const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

test.describe("VIEWER view against the demo workload", () => {
  test("dashboard is read-only for a VIEWER", async ({ page }) => {
    await page.goto("/dashboard");
    const host = await waitForDemo(page, SERVICES);
    const web = demoByService(host, "web");
    const api = demoByService(host, "api");

    // The list renders.
    await expect(page.getByRole("row", { name: new RegExp(esc(web.name)) })).toBeVisible();

    // No lifecycle actions, no Host Logs link, no user management (ADMIN only).
    await expect(page.getByTestId(`button-stop-${web.name}`)).toHaveCount(0);
    await expect(page.getByTestId(`button-restart-${web.name}`)).toHaveCount(0);
    await expect(page.getByTestId(`button-remove-${web.name}`)).toHaveCount(0);
    await expect(page.getByRole("link", { name: "Host Logs" })).toHaveCount(0);
    await expect(page.getByTestId("button-users")).toHaveCount(0);

    // How a container ended is no secret: the crash is a row with its exit code.
    const flaky = demoByService(host, "flaky");
    await expect(
      page.getByTestId("event-row").filter({ hasText: flaky.name }).filter({ hasText: "exit 1" }).first(),
    ).toBeAttached({ timeout: 30_000 });
    const events = (await (await page.request.get(`/api/hosts/${host.id}/events?limit=200`)).json()) as {
      action: string;
      attributes: Record<string, string> | null;
    }[];
    const shown = events.flatMap((e) =>
      Object.entries(e.attributes ?? {})
        .filter(([, v]) => v !== "[hidden]")
        .map(([k, v]) => ({ on: e.action, k, v })),
    );
    expect(
      shown.filter(
        ({ on, k, v }) =>
          !/^(com\.docker\.compose|org\.opencontainers\.image)\./.test(k) &&
          !(((on === "die" && k === "exitCode") || (on === "kill" && k === "signal")) && /^\d{1,3}$/.test(v)),
      ),
    ).toEqual([]);

    // The log drawer opens but offers no download buttons (ADMIN only).
    await page.getByLabel(`View logs for ${api.name}`).click();
    const drawer = page.getByRole("dialog");
    await expect(drawer).toBeVisible();
    await expect(drawer.getByTestId("log-line").first()).toBeVisible({ timeout: 15000 });
    await expect(page.getByTestId("button-download-log")).toHaveCount(0);
    await expect(page.getByTestId("button-download-ndjson")).toHaveCount(0);
  });
});
