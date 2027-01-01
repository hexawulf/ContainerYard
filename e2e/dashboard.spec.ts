import path from "node:path";
import { fileURLToPath } from "node:url";
import { test, expect } from "@playwright/test";
import { allContainerNames, demoByService, noHorizontalOverflow, waitForDemo, type DockerHost } from "./demo";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
// Shared admin session from e2e/global-setup.ts (login rate limiter: 10/15 min).
test.use({ storageState: path.join(__dirname, ".auth", "admin.json") });

/**
 * Dashboard safety net against the demo workload (e2e/demo-compose.yml):
 * the container list, its filters and sort, row selection, and the stacks
 * view. All waits are state-based (expect auto-retry / expect.poll).
 */

const SERVICES = ["web", "api", "worker", "flaky", "migrate", "burner"];
const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const rowFor = (page: import("@playwright/test").Page, name: string) =>
  page.getByRole("row", { name: new RegExp(esc(name)) });

test.describe("Dashboard against the demo workload", () => {
  test("lists every demo container with its Docker state", async ({ page }) => {
    await page.goto("/dashboard");
    const host = await waitForDemo(page, SERVICES);

    for (const service of SERVICES) {
      await expect(rowFor(page, demoByService(host, service).name)).toBeVisible();
    }
    // The one-shot job has exited; the table shows the Docker state.
    await expect(rowFor(page, demoByService(host, "migrate").name).getByText("exited", { exact: true })).toBeVisible();
  });

  test("name filter narrows the list and clearing restores it", async ({ page }) => {
    await page.goto("/dashboard");
    const host = await waitForDemo(page, SERVICES);
    const api = demoByService(host, "api");
    const web = demoByService(host, "web");

    await page.getByLabel("Search containers by name").fill(api.name);
    await expect(rowFor(page, api.name)).toBeVisible();
    await expect(rowFor(page, web.name)).toHaveCount(0);

    await page.getByLabel("Clear filters").click();
    await expect(rowFor(page, web.name)).toBeVisible();
  });

  test("state filter shows only exited containers", async ({ page }) => {
    await page.goto("/dashboard");
    const host = await waitForDemo(page, SERVICES);
    const migrate = demoByService(host, "migrate");
    const web = demoByService(host, "web");

    await page.getByLabel("Filter by state").click();
    await page.getByRole("option", { name: "Exited" }).click();
    await expect(rowFor(page, migrate.name)).toBeVisible();
    await expect(rowFor(page, web.name)).toHaveCount(0);

    await page.getByLabel("Filter by state").click();
    await page.getByRole("option", { name: "All" }).click();
    await expect(rowFor(page, web.name)).toBeVisible();
  });

  test("sort direction reverses the name order", async ({ page }) => {
    await page.goto("/dashboard");
    await waitForDemo(page, SERVICES);
    const names = await allContainerNames(page);
    const largest = [...names].sort((a, b) => b.localeCompare(a))[0];
    const smallest = [...names].sort((a, b) => a.localeCompare(b))[0];
    expect(largest).not.toBe(smallest);

    const firstRowName = () => page.locator("table tbody tr").first().locator("td").first().innerText();

    await page.getByLabel("Sort direction").click();
    await page.getByRole("option", { name: "Desc" }).click();
    await expect.poll(firstRowName, { message: "largest name sorts first" }).toContain(largest);

    await page.getByLabel("Sort direction").click();
    await page.getByRole("option", { name: "Asc" }).click();
    await expect.poll(firstRowName, { message: "smallest name sorts first" }).toContain(smallest);
  });

  test("selecting a row shows that container in the overview panel", async ({ page }) => {
    await page.goto("/dashboard");
    const host = await waitForDemo(page, SERVICES);
    const web = demoByService(host, "web");

    // A running container is shown first, wherever it is in the list.
    await expect(page.locator('tr[aria-selected="true"]')).toContainText(/running|healthy/);

    // A stopped one has no graphs, and a manual choice of it stays.
    await rowFor(page, demoByService(host, "migrate").name).click();
    await expect(page.getByTestId("timeline-not-running")).toHaveText("Not running");
    await expect(page.getByTestId("timeline-strip")).toHaveCount(0);

    await rowFor(page, web.name).click();
    await expect(page.getByTestId("timeline-strip")).toBeVisible({ timeout: 15_000 });
    await expect(
      page.getByTestId("container-inspector").getByRole("heading", { name: web.name, exact: true }),
    ).toBeVisible();
  });

  test("a container that runs again shows its graphs before its details are read again", async ({ page }) => {
    const now = () => new Date().toISOString();
    await page.route(/\/containers\/[^/]+\/stats/, (route) =>
      route.fulfill({
        json: {
          cpuPct: 5,
          memPct: 1,
          memBytes: 1e6,
          memLimitBytes: 1e8,
          blkRead: 0,
          blkWrite: 0,
          netRx: 0,
          netTx: 0,
          ts: now(),
          stopped: false,
        },
      }),
    );
    await page.goto("/dashboard");
    const host = await waitForDemo(page, SERVICES);
    await rowFor(page, demoByService(host, "migrate").name).click();
    await expect(
      page
        .getByTestId("container-inspector")
        .getByRole("heading", { name: demoByService(host, "migrate").name, exact: true }),
    ).toBeVisible();
    await expect(page.getByTestId("timeline-strip")).toBeVisible({ timeout: 15_000 });
    await expect(page.getByTestId("timeline-not-running")).toHaveCount(0);
  });

  test("stacks view lists the demo workload", async ({ page }) => {
    await page.goto("/dashboard");
    const host = await waitForDemo(page, SERVICES);
    const api = demoByService(host, "api");

    await page.getByRole("tab", { name: "Stacks" }).click();
    const toggles = page.getByRole("button", { name: /^(Expand|Collapse) / });
    await expect(toggles.first()).toBeVisible({ timeout: 15000 });
    const expand = page.getByRole("button", { name: /^Expand / });
    while ((await expand.count()) > 0) {
      await expand.first().click();
    }
    await expect(page.getByText(new RegExp(esc(api.name))).first()).toBeVisible();
  });

  test("no horizontal overflow at 1440 and 768", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/dashboard");
    await waitForDemo(page, SERVICES);
    expect(await noHorizontalOverflow(page)).toBe(true);
    await page.setViewportSize({ width: 768, height: 900 });
    await expect
      .poll(async () => noHorizontalOverflow(page), { message: "no horizontal overflow at 768px" })
      .toBe(true);
  });
});
