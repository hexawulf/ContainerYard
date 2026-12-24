import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { test, expect, type Page } from "@playwright/test";
import { demoByService, noHorizontalOverflow, waitForDemo } from "./demo";

/**
 * B2 feat/dashboard layout contract (7.0 refresh):
 * - C1: toolbar on one line at 1440; phone keeps search visible and collapses
 *   the rest behind one button with the active-filter count.
 * - C3: every row's text starts at the same x, selected or not.
 * - C4: no half row at the bottom edge of the list scroll window; the list
 *   card fits its content when the list is short.
 * - Phone budget: page <= 2000px, first container row inside the first 844px,
 *   no horizontal overflow, scrollHeight stable over 10s.
 * - Geometry at 390/768/1024/1440: no horizontal overflow.
 * - Row actions menu: keyboard open/navigate/escape, destructive keeps its
 *   confirmation dialog.
 * - C5: a blocked lazy chunk shows its own error state with "Try again" and
 *   never blanks the page; the test proves the block took effect.
 */

const __dirname = path.dirname(fileURLToPath(import.meta.url));
test.use({ storageState: path.join(__dirname, ".auth", "admin.json") });

const SERVICES = ["web", "api", "worker", "flaky", "migrate", "burner"];
/** The rows are on the page, not only in the API: "Loading containers…" is a table row too. */
const waitForRows = (page: Page) =>
  expect(page.getByTestId("container-list-scroll").locator("tbody tr").nth(SERVICES.length - 1)).toBeVisible({ timeout: 15_000 });
const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

test.describe("dashboard layout contract (7.0)", () => {
  test("C1: the toolbar sits on one line at 1440px", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/dashboard");
    await waitForDemo(page, SERVICES);

    const labels = [
      "Search containers by name",
      "Filter by state",
      "Filter by label",
      "Filter by image",
      "Sort field",
      "Sort direction",
    ];
    const centers: number[] = [];
    for (const label of labels) {
      const el = page.getByLabel(label);
      await expect(el).toBeVisible();
      const box = await el.boundingBox();
      expect(box, `${label} must be visible at 1440px`).not.toBeNull();
      centers.push(box!.y + box!.height / 2);
    }
    const spread = Math.max(...centers) - Math.min(...centers);
    expect(spread, `toolbar controls must share one line, y-center spread ${spread}px`).toBeLessThanOrEqual(4);
    // The phone filters button must not appear at 1440.
    await expect(page.getByTestId("button-filters-toggle")).toHaveCount(0);
  });

  test("C1+C2: phone keeps search visible and collapses the rest behind one counted button", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/dashboard");
    await waitForDemo(page, SERVICES);

    await expect(page.getByLabel("Search containers by name")).toBeVisible();
    const toggle = page.getByTestId("button-filters-toggle");
    await expect(toggle).toBeVisible();
    // Panel closed: the state filter is not in the DOM (single copy, matchMedia layout).
    await expect(page.getByLabel("Filter by state")).toHaveCount(0);

    await toggle.click();
    const panel = page.getByTestId("filter-panel");
    await expect(panel).toBeVisible();
    // Every 6.2 control is in the panel with its aria-label (C2).
    await expect(page.getByLabel("Filter by state")).toBeVisible();
    await expect(page.getByLabel("Filter by label")).toBeVisible();
    await expect(page.getByLabel("Filter by image")).toBeVisible();
    await expect(page.getByLabel("Sort field")).toBeVisible();
    await expect(page.getByLabel("Sort direction")).toBeVisible();

    // Applying a filter shows the active count on the button.
    await page.getByLabel("Filter by state").click();
    await page.getByRole("option", { name: "Exited" }).click();
    await expect(page.getByTestId("filters-active-count")).toHaveText("1");
    // And it actually filters.
    const host = await waitForDemo(page, SERVICES);
    await expect(page.getByRole("row", { name: new RegExp(esc(demoByService(host, "web").name)) })).toHaveCount(0);
    await expect(page.getByRole("row", { name: new RegExp(esc(demoByService(host, "migrate").name)) })).toBeVisible();
  });

  test("C3: every row's text starts at the same x, selected or not", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/dashboard");
    const host = await waitForDemo(page, SERVICES);
    // The list is a lazy chunk: wait for a row before measuring.
    await expect(page.getByRole("row", { name: new RegExp(esc(demoByService(host, "web").name)) })).toBeVisible();

    const nameCellX = async () => {
      const rows = page.getByRole("row").filter({ has: page.getByRole("cell") });
      const count = await rows.count();
      const xs: number[] = [];
      for (let i = 0; i < count; i++) {
        const cell = rows.nth(i).getByRole("cell").first();
        const box = await cell.boundingBox();
        if (box) xs.push(box.x);
      }
      return xs;
    };

    const before = await nameCellX();
    expect(before.length).toBeGreaterThan(1);
    expect(Math.max(...before) - Math.min(...before), "all name cells share one x").toBeLessThanOrEqual(1);

    // Select a row: the selected row must not shift.
    const target = demoByService(host, "api");
    await page.getByRole("row", { name: new RegExp(esc(target.name)) }).click();
    const after = await nameCellX();
    expect(Math.max(...after) - Math.min(...after), "selected row keeps the same x").toBeLessThanOrEqual(1);
    expect(after).toEqual(before);
  });

  test("C4: no half row at the bottom edge of the list scroll window", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/dashboard");
    await waitForDemo(page, SERVICES);

    const scroll = page.getByTestId("container-list-scroll");
    await waitForRows(page);
    const metrics = await scroll.evaluate((el) => {
      const rect = el.getBoundingClientRect();
      const rows = Array.from(el.querySelectorAll("tbody tr")).map((r) => {
        const b = r.getBoundingClientRect();
        return { top: b.top, bottom: b.bottom, height: b.height };
      });
      return { top: rect.top, bottom: rect.bottom, height: rect.height, rows };
    });

    // Every row is either fully inside the window or fully outside it: no row
    // is cut mid-height by the bottom (or top) edge. Tolerance 1px for borders.
    for (const row of metrics.rows) {
      const fullyInside = row.top >= metrics.top - 1 && row.bottom <= metrics.bottom + 1;
      const fullyOutside = row.bottom <= metrics.top + 1 || row.top >= metrics.bottom - 1;
      expect(
        fullyInside || fullyOutside,
        `row at ${row.top}-${row.bottom} is cut by the window ${metrics.top}-${metrics.bottom}`,
      ).toBe(true);
    }
    // Rows have a uniform height (the window is an exact multiple of it).
    const heights = new Set(metrics.rows.map((r) => Math.round(r.height)));
    expect(heights.size).toBe(1);

    // Same contract on phone: the window is header 36px + exactly 7 rows of 48px.
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/dashboard");
    await waitForDemo(page, SERVICES);
    await waitForRows(page);
    const phone = await page.getByTestId("container-list-scroll").evaluate((el) => {
      const rect = el.getBoundingClientRect();
      const rows = Array.from(el.querySelectorAll("tbody tr")).map((r) => {
        const b = r.getBoundingClientRect();
        return { top: b.top, bottom: b.bottom };
      });
      return { top: rect.top, bottom: rect.bottom, rows };
    });
    for (const row of phone.rows) {
      const fullyInside = row.top >= phone.top - 1 && row.bottom <= phone.bottom + 1;
      const fullyOutside = row.bottom <= phone.top + 1 || row.top >= phone.bottom - 1;
      expect(fullyInside || fullyOutside, "phone: no row cut by the window edge").toBe(true);
    }
  });

  test("the list header stays in view while the list scrolls", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/dashboard");
    await waitForDemo(page, SERVICES);
    const scroll = page.getByTestId("container-list-scroll");
    await waitForRows(page);
    const result = await scroll.evaluate((el) => {
      // The test host may have few containers: a low window always scrolls.
      (el as HTMLElement).style.maxHeight = "132px";
      el.scrollTop = 96;
      const head = el.querySelector("th")!.getBoundingClientRect();
      return { scrolled: el.scrollTop, offset: head.top - el.getBoundingClientRect().top };
    });
    expect(result.scrolled, "the list really scrolled").toBe(96);
    expect(Math.abs(result.offset)).toBeLessThanOrEqual(1);
  });

  test("phone budget: page <= 2000px, first row inside the first 844px, stable height", async ({ page }) => {
    const settledHeight = () => page.evaluate(() => document.documentElement.scrollHeight);
    // The parts that arrive last (the host summary and two lazy chunks) are held
    // back, so the page is measured with their placeholders first.
    let release = () => {};
    const released = new Promise<void>((resolve) => (release = resolve));
    const held = new Set<string>();
    for (const part of ["**/assets/TimelineStrip-*.js", "**/assets/StatsChips-*.js", "**/api/hosts/*/summary"]) {
      await page.route(part, async (route) => {
        held.add(part);
        await released;
        await route.continue();
      });
    }
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/dashboard");
    const host = await waitForDemo(page, SERVICES);
    await expect(page.getByTestId("summary-tiles")).toBeVisible();

    await waitForRows(page);
    const firstRow = page.getByTestId("container-list-scroll").locator("tbody tr").first();
    const box = await firstRow.boundingBox();
    expect(box).not.toBeNull();
    expect(box!.y + box!.height, `first row must sit inside the first 844px, ends at ${box!.y + box!.height}`).toBeLessThanOrEqual(844);

    // The dashboard selects the newest container, and the demo services start at
    // the same time, so that is a different one on each run. Measure the tallest:
    // the command of "api" is a whole shell script.
    const api = demoByService(host, "api");
    await page.getByRole("row", { name: new RegExp(esc(api.name)) }).click();
    await expect(page.getByText(`${api.name} • ${host.id}`)).toBeVisible();

    // B4: wait for the page to finish loading before measuring. The dashboard
    // auto-selects the first container, and the Real-time Metrics card appears
    // when the first stats sample arrives (a second or two after the list);
    // measuring before that would test initial data loading, not layout
    // stability. The stability rule below still compares the settled page
    // over 10s, and the budget applies to the settled (taller) page.
    await expect(page.getByText("Real-time Metrics")).toBeVisible({ timeout: 15_000 });
    // B5: also wait for the selected container's detail sections (Mem Usage,
    // Networks, Ports …).
    await expect(page.getByText("Mem Usage")).toBeVisible({ timeout: 15_000 });

    // A placeholder has the height of what replaces it, on phone and desktop:
    // the page must not move under the reader when a late part arrives.
    await expect.poll(() => held.size, { message: "all three late parts must be held back" }).toBe(3);
    await expect(page.getByText("Disk Write")).toHaveCount(0);
    const withPlaceholders = { phone: await settledHeight(), desktop: 0 };
    await page.setViewportSize({ width: 1440, height: 900 });
    await expect(page.getByLabel("Filter by state")).toBeVisible();
    withPlaceholders.desktop = await settledHeight();
    release();
    await expect(page.getByText("Disk Write")).toBeVisible({ timeout: 15_000 });
    await expect(page.getByTestId("timeline-strip")).toBeVisible({ timeout: 15_000 });
    await expect(page.getByTestId("summary-cards")).toHaveAttribute("aria-busy", "false", { timeout: 15_000 });
    const loaded = { phone: 0, desktop: await settledHeight() };
    await page.setViewportSize({ width: 390, height: 844 });
    await expect(page.getByLabel("Filter by state")).toHaveCount(0);
    loaded.phone = await settledHeight();
    expect(loaded, "the late parts must not change the height of the page").toEqual(withPlaceholders);

    const height1 = await settledHeight();
    expect(height1, `phone page height ${height1}px must be <= 2000px`).toBeLessThanOrEqual(2000);

    // Rule: at 390px scrollHeight must not change over 10 seconds.
    await page.waitForTimeout(10000);
    const height2 = await settledHeight();
    expect(height2, `scrollHeight changed over 10s: ${height1} -> ${height2}`).toBe(height1);

    await expect
      .poll(async () => noHorizontalOverflow(page), { message: "no horizontal overflow at 390px" })
      .toBe(true);
  });

  test("geometry: no horizontal overflow at 768, 1024 and 1440", async ({ page }) => {
    for (const width of [768, 1024, 1440]) {
      await page.setViewportSize({ width, height: 900 });
      await page.goto("/dashboard");
      await waitForDemo(page, SERVICES);
      await expect
        .poll(async () => noHorizontalOverflow(page), { message: `no horizontal overflow at ${width}px` })
        .toBe(true);
    }
  });

  test("row actions menu: keyboard open, arrow navigation, escape; destructive keeps confirmation", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/dashboard");
    const host = await waitForDemo(page, SERVICES);
    const web = demoByService(host, "web");

    const button = page.getByTestId(`button-actions-${web.name}`);
    await expect(button).toBeVisible();
    // On a host with many containers the row sits below the list window's
    // fold. focus() would scroll the list, and the browser dispatches that
    // scroll event asynchronously — after Enter has already opened the menu,
    // whose close-on-scroll handler would then kill it. Scroll first and let
    // the event dispatch (two frames) before opening the menu. The keyboard
    // contract under test is unchanged; scrollIntoViewIfNeeded is the same
    // pattern events.spec.ts and phone.spec.ts already use.
    await button.scrollIntoViewIfNeeded();
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
    await button.focus();
    await page.keyboard.press("Enter");

    const menu = page.getByTestId(`menu-actions-${web.name}`);
    await expect(menu).toBeVisible();
    // First item focused on open.
    await expect(page.getByTestId(`button-pause-${web.name}`)).toBeFocused();
    // ArrowDown moves to the next item.
    await page.keyboard.press("ArrowDown");
    await expect(page.getByTestId(`button-restart-${web.name}`)).toBeFocused();
    // Escape closes and returns focus to the button.
    await page.keyboard.press("Escape");
    await expect(menu).toHaveCount(0);
    await expect(button).toBeFocused();

    // Destructive action keeps its confirmation dialog.
    await button.click();
    await expect(menu).toBeVisible();
    await page.getByTestId(`button-remove-${web.name}`).click();
    const dialog = page.getByRole("alertdialog");
    await expect(dialog).toBeVisible();
    await expect(dialog.getByText(new RegExp(esc(web.name)))).toBeVisible();
    // Cancel: never actually remove a demo container.
    await dialog.getByRole("button", { name: /cancel/i }).click();
    await expect(dialog).toHaveCount(0);
    await expect(page.getByRole("row", { name: new RegExp(esc(web.name)) })).toBeVisible();
  });

  test("C5: a blocked lazy chunk shows its own error state with Try again and never blanks the page", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });

    // Block the container-list chunk and prove the block took effect.
    let blocked = 0;
    await page.route("**/assets/ContainerTable-*.js", async (route) => {
      blocked++;
      await route.abort();
    });

    await page.goto("/dashboard");
    await waitForDemo(page, SERVICES);

    // The block took effect: at least one request for the chunk was aborted.
    // waitForDemo waits for the API, not for the page, so wait for the request.
    await expect.poll(() => blocked, { message: "the chunk request must actually be blocked" }).toBeGreaterThan(0);

    // The page still renders: title, summary cards, toolbar.
    await expect(page.getByRole("heading", { name: "Dashboard" })).toBeVisible();
    await expect(page.getByTestId("summary-cards")).toBeVisible();
    await expect(page.getByTestId("filter-toolbar")).toBeVisible();

    // The list part shows its own error state with Try again.
    const errorState = page.getByTestId("lazy-part-error");
    await expect(errorState).toBeVisible();
    await expect(errorState.getByText("The container list failed to load.")).toBeVisible();
    const retry = errorState.getByRole("button", { name: "Try again" });
    await expect(retry).toBeVisible();

    // Unblock and retry: the list loads without a page reload.
    await page.unroute("**/assets/ContainerTable-*.js");
    await retry.click();
    const host = await waitForDemo(page, SERVICES);
    await expect(page.getByRole("row", { name: new RegExp(esc(demoByService(host, "web").name)) })).toBeVisible();
    await expect(errorState).toHaveCount(0);
  });
});

test.describe("B7 list hint and history empty state", () => {
  test.use({ storageState: path.join(__dirname, ".auth", "admin.json") });

  test("the list hints how many rows are shown; the hint goes away at the end and when all rows fit", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/dashboard");
    await waitForDemo(page, SERVICES);
    await waitForRows(page);
    const scroll = page.getByTestId("container-list-scroll");
    const hint = page.getByTestId("container-list-hint");

    // Grow the window until every row fits: no hint.
    await scroll.evaluate((el) => {
      (el as HTMLElement).style.maxHeight = "2000px";
    });
    await expect(hint).toHaveCount(0);

    // Shrink the window to header (36px) + exactly 2 rows (56px each): the
    // hint appears and counts the visible rows. (Same window-shrinking trick
    // as the sticky-header test above; the row count varies by host, so only
    // the visible count is asserted.)
    await scroll.evaluate((el) => {
      (el as HTMLElement).style.maxHeight = "148px";
    });
    await expect(hint).toBeVisible();
    await expect(hint).toHaveText(/^2 of \d+ shown$/);

    // Scroll to the end of the list: the hint goes away.
    await scroll.evaluate((el) => {
      el.scrollTop = el.scrollHeight;
    });
    await expect(hint).toHaveCount(0);

    // The scroll window itself is unchanged by the hint: it still ends on an
    // exact row boundary (C4), proven by the C4 test above on the same build.
  });

  test("an empty history chart says why, with the time of the first hourly row", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    // Fixed API answers: no rows in the range, and a first row recorded earlier.
    await page.route(
      (url) => /\/metrics\/history$/.test(url.pathname),
      (route) => route.fulfill({ status: 200, contentType: "application/json", body: "[]" }),
    );
    await page.route(
      (url) => /\/metrics\/history\/first$/.test(url.pathname),
      (route) =>
        route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({ firstAggregatedAt: "2026-12-18T10:00:00.000Z" }),
        }),
    );
    await page.goto("/dashboard");
    await waitForDemo(page, SERVICES);
    await page.getByRole("button", { name: /Historical Metrics/i }).click();
    const empty = page.getByTestId("history-empty");
    await expect(empty).toBeVisible();
    await expect(empty).toContainText("No data in this range yet");
    await expect(empty).toContainText("first hourly row");
    await expect(empty).toContainText("2026");
  });

  test("a failed first-row lookup does not leave the empty chart on Checking", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.route(
      (url) => /\/metrics\/history$/.test(url.pathname),
      (route) => route.fulfill({ status: 200, contentType: "application/json", body: "[]" }),
    );
    await page.route(
      (url) => /\/metrics\/history\/first$/.test(url.pathname),
      (route) => route.fulfill({ status: 500, contentType: "application/json", body: JSON.stringify({ error: "planted" }) }),
    );
    await page.goto("/dashboard");
    await waitForDemo(page, SERVICES);
    await page.getByRole("button", { name: /Historical Metrics/i }).click();
    await expect(page.getByTestId("history-empty")).toContainText("Could not look up when records start");
  });

  test("a failed history load shows the error state with Try again, and retry recovers", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    let failHistory = true;
    await page.route(
      (url) => /\/metrics\/history$/.test(url.pathname),
      (route) =>
        failHistory
          ? route.fulfill({ status: 500, contentType: "application/json", body: JSON.stringify({ error: "planted" }) })
          : route.continue(),
    );
    await page.goto("/dashboard");
    await waitForDemo(page, SERVICES);
    await page.getByRole("button", { name: /Historical Metrics/i }).click();
    const errorState = page.getByTestId("history-error");
    await expect(errorState).toBeVisible();
    await expect(errorState).toContainText("Could not load historical metrics");
    // The block took effect: the planted 500 was actually served.
    failHistory = false;
    await page.getByRole("button", { name: "Try again" }).click();
    await expect(errorState).toHaveCount(0);
  });

  test("the history exports download as CSV and as JSON", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    // Rows for the chart, so the export buttons are there on a fresh stack; the
    // exports themselves are answered by the server.
    const hour = Math.floor(Date.now() / 3_600_000) * 3_600_000;
    await page.route(
      (url) => /\/metrics\/history$/.test(url.pathname),
      (route) =>
        route.fulfill({
          json: Array.from({ length: 12 }, (_, i) => ({
            aggregatedAt: new Date(hour - (11 - i) * 3_600_000).toISOString(),
            avgCpuPercent: "5", maxCpuPercent: "9", avgMemoryPercent: "20", maxMemoryPercent: "22",
            avgMemoryBytes: "1000", maxMemoryBytes: "2000",
            totalNetworkRx: "1", totalNetworkTx: "1", totalBlockRead: "1", totalBlockWrite: "1",
          })),
        }),
    );
    await page.goto("/dashboard");
    await waitForDemo(page, SERVICES);
    await page.getByRole("button", { name: /Historical Metrics/i }).click();
    for (const [format, start] of [["CSV", /^Timestamp,Avg CPU %/], ["JSON", /^\[/]] as const) {
      const download = page.waitForEvent("download");
      await page.getByRole("button", { name: format, exact: true }).click();
      const file = await download;
      expect(file.suggestedFilename()).toMatch(new RegExp(`^metrics-.*\\.${format.toLowerCase()}$`));
      expect(fs.readFileSync(await file.path(), "utf8")).toMatch(start);
    }
  });

  test("the time range selector stays usable when the history chart is empty", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    let requestedRange: string | null = null;
    await page.route(
      (url) => /\/metrics\/history$/.test(url.pathname),
      (route) => {
        requestedRange = new URL(route.request().url()).searchParams.get("days");
        return route.fulfill({ status: 200, contentType: "application/json", body: "[]" });
      },
    );
    await page.route(
      (url) => /\/metrics\/history\/first$/.test(url.pathname),
      (route) => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ firstAggregatedAt: null }) }),
    );
    await page.goto("/dashboard");
    await waitForDemo(page, SERVICES);
    await page.getByRole("button", { name: /Historical Metrics/i }).click();
    await expect(page.getByTestId("history-empty")).toBeVisible();
    // The gap: with an empty chart the selector used to disappear, so older
    // data could not be reached. It must stay visible and switch the range.
    const range = page.getByLabel("Time range");
    await expect(range).toBeVisible();
    await range.click();
    await page.getByRole("option", { name: "Last 90 days" }).click();
    await expect(page.getByTestId("history-empty")).toBeVisible();
    await expect.poll(() => requestedRange).toBe("90");
  });
});
