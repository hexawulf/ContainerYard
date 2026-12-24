import path from "node:path";
import { fileURLToPath } from "node:url";
import { test, expect } from "@playwright/test";
import { demoByService, waitForDemo, type DemoContainer } from "./demo";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
test.use({ storageState: path.join(__dirname, ".auth", "admin.json") });

/**
 * Log drawer safety net against the demo workload: snapshot lines, the
 * server-side grep filter, and the live tail. All waits are state-based.
 */

const SERVICES = ["web", "api", "worker", "flaky", "migrate", "burner"];
const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

test.describe("Logs drawer against the demo workload", () => {
  test("shows the demo api container's log lines", async ({ page }) => {
    await page.goto("/dashboard");
    const host = await waitForDemo(page, SERVICES);
    const api: DemoContainer = demoByService(host, "api");

    await page.getByLabel(`View logs for ${api.name}`).click();
    const drawer = page.getByRole("dialog");
    await expect(drawer).toBeVisible();
    await expect(drawer.getByTestId("log-line").first()).toBeVisible({ timeout: 15000 });
    // The api service prints 'request served' every second.
    await expect(drawer.getByText(/request served/).first()).toBeVisible({ timeout: 15000 });
  });

  test("grep filter narrows the lines to matches", async ({ page }) => {
    await page.goto("/dashboard");
    const host = await waitForDemo(page, SERVICES);
    const api: DemoContainer = demoByService(host, "api");

    await page.getByLabel(`View logs for ${api.name}`).click();
    const drawer = page.getByRole("dialog");
    await expect(drawer.getByTestId("log-line").first()).toBeVisible({ timeout: 15000 });

    await drawer.getByLabel("Search (grep)").fill("cache miss");
    // The debounced server-side filter re-fetches; every visible line matches.
    await expect
      .poll(
        async () => {
          const lines = await drawer.getByTestId("log-line").allInnerTexts();
          return lines.length > 0 && lines.every((l) => l.includes("cache miss"));
        },
        { message: "all visible log lines match the grep filter", timeout: 15000 },
      )
      .toBe(true);
  });

  test("live tail streams new lines", async ({ page }) => {
    await page.goto("/dashboard");
    const host = await waitForDemo(page, SERVICES);
    const api: DemoContainer = demoByService(host, "api");

    await page.getByLabel(`View logs for ${api.name}`).click();
    const drawer = page.getByRole("dialog");
    await expect(drawer.getByTestId("log-line").first()).toBeVisible({ timeout: 15000 });

    await drawer.getByRole("button", { name: "Go Live" }).click();
    await expect(drawer.getByRole("button", { name: "Stop Live" })).toBeVisible();
    // The page holds only the visible lines, so their number stays the same once the
    // window is full. The api service numbers its requests: the newest one must move on.
    const newest = async () => {
      const lines = await drawer.getByTestId("log-line").allInnerTexts();
      return Math.max(0, ...lines.map((line) => Number(/\/api\/items\/(\d+)/.exec(line)?.[1] ?? 0)));
    };
    await expect.poll(newest, { message: "the live tail shows the end of the log", timeout: 15000 }).toBeGreaterThan(0);
    const before = await newest();
    await expect.poll(newest, { message: "live tail appends lines", timeout: 15000 }).toBeGreaterThan(before);
  });
});
