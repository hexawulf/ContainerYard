import path from "node:path";
import { fileURLToPath } from "node:url";
import { test, expect, type Page, type Locator } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { openRowMenu } from "./demo";

/**
 * The public demo at /demo: the real dashboard with made-up data, no login,
 * no server behind it. These tests pin the demo contract: pages answer,
 * nothing leaves the page (no /api, no foreign origin, no cookie, no change
 * to the real app's storage), actions work in the tab and reset on reload,
 * streams stay bounded over many page changes and an hour on the clock, and
 * the demo answers have the same fields and types as the real API.
 *
 * Every signed-out page load costs ~31 of the 1,000 anonymous requests the
 * suite shares per 15 minutes, so the spec loads each demo page as few times
 * as possible and does several checks per load.
 */

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ADMIN = path.join(__dirname, ".auth", "admin.json");
const BASE = process.env.BASE_URL ?? "http://127.0.0.1:5109";

const AA_TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"];
const NO_ANIMATION_CSS =
  "*, *::before, *::after { animation-duration: 0s !important; animation-delay: 0s !important; transition-duration: 0s !important; transition-delay: 0s !important; }";

// [route, wait-for]
const DEMO_PAGES: Array<[string, (page: Page) => Locator]> = [
  ["/demo/dashboard", (page) => page.getByText("shop-api-1", { exact: true }).first()],
  ["/demo/alerts", (page) => page.getByTestId("alerts-page")],
  ["/demo/system", (page) => page.getByTestId("system-page")],
  ["/demo/hosts/local/logs", (page) => page.getByText("Nginx Access Log").first()],
];

type Stats = {
  streams: { opened: number; closed: number; openNow: number; maxConcurrent: number };
  answers: { answers: number };
};
const statsOf = (page: Page) => page.evaluate(() => (window as unknown as { __cyDemoStats: Stats }).__cyDemoStats);

/** JS chunk urls requested by the first /demo load (filled by the pages test). */
let collectedDemoJs: string[] = [];

function watchNetwork(page: Page, wrong: string[]) {
  page.on("request", (r) => {
    const u = new URL(r.url());
    if (u.protocol === "data:" || u.protocol === "blob:") return;
    if (u.pathname.startsWith("/api") || u.origin !== new URL(BASE).origin) wrong.push(`${r.method()} ${r.url()}`);
  });
}

async function openDemo(page: Page, route = "/demo") {
  const wrong: string[] = [];
  watchNetwork(page, wrong);
  await page.goto(route);
  await expect(page.getByTestId("demo-banner")).toBeVisible();
  return wrong;
}

async function scan(page: Page, label: string) {
  await page.addStyleTag({ content: NO_ANIMATION_CSS });
  await page.evaluate(() => document.fonts.ready);
  const results = await new AxeBuilder({ page }).withTags(AA_TAGS).analyze();
  const violations = results.violations.map((v) => `${v.id}: ${v.help}`);
  expect(violations, `${label} — axe violations:\n${violations.join("\n")}`).toEqual([]);
}

test.describe("demo pages, banner, a11y and network", () => {
  test("every demo page loads with the banner, passes axe, and nothing leaves the page", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    page.on("request", (r) => {
      // Only the demo's own chunks count: shared static files (theme-init.js,
      // the entry chunk) are loaded by every page by design.
      if (r.url().endsWith(".js") && /\/assets\/demo-/.test(new URL(r.url()).pathname)) collectedDemoJs.push(r.url());
    });
    for (const [route, ready] of DEMO_PAGES) {
      const wrong = await openDemo(page, route);
      await expect(ready(page)).toBeVisible({ timeout: 15000 });
      // banner text and links on every page
      const banner = page.getByTestId("demo-banner");
      await expect(banner).toContainText("Demo with made-up data. Changes stay in this tab and reset on reload.");
      await expect(banner.getByRole("link", { name: "Install" })).toHaveAttribute(
        "href",
        /github\.com\/hexawulf\/ContainerYard/,
      );
      await expect(banner.getByRole("link", { name: "Sign in" })).toHaveAttribute("href", "/login");
      await scan(page, `${route} light 1440`);
      expect(wrong, `no request may leave the page on ${route}`).toEqual([]);
      // counts are counts: the seeded host has eight containers
      if (route === "/demo/system") {
        await expect(page.getByTestId("disk-table").locator("tr", { hasText: "Containers" })).toContainText("8");
        await expect(page.getByTestId("disk-table")).not.toContainText(/\d{6}/);
      }
      // the prometheus alert fires and can be acknowledged on the alerts page
      if (route === "/demo/alerts") {
        await expect(page.getByText(/Prometheus unhealthy/).first()).toBeVisible({ timeout: 15000 });
        const ack = page.getByRole("button", { name: /acknowledge/i }).first();
        await ack.click();
        await expect(page.getByText(/acknowledged/i).first()).toBeVisible({ timeout: 10000 });
      }
    }
    // a host log opens and can be followed (still on the host logs page)
    const errors: string[] = [];
    page.on("console", (m) => {
      if (m.type() === "error") errors.push(m.text());
    });
    await page.getByRole("button", { name: "View Logs" }).first().click();
    const dialog = page.getByRole("dialog");
    await expect(dialog.getByText(/GET .* HTTP/).first()).toBeVisible({ timeout: 10000 });
    await dialog.getByRole("button", { name: "Paused" }).click();
    await expect(dialog.getByRole("button", { name: "Live" })).toBeVisible();
    await expect(dialog.getByText(/GET .* HTTP/).first()).toBeVisible({ timeout: 10000 });
    await expect(dialog.getByTestId("stream-state")).toHaveCount(0);
    expect(errors).toEqual([]);
    await page.keyboard.press("Escape");
    // the banner is one line at 1440 px and at most two at 390 px
    const lines = () =>
      page.evaluate(() => {
        const el = document.querySelector('[data-testid="demo-banner"] p')!;
        return Math.round(el.getBoundingClientRect().height / parseFloat(getComputedStyle(el).lineHeight));
      });
    expect(await lines()).toBe(1);
    await page.setViewportSize({ width: 390, height: 844 });
    expect(await lines()).toBeLessThanOrEqual(2);
  });

  test("the demo chunks are not loaded by normal pages (request list)", async ({ browser }) => {
    // signed-in loads do not count against the anonymous budget; the demo's
    // chunk list was collected on the first /demo load of the pages test
    const ctx = await browser.newContext({ baseURL: BASE, storageState: ADMIN });
    const page = await ctx.newPage();
    const normalJs = new Set<string>();
    page.on("request", (r) => {
      if (r.url().endsWith(".js")) normalJs.add(r.url());
    });
    await page.goto("/");
    await expect(page.getByRole("heading", { name: /self-hosted container management/i }).first()).toBeVisible({
      timeout: 20000,
    });
    await page.goto("/dashboard");
    await expect(page.getByTestId("container-list-scroll").locator("tbody tr").first()).toBeVisible({ timeout: 20000 });
    await page.waitForLoadState("networkidle");
    await ctx.close();

    // Assert over every demo chunk the /demo pages requested: any of them
    // appearing in the normal pages' request list is a leak.
    expect(collectedDemoJs.length, "the demo loaded its own chunk(s) on /demo pages").toBeGreaterThan(0);
    for (const u of collectedDemoJs) {
      expect(normalJs.has(u), `normal pages must not load the demo chunk ${u}`).toBe(false);
    }
  });
});

test.describe("demo actions and stream limits (§5)", () => {
  test("stop shop-db-1: row, cards and events agree; reload brings it back", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    const wrong = await openDemo(page);
    await expect(page.getByText("shop-db-1", { exact: true }).first()).toBeVisible();
    await expect(page.getByText(/7 of 8 containers running/)).toBeVisible();

    const row = page.locator("tr", { hasText: "shop-db-1" }).first();
    await row.click();
    await expect(page.getByTestId("timeline-strip")).toBeVisible();
    await openRowMenu(page, "shop-db-1");
    await page.getByTestId("button-stop-shop-db-1").click({ force: true });
    const confirm = page.getByTestId("button-confirm-stop");
    if (await confirm.count()) await confirm.click();

    await expect(row).toContainText("exited");
    await expect(page.getByText(/6 of 8 containers running/)).toBeVisible({ timeout: 15000 });
    // The graphs go when a container stops, and one that ended long ago has none.
    await expect(page.getByTestId("timeline-not-running")).toBeVisible({ timeout: 15000 });
    await page.locator("tr", { hasText: "shop-migrate-1" }).first().click();
    await expect(
      page.getByTestId("container-inspector").getByRole("heading", { name: "shop-migrate-1", exact: true }),
    ).toBeVisible();
    await page.waitForTimeout(6000); // the first samples have arrived
    await expect(page.getByTestId("timeline-not-running")).toBeVisible();
    await expect(page.getByTestId("timeline-strip")).toHaveCount(0);
    // Back to a running one: the next step needs that nothing selects shop-migrate-1.
    await page.locator("tr", { hasText: "shop-web-1" }).first().click();
    await expect(page.getByTestId("timeline-strip")).toBeVisible();

    // §5.5 second half, on the same page: remove the exited shop-migrate-1
    // while nothing selects it; after the confirmed remove the focus must land
    // in the main region, never on the body (the trigger's row is gone).
    const migrateRow = page.locator("tr", { hasText: "shop-migrate-1" }).first();
    await openRowMenu(page, "shop-migrate-1");
    await page.getByTestId("button-remove-shop-migrate-1").click({ force: true });
    const removeConfirm = page.getByTestId("button-confirm-remove");
    await expect(removeConfirm).toBeVisible({ timeout: 10000 });
    await removeConfirm.click();
    await expect(page.getByTestId("dialog-confirm-remove")).toHaveCount(0, { timeout: 10000 });
    await expect(migrateRow).toHaveCount(0, { timeout: 15000 });
    await expect
      .poll(() => page.evaluate(() => document.activeElement?.tagName ?? ""), { timeout: 5000 })
      .not.toBe("BODY");
    const inMain = await page.evaluate(
      () => document.activeElement instanceof HTMLElement && !!document.activeElement.closest("#main-content"),
    );
    expect(inMain, "focus after the confirmed remove is inside #main-content").toBe(true);
    expect(wrong).toEqual([]);

    await page.reload();
    await expect(page.getByText("shop-db-1", { exact: true }).first()).toBeVisible({ timeout: 15000 });
    await expect(page.locator("tr", { hasText: "shop-db-1" }).first()).toContainText("running");
    await expect(page.getByText("shop-migrate-1", { exact: true }).first()).toBeVisible({ timeout: 15000 });
  });

  test("drawer, keyboard and thirty page changes: lines flow, focus returns, streams stay bounded", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await openDemo(page);
    await expect(page.getByText("shop-api-1", { exact: true }).first()).toBeVisible({ timeout: 15000 });

    // keyboard: skip link first, banner links focusable, drawer opens and
    // Escape closes it with focus back on the button that opened it
    await page.keyboard.press("Tab");
    await expect(page.getByRole("link", { name: "Skip to content" })).toBeFocused();
    const install = page.getByTestId("demo-banner").getByRole("link", { name: "Install" });
    await install.focus();
    await expect(install).toBeFocused();
    const logBtn = page.getByLabel("View logs for shop-api-1").first();
    await logBtn.focus();
    await page.keyboard.press("Enter");
    await expect(page.getByTestId("log-line").first()).toBeVisible({ timeout: 15000 });
    // live tail adds lines
    await page.getByRole("button", { name: /go live/i }).click();
    // The list only draws what is visible, so count with the badge: 100 lines
    // of history at once, then new ones.
    const received = async () => Number(/Live · (\d+)/.exec(await page.getByText(/Live · \d+ lines/).innerText())?.[1]);
    await expect.poll(received).toBeGreaterThanOrEqual(100);
    const before = await received();
    await expect.poll(received, { timeout: 10000 }).toBeGreaterThan(before);
    const newest = await page.getByTestId("log-line").last().innerText();
    expect(
      Math.abs(Date.now() - Date.parse(/\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d/.exec(newest)![0] + "Z")),
      `the tail shows the present: ${newest}`,
    ).toBeLessThan(60_000);
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("log-line")).toHaveCount(0);
    await expect(logBtn).toBeFocused({ timeout: 10000 });

    // the NAS has no logs here: its graphs do not offer to open them
    const hostSelect = page.getByRole("combobox", { name: "Host", exact: true });
    await expect(page.getByText("Click a point to open its logs")).toBeVisible();
    await hostSelect.click();
    await page.getByRole("option", { name: /NAS/ }).click();
    await expect(page.getByRole("img", { name: /^CPU:/ })).toBeVisible({ timeout: 10000 });
    await expect(page.getByTestId("timeline-strip")).toBeVisible();
    await expect(page.getByText("Click a point to open its logs")).toHaveCount(0);
    await hostSelect.click();
    await page.getByRole("option", { name: /Web server/ }).click();
    await expect(page.getByRole("button", { name: /^CPU .*Open the logs/ })).toBeVisible({ timeout: 10000 });

    // the metrics export is not JSON and still downloads
    await page.getByRole("button", { name: /Historical Metrics/i }).click();
    const download = page.waitForEvent("download");
    await page.getByRole("button", { name: "CSV", exact: true }).click();
    expect((await download).suggestedFilename()).toMatch(/^metrics-.*\.csv$/);

    // §5.2: thirty in-app page changes keep at most one log and one event stream
    for (let i = 0; i < 15; i++) {
      await page.getByTestId("button-open-alerts").click();
      await expect(page.getByTestId("alerts-page")).toBeVisible({ timeout: 10000 });
      await page.getByTestId("button-open-dashboard").click();
      await expect(page.getByText("shop-api-1", { exact: true }).first()).toBeVisible({ timeout: 10000 });
    }
    await page.getByRole("button", { name: "Host Logs" }).click();
    await expect(page.getByText("Nginx Access Log").first()).toBeVisible({ timeout: 10000 });
    await page.getByRole("link", { name: /back to dashboard/i }).click();
    await expect(page.getByText("shop-api-1", { exact: true }).first()).toBeVisible({ timeout: 10000 });
    await page.getByTestId("link-system").click();
    await expect(page.getByTestId("system-page")).toBeVisible({ timeout: 10000 });

    const stats = await statsOf(page);
    expect(
      stats.streams.maxConcurrent,
      `at most one log and one event stream at a time (saw ${stats.streams.maxConcurrent})`,
    ).toBeLessThanOrEqual(2);
    await page.getByTestId("button-open-alerts").click();
    await expect(page.getByTestId("alerts-page")).toBeVisible({ timeout: 10000 });
    await page.waitForTimeout(300);
    expect((await statsOf(page)).streams.openNow, "no stream stays open after leaving the page").toBe(0);
  });

  test("§5.1/§5.10 an hour on the Playwright clock, far timezone, midnight, storage blocked: values move, buffers bounded", async ({
    page,
  }) => {
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));
    page.on("console", (m) => {
      if (m.type() === "error") errors.push(m.text());
    });
    // midnight during the visit, a timezone far from UTC (UTC+14), and
    // storage blocked — all on one page load
    await page.clock.install({ time: Date.parse("2026-12-31T23:58:00.000Z") });
    await page.addInitScript(() => {
      Object.defineProperty(Date.prototype, "getTimezoneOffset", { value: () => -840 });
      Object.defineProperty(window, "localStorage", {
        get() {
          throw new DOMException("blocked", "SecurityError");
        },
      });
    });
    await openDemo(page);
    await expect(page.getByText("shop-api-1", { exact: true }).first()).toBeVisible({ timeout: 15000 });
    const text = () => page.evaluate(() => document.body.innerText.slice(0, 4000));
    const t0 = await text();
    for (let i = 0; i < 12; i++) {
      await page.clock.fastForward(5 * 60 * 1000);
      await page.waitForTimeout(50);
    }
    expect(await text(), "values keep moving over the hour").not.toEqual(t0);
    // the log buffer stays bounded (MAX_LOG_BUFFER_LINES = 2000)
    await page.getByLabel("View logs for shop-api-1").first().click();
    await expect(page.getByTestId("log-line").first()).toBeVisible({ timeout: 15000 });
    await page.clock.fastForward(30 * 60 * 1000);
    await page.waitForTimeout(200);
    const lines = await page.getByTestId("log-line").count();
    expect(lines).toBeLessThanOrEqual(2000, `log buffer stays bounded (saw ${lines})`);
    expect(errors).toEqual([]);
  });

  test("two demo tabs do not influence each other", async ({ browser }) => {
    // signed-in context so the two loads do not use the anonymous budget; the
    // demo answers from memory either way (§5.9 covers the signed-out case)
    const ctx = await browser.newContext({ baseURL: BASE, storageState: ADMIN });
    const a = await ctx.newPage();
    const b = await ctx.newPage();
    await a.goto("/demo");
    await b.goto("/demo");
    await expect(a.getByText("shop-db-1", { exact: true }).first()).toBeVisible({ timeout: 15000 });
    await expect(b.getByText("shop-db-1", { exact: true }).first()).toBeVisible({ timeout: 15000 });
    const rowA = a.locator("tr", { hasText: "shop-db-1" }).first();
    await openRowMenu(a, "shop-db-1");
    await a.getByTestId("button-stop-shop-db-1").click({ force: true });
    const confirm = a.getByTestId("button-confirm-stop");
    if (await confirm.count()) await confirm.click();
    await expect(rowA).toContainText("exited", { timeout: 15000 });
    await expect(b.locator("tr", { hasText: "shop-db-1" }).first()).toContainText("running");
    await ctx.close();
  });

  test("§5.9 a demo tab next to a signed-in tab: the real app is untouched", async ({ browser }) => {
    const ctx = await browser.newContext({ baseURL: BASE, storageState: ADMIN });
    const signedIn = await ctx.newPage();
    await signedIn.goto("/dashboard");
    await expect(signedIn.getByTestId("container-list-scroll").locator("tbody tr").first()).toBeVisible({
      timeout: 20000,
    });
    await signedIn.getByPlaceholder("Search name…").fill("cy-test");
    await signedIn.waitForTimeout(300);
    const storedBefore = await signedIn.evaluate(() => localStorage.getItem("cy.containerFilters"));
    const keysBefore = await signedIn.evaluate(() => Object.keys(localStorage));

    const demo = await ctx.newPage();
    const wrong: string[] = [];
    watchNetwork(demo, wrong);
    await demo.goto("/demo");
    await expect(demo.getByText("shop-api-1", { exact: true }).first()).toBeVisible({ timeout: 15000 });
    await expect(demo.getByTestId("demo-banner")).toBeVisible();
    // the demo did not touch the real app's keys; any key it added is cy.demo.*
    const keysAfter = await demo.evaluate(() => Object.keys(localStorage));
    const added = keysAfter.filter((k) => !keysBefore.includes(k));
    expect(
      added.every((k) => k.startsWith("cy.demo.")),
      `demo added only cy.demo.* keys, saw ${added.join(",")}`,
    ).toBe(true);
    expect(await demo.evaluate(() => localStorage.getItem("cy.containerFilters"))).toEqual(storedBefore);
    expect(wrong).toEqual([]);

    // back to the real dashboard: still signed in, same filter
    await signedIn.goto("/dashboard");
    await expect(signedIn.getByTestId("container-list-scroll").locator("tbody tr").first()).toBeVisible({
      timeout: 20000,
    });
    expect(await signedIn.evaluate(() => localStorage.getItem("cy.containerFilters"))).toEqual(storedBefore);
    await expect(signedIn.getByPlaceholder("Search name…")).toHaveValue("cy-test");
    await ctx.close();
  });
});

test.describe("demo contract: same fields and types as the real API", () => {
  test.use({ storageState: ADMIN });

  /**
   * Fields the real answer may leave out (listed by name, with the reason):
   * optional or nullable fields that are simply absent in some answers.
   */
  const MAY_BE_ABSENT: Record<string, string> = {
    health: "ContainerSummary.health is optional; null when there is no healthcheck",
    startedAt: "ContainerSummary.startedAt is optional; null when not running",
    composeProject: "ContainerSummary.composeProject is optional; null for standalone containers",
    dozzleUrl: "HostSummary.dozzleUrl is optional; absent without a Dozzle link",
    memLimitBytes: "NormalizedStats.memLimitBytes is optional",
    attributes: "HostEventItem.attributes is null for most Docker events",
    description: "alert rule descriptions are null when unset",
    containerFilter: "alert rule containerFilter is null for all-container rules",
    acknowledgedAt: "alert history acknowledgedAt is null until acknowledged",
    acknowledgedBy: "alert history acknowledgedBy is null until acknowledged",
    resolvedAt: "alert history resolvedAt is null while firing",
    note: "bookmark note is null when unset",
    filters: "bookmark filters is null when unset",
    detail: "audit detail is null for most entries",
    ip: "audit ip is null for entries without a request",
    hostId: "audit/alert hostId is null for non-host actions",
    totalNetworkRx: "history rows may omit the IO totals on old data",
    totalNetworkTx: "history rows may omit the IO totals on old data",
    totalBlockRead: "history rows may omit the IO totals on old data",
    totalBlockWrite: "history rows may omit the IO totals on old data",
    active: "DiskUsageEntry.active is null when Docker does not say",
    uniqueSize: "DanglingImage.uniqueSize is null when Docker does not say",
    path: "host log sources without a file have no path",
    hint: "host log sources may have a hint instead of a path",
    size: "host log sources may omit size",
    mtime: "host log sources may omit mtime",
    message: "host log list message is present only when empty",
    nextBefore: "audit nextBefore is null when there are no entries",
    authMethod: "SessionUser.authMethod is optional",
  };

  function typeOf(v: unknown): string {
    if (v === null) return "null";
    if (Array.isArray(v)) return "array";
    return typeof v;
  }

  /**
   * Free-form maps whose keys are data, not schema: label sets and the
   * per-container stats keyed by container id. For those only the shape of
   * the values is compared, not the key sets.
   */
  const MAP_FIELDS = new Set(["labels", "byContainer", "attributes"]);

  /**
   * One value that stands for the same field of several rows. Docker lists the
   * containers in the order they were created, so the first row can be a stopped
   * one without an address: a field only counts as null when it is null in every row.
   */
  function merged(values: unknown[]): unknown {
    const set = values.filter((v) => v !== null && v !== undefined);
    if (set.length === 0) return null;
    if (set.every(Array.isArray)) return set.flat();
    if (!set.every((v) => typeOf(v) === "object")) return set[0];
    const rows = set as Array<Record<string, unknown>>;
    const keys = new Set(rows.flatMap((row) => Object.keys(row)));
    return Object.fromEntries([...keys].map((k) => [k, merged(rows.map((row) => row[k]))]));
  }

  function compare(real: unknown, demo: unknown, path: string, errors: string[]) {
    const seg = path.split(".").pop()!;
    if (real === null || demo === null) {
      // nullable fields (listed in MAY_BE_ABSENT) may be null on either side
      if (real !== demo && !(seg in MAY_BE_ABSENT)) {
        errors.push(`${path}: real=${typeOf(real)} demo=${typeOf(demo)}`);
      }
      return;
    }
    if (Array.isArray(real)) {
      if (!Array.isArray(demo)) {
        errors.push(`${path}: real is array, demo is ${typeOf(demo)}`);
        return;
      }
      if (real.length && demo.length) compare(merged(real), merged(demo), `${path}[]`, errors);
      return;
    }
    if (typeOf(real) !== typeOf(demo)) {
      if (demo === undefined && seg in MAY_BE_ABSENT) return;
      errors.push(
        `${path}: real ${typeOf(real)} (${JSON.stringify(real)?.slice(0, 40)}), demo ${typeOf(demo)} (${JSON.stringify(demo)?.slice(0, 40)})`,
      );
      return;
    }
    if (typeOf(real) === "object") {
      const r = real as Record<string, unknown>;
      const d = demo as Record<string, unknown>;
      if (MAP_FIELDS.has(seg)) {
        const rv = Object.values(r);
        const dv = Object.values(d);
        if (rv.length && dv.length) compare(rv[0], dv[0], `${path}{*}`, errors);
        return;
      }
      for (const k of Object.keys(r)) compare(r[k], d[k], `${path}.${k}`, errors);
      for (const k of Object.keys(d)) {
        if (!(k in r) && !(k in MAY_BE_ABSENT))
          errors.push(`${path}.${k}: only in demo answer (${JSON.stringify(d[k])?.slice(0, 40)})`);
      }
    }
  }

  test("every GET endpoint of the test stack and of the demo agrees on fields and types", async ({ page, browser }) => {
    // real answers, signed in (signed-in requests do not use the anonymous budget)
    await page.goto("/dashboard");
    await expect(page.getByTestId("container-list-scroll").locator("tbody tr").first()).toBeVisible({ timeout: 20000 });
    const hostIds = await page.evaluate(async () => {
      const hosts = (await (await fetch("/api/hosts")).json()) as Array<{ id: string; provider: string }>;
      const docker = hosts.find((h) => h.provider === "DOCKER")!.id;
      const list = (await (await fetch(`/api/hosts/${docker}/containers`)).json()) as Array<{
        id: string;
        state: string;
      }>;
      return {
        docker,
        cad: hosts.find((h) => h.provider === "CADVISOR_ONLY")!.id,
        container: list.find((c) => c.state === "running")!.id,
      };
    });
    // Host ids differ between the test stack and the demo (local/edge-01 vs
    // local/nas); the contract is about fields and types, so each side uses
    // its own ids.
    const endpointsFor = (dockerId: string, cadId: string, containerId: string) => [
      "/api/hosts",
      `/api/hosts/${encodeURIComponent(dockerId)}/containers`,
      `/api/hosts/${encodeURIComponent(dockerId)}/containers/${encodeURIComponent(containerId)}/stats`,
      `/api/hosts/${encodeURIComponent(dockerId)}/summary`,
      `/api/hosts/${encodeURIComponent(dockerId)}/stacks`,
      `/api/hosts/${encodeURIComponent(cadId)}/containers`,
      `/api/hosts/${encodeURIComponent(dockerId)}/events?limit=5`,
      `/api/hosts/${encodeURIComponent(dockerId)}/logs`,
      `/api/hosts/${encodeURIComponent(dockerId)}/disk`,
      `/api/hosts/${encodeURIComponent(dockerId)}/images/dangling`,
      "/api/alerts/rules",
      "/api/alerts/channels",
      "/api/alerts/history",
      "/api/audit",
      "/api/bookmarks",
      "/api/saved-searches",
      "/api/users",
      "/api/auth/me",
      "/api/health",
    ];
    const realEndpoints = endpointsFor(hostIds.docker, hostIds.cad, hostIds.container);
    const real: Record<string, unknown> = {};
    for (const ep of realEndpoints) {
      real[ep] = await page.evaluate(async (url) => {
        const res = await fetch(url);
        if (!res.ok) return { __status: res.status };
        return res.json();
      }, ep);
    }

    // The demo answers, through its transport and not the network. Still signed
    // in, so this page load does not use the anonymous budget either.
    await page.goto("/demo");
    await expect(page.getByText("shop-db-1", { exact: true }).first()).toBeVisible({ timeout: 15000 });
    const demoContainer = await page.evaluate(async () => {
      const r = await (window as unknown as { __cyDemoFetch: (u: string) => Promise<{ json: unknown }> }).__cyDemoFetch(
        "/api/hosts/local/containers",
      );
      return (r.json as Array<{ id: string; state: string }>).find((c) => c.state === "running")!.id;
    });
    const demoEndpoints = endpointsFor("local", "nas", demoContainer);
    const demo: Record<string, unknown> = {};
    for (const ep of demoEndpoints) {
      demo[ep] = await page.evaluate(async (url) => {
        const r = await (
          window as unknown as { __cyDemoFetch: (u: string) => Promise<{ status: number; json: unknown }> }
        ).__cyDemoFetch(url);
        return r.status >= 400 ? { __status: r.status } : r.json;
      }, ep);
    }

    const errors: string[] = [];
    for (let i = 0; i < realEndpoints.length; i++) {
      const ep = realEndpoints[i];
      const r = real[ep] as { __status?: number };
      const d = demo[demoEndpoints[i]] as { __status?: number };
      if (r.__status) {
        // The real answer is not available here (e.g. the cAdvisor host of
        // the test stack is unreachable from the app container).
        continue;
      }
      if (d.__status) {
        // The demo deliberately answers an error where the real API has data
        // the demo does not have (the nas host, the user list): 501/403.
        if (d.__status === 403 || d.__status === 501) continue;
        errors.push(`${ep}: demo status ${d.__status}`);
        continue;
      }
      compare(r, d, ep, errors);
    }
    expect(
      errors,
      `contract mismatches (fields the real answer may leave out are listed in MAY_BE_ABSENT):\n${errors.join("\n")}`,
    ).toEqual([]);
  });
});
