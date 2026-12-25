import { test, expect, type Page } from "@playwright/test";
import { installVisualMocks, type VisualMockOptions } from "./visualMocks";

/**
 * 7.2 dashboard: what the numbers say, and where the cards are. All answers are
 * synthetic (visualMocks.ts), so a host with 5 or 13 containers, a cAdvisor-only
 * host and a digest as image are the same on every machine, and no login is needed.
 */

const rows = (page: Page) => page.getByTestId("container-list-scroll").locator("tbody tr");

async function open(page: Page, width: number, options: VisualMockOptions) {
  await installVisualMocks(page, options);
  await page.setViewportSize({ width, height: width < 500 ? 844 : 900 });
  await page.goto("/dashboard");
  await expect(rows(page)).toHaveCount(options.count ?? 12, { timeout: 15_000 });
}

test.describe("dashboard accuracy (7.2)", () => {
  test("memory is shown in bytes, with the share of the limit in a tooltip for mouse and keyboard", async ({ page }) => {
    await open(page, 1440, { count: 5 });
    const cell = page.getByRole("button", { name: "Memory of postgres-db: 768 MB, 75.0% of 1.0 GB limit" });
    await expect(cell).toContainText("768 MB");
    await cell.focus();
    await expect(page.getByRole("tooltip")).toContainText("75.0% of 1.0 GB limit");
    await page.keyboard.press("Escape");
    await expect(page.getByRole("tooltip")).toHaveCount(0);
    await cell.hover();
    await expect(page.getByRole("tooltip")).toContainText("75.0% of 1.0 GB limit");
  });

  test("a cAdvisor-only host has no Networks and Ports columns, and says once why", async ({ page }) => {
    await open(page, 1600, { count: 13, provider: "CADVISOR_ONLY" });
    await expect(page.getByRole("columnheader", { name: "CPU" })).toBeVisible();
    await expect(page.getByRole("columnheader", { name: /Networks|Ports/ })).toHaveCount(0);
    const inspector = page.getByTestId("container-inspector");
    await expect(inspector.getByText(/cAdvisor does not report/)).toHaveCount(1);
    await expect(inspector.getByText(/No networks|No exposed ports/)).toHaveCount(0);
    await expect(inspector.getByText("Limited metrics", { exact: true })).toBeVisible();
    await expect(page.getByText("CADVISOR_ONLY")).toHaveCount(0);
  });

  test("a Docker container without ports still says so", async ({ page }) => {
    await open(page, 1600, { count: 5 });
    await expect(page.getByRole("columnheader", { name: "Networks" })).toBeVisible();
    await expect(page.getByRole("columnheader", { name: "Ports" })).toBeVisible();
    await page.getByRole("row", { name: /worker-queue/ }).click();
    const inspector = page.getByTestId("container-inspector");
    await expect(inspector.getByText("No exposed ports")).toBeVisible();
    await expect(inspector.getByText("Docker", { exact: true })).toBeVisible();
    await expect(inspector.getByText("DOCKER", { exact: true })).toHaveCount(0);
  });

  test("labels say what they mean", async ({ page }) => {
    await open(page, 1440, { count: 5 });
    await expect(page.getByTestId("summary-cards").getByText("Average CPU per container", { exact: true })).toBeVisible();
    await expect(page.getByRole("combobox", { name: "Host", exact: true })).toHaveText("Local Docker");
    const apple = await page.evaluate(() => /mac|iphone|ipad/i.test(navigator.platform));
    await expect(page.locator("kbd")).toHaveText(apple ? "⌘K" : "Ctrl K");
    for (const shortcut of ["Control+k", "Meta+k"]) {
      await page.getByRole("heading", { name: "Dashboard" }).click();
      await page.keyboard.press(shortcut);
      await expect(page.getByLabel("Search containers by name")).toBeFocused();
      await page.getByLabel("Search containers by name").blur();
    }
  });
});
