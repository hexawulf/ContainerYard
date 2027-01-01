import path from "node:path";
import { fileURLToPath } from "node:url";
import AxeBuilder from "@axe-core/playwright";
import { test, expect, type Page } from "@playwright/test";
import { containerId, installVisualMocks, type MockEvent, type VisualMockOptions } from "./visualMocks";

/**
 * 7.2 dashboard: what the numbers say, and where the cards are. All answers are
 * synthetic (visualMocks.ts), so a host with 5 or 13 containers, a cAdvisor-only
 * host and a digest as image are the same on every machine.
 *
 * The server counts requests per address and per account. These tests open the
 * page often, so they use the session of the suite and ask for each built file
 * once: the few requests without a login are left for the specs about them.
 */

const __dirname = path.dirname(fileURLToPath(import.meta.url));
test.use({ storageState: path.join(__dirname, ".auth", "admin.json") });

const built = new Map<string, { status: number; headers: Record<string, string>; body: Buffer }>();
test.beforeEach(async ({ page }) => {
  await page.route("**/assets/**", async (route) => {
    const url = route.request().url();
    if (!built.has(url)) {
      const answer = await route.fetch();
      if (!answer.ok()) return route.fulfill({ response: answer });
      built.set(url, { status: answer.status(), headers: answer.headers(), body: await answer.body() });
    }
    return route.fulfill(built.get(url)!);
  });
});

const rows = (page: Page) => page.getByTestId("container-list-scroll").locator("tbody tr");

async function open(page: Page, width: number, options: VisualMockOptions) {
  await installVisualMocks(page, options);
  await page.setViewportSize({ width, height: width < 500 ? 844 : 900 });
  await page.goto("/dashboard");
  await expect(rows(page)).toHaveCount(options.count ?? 12, { timeout: 15_000 });
}

test.describe("dashboard accuracy (7.2)", () => {
  test("memory is shown in bytes, with the share of the limit in a tooltip for mouse and keyboard", async ({
    page,
  }) => {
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
    await expect(
      page.getByTestId("summary-cards").getByText("Average CPU per container", { exact: true }),
    ).toBeVisible();
    await expect(page.getByRole("combobox", { name: "Host", exact: true })).toHaveText("Local Docker");
    const apple = await page.evaluate(() => /mac|iphone|ipad/i.test(navigator.platform));
    await expect(page.locator("kbd")).toHaveText(apple ? "⌘K" : "Ctrl K");
    // The search field is narrow from 1024px: both the key and the start of the text are there.
    for (const width of [640, 1024, 1279, 1440]) {
      await page.setViewportSize({ width, height: 900 });
      const [key, field] = [
        await page.locator("kbd").boundingBox(),
        await page.getByLabel("Search containers by name").boundingBox(),
      ];
      expect(key, `shortcut at ${width}px`).not.toBeNull();
      expect(key!.x - field!.x, `room for the text at ${width}px`).toBeGreaterThan(80);
      const cut = () =>
        page.getByTestId("filter-toolbar").evaluate((bar) => {
          const pen = document.createElement("canvas").getContext("2d")!;
          return Array.from(
            bar.querySelectorAll<HTMLElement>("input:not([aria-label^=Search]), [role=combobox]"),
            (el) => {
              const css = getComputedStyle(el);
              pen.font = `${css.fontWeight} ${css.fontSize} ${css.fontFamily}`;
              const icon = el.querySelector("svg")?.getBoundingClientRect().width ?? 0;
              const room =
                el.getBoundingClientRect().width -
                2 * parseFloat(css.borderLeftWidth) -
                parseFloat(css.paddingLeft) -
                parseFloat(css.paddingRight) -
                icon;
              // The longest word that each of them shows.
              const words =
                { "Filter by state": "Running", "Sort field": "Memory", "Sort direction": "Desc" }[
                  el.getAttribute("aria-label")!
                ] ?? el.getAttribute("placeholder")!;
              return { words, over: pen.measureText(words).width - room };
            },
          ).filter((c) => c.over > 0);
        });
      await expect.poll(cut, { message: `cut words at ${width}px` }).toEqual([]);
    }
    for (const shortcut of ["Control+k", "Meta+k"]) {
      await page.getByRole("heading", { name: "Dashboard" }).click();
      await page.keyboard.press(shortcut);
      await expect(page.getByLabel("Search containers by name")).toBeFocused();
      await page.getByLabel("Search containers by name").blur();
    }
  });
});

const box = async (page: Page, testId: string) => {
  const b = await page.getByTestId(testId).boundingBox();
  if (!b) throw new Error(`${testId} is not on the page`);
  return { left: b.x, right: b.x + b.width, top: b.y, bottom: b.y + b.height };
};
const near = (a: number, b: number, what: string) =>
  expect(Math.abs(a - b), `${what}: ${a} and ${b}`).toBeLessThanOrEqual(1);

const HOSTS: Array<[string, VisualMockOptions]> = [
  ["5 containers", { count: 5, samples: 4 }],
  ["13 containers", { count: 13, samples: 4 }],
  ["13 containers on a cAdvisor-only host", { count: 13, samples: 4, provider: "CADVISOR_ONLY" }],
];

test.describe("dashboard grid (7.2)", () => {
  for (const [name, options] of HOSTS) {
    for (const width of [1024, 1440, 2520]) {
      test(`${name} at ${width}px: the cards share their edges, and no row is cut`, async ({ page }) => {
        await open(page, width, options);
        await expect(page.getByTestId("timeline-strip")).toBeVisible();
        const cards = await page
          .getByTestId("summary-cards")
          .locator(".shadcn-card")
          .evaluateAll((all) =>
            all.map((c) => ({ left: c.getBoundingClientRect().left, right: c.getBoundingClientRect().right })),
          );
        expect(cards).toHaveLength(3);
        const measure = async () => {
          const [list, inspector, events] = [
            await box(page, "container-list-card"),
            await box(page, "container-inspector"),
            await box(page, "events-card"),
          ];
          near(list.left, cards[0].left, "list left = card 1 left");
          near(list.right, cards[1].right, "list right = card 2 right");
          near(inspector.left, cards[2].left, "inspector left = card 3 left");
          near(inspector.right, cards[2].right, "inspector right = card 3 right");
          near(list.top, inspector.top, "tops of row 2");
          near(list.bottom, inspector.bottom, "bottoms of row 2");
          near(events.left, cards[0].left, "events left = grid left");
          near(events.right, cards[2].right, "events right = grid right");
          expect(events.top, "events are below row 2").toBeGreaterThan(list.bottom);
        };
        await measure();

        const window = await page.getByTestId("container-list-scroll").evaluate((el) => {
          const w = el.getBoundingClientRect();
          return {
            rows: (el.clientHeight - el.querySelector("thead")!.getBoundingClientRect().height) / 56,
            height: el.querySelector("tbody tr")!.getBoundingClientRect().height,
            cut: Array.from(el.querySelectorAll("tbody tr"), (r) => r.getBoundingClientRect()).filter(
              (r) => r.top < w.bottom - 1 && r.bottom > w.bottom + 1,
            ).length,
          };
        });
        expect(window.height).toBe(56);
        expect(window.cut, "rows cut by the window").toBe(0);
        expect(Math.abs(window.rows - Math.round(window.rows)), `${window.rows} rows in the window`).toBeLessThan(0.05);
        expect(window.rows).toBeGreaterThanOrEqual(Math.min(options.count!, 9) - 0.05);
        const hint = page.getByTestId("container-list-hint");
        if (Math.round(window.rows) < options.count!) {
          await expect(hint).toHaveText(`${Math.round(window.rows)} of ${options.count} shown`);
          // The end of the list takes the hint away, and nothing else moves.
          await page.getByTestId("container-list-scroll").evaluate((el) => (el.scrollTop = el.scrollHeight));
          await expect(hint).toHaveCount(0);
          await measure();
        } else {
          await expect(hint).toHaveCount(0);
        }

        await page.getByRole("tab", { name: "Stacks" }).click();
        await expect(page.getByRole("button", { name: "Collapse shop" })).toBeVisible();
        await measure();
      });
    }
  }

  test("no horizontal overflow from 360 to 2520px, also with very long names", async ({ page }) => {
    await installVisualMocks(page, { count: 5, samples: 4 });
    const long = "a-very-long-name-".repeat(20);
    const container = {
      id: "f".repeat(64),
      hostId: "local",
      provider: "DOCKER",
      name: long,
      image: `registry.example.invalid/${long}@sha256:${"9".repeat(64)}`,
      state: "running",
      status: "Up",
      node: "local",
      createdAt: "2026-01-01T00:00:00Z",
      startedAt: "2026-01-01T00:00:00Z",
      labels: {},
      health: null,
      command: long,
      env: [],
      mounts: [],
      networks: [{ name: long, ipAddress: "192.0.2.1" }],
      ports: [{ privatePort: 1, publicPort: 2, protocol: "tcp" }],
    };
    await page.route("**/api/hosts/local/containers", (route) => route.fulfill({ json: [container] }));
    await page.route(`**/api/hosts/local/containers/${container.id}`, (route) => route.fulfill({ json: container }));
    await page.goto("/dashboard");
    for (const width of [360, 390, 768, 1024, 1440, 2520]) {
      await page.setViewportSize({ width, height: 900 });
      await expect(page.getByTestId("container-inspector").getByRole("heading", { level: 2 })).toBeVisible();
      const over = () =>
        page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      await expect.poll(over, { message: `overflow at ${width}px` }).toBeLessThanOrEqual(0);
    }
  });

  test("one column below 1024px, in the order summary, list, inspector, events", async ({ page }) => {
    for (const width of [390, 768]) {
      await open(page, width, { count: 5, samples: 4 });
      const parts = [
        await box(page, width < 640 ? "summary-tiles" : "summary-cards"),
        await box(page, "container-list-card"),
        await box(page, "container-inspector"),
        await box(page, "events-card"),
      ];
      for (let i = 1; i < parts.length; i++) {
        near(parts[i].left, parts[0].left, `left edge at ${width}px`);
        near(parts[i].right, parts[0].right, `right edge at ${width}px`);
        expect(parts[i].top).toBeGreaterThan(parts[i - 1].bottom);
      }
    }
  });
});

test.describe("container inspector (7.2)", () => {
  test("each value is there once: rates and totals, limit, networks and ports", async ({ page }) => {
    await page.clock.install({ time: new Date("2026-01-15T12:00:00Z") });
    await open(page, 1440, { count: 5, samples: 4 });
    const inspector = page.getByTestId("container-inspector");
    // One sample has no line yet: the values are there, and the graphs say why they are empty.
    await expect(inspector.getByText("Collecting samples")).toBeVisible();
    await expect(inspector.getByText("Click a point to open its logs"), "there is no point yet").toHaveCount(0);
    await expect(page.getByTestId("timeline-value-mem")).toHaveText("128 MB");
    const collecting = await box(page, "timeline-strip");
    await page.clock.runFor(5000);
    await expect(page.getByTestId("timeline-cpu")).toBeVisible();
    await expect(inspector.getByText("Collecting samples")).toHaveCount(0);
    const drawn = await box(page, "timeline-strip");
    near(drawn.bottom - drawn.top, collecting.bottom - collecting.top, "height of the graphs");

    await expect(inspector.getByRole("heading", { name: "web-frontend" })).toBeVisible();
    await expect(inspector.getByText("running", { exact: true })).toHaveCount(1);
    await expect(inspector.getByText("Started 2 hours ago")).toBeVisible();
    await expect(inspector.getByText("Click a point to open its logs")).toBeVisible();
    for (const [label, value] of [
      ["Network in", /B\/s.*5\.\d MB total/],
      ["Network out", /4\.0 KB\/s.*1\.0 MB total/],
      ["Disk read", /0 B\/s.*1\.0 MB total/],
      ["Disk write", /8\.0 KB\/s.*2\.0 MB total/],
      ["Memory limit", /1\.0 GB/],
      ["Networks", /app-net/],
      ["Ports", /18080 → 8080\/tcp/],
    ] as const) {
      await expect(
        inspector
          .locator("dl > div")
          .filter({ has: page.getByText(label, { exact: true }) })
          .locator("dd"),
      ).toHaveText(value);
    }
    await expect(inspector.getByText("128 MB")).toHaveCount(1);
  });

  test("a digest is short to see, and complete to copy and to hear", async ({ page, context }) => {
    await context.grantPermissions(["clipboard-read", "clipboard-write"]);
    await open(page, 1440, { count: 13, samples: 4 });
    await page.getByRole("row", { name: /search-index/ }).click();
    const image = page.getByTestId("container-image");
    const full = `example/search@sha256:${"9".repeat(64)}`;
    await expect(image.locator("[aria-hidden]").first()).toHaveText(`example/search@sha256:${"9".repeat(12)}…`);
    await expect(image.locator(".sr-only").first()).toHaveText(full);
    await image.getByRole("button", { name: "Copy image name" }).click();
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(full);
  });

  test("a stopped container says so, at the height of the graphs", async ({ page }) => {
    await open(page, 1440, { samples: 4 });
    const graphs = await box(page, "timeline-strip");
    await page.getByRole("row", { name: /backup-job/ }).click();
    await expect(page.getByTestId("timeline-not-running")).toHaveText("Not running");
    const stopped = await box(page, "timeline-not-running");
    near(stopped.bottom - stopped.top, graphs.bottom - graphs.top, "height");
    await expect(page.getByText("Click a point to open its logs")).toHaveCount(0);
    // Its newest sample is all zeros: the row does not show them as values.
    await expect(
      page
        .getByRole("row", { name: /backup-job/ })
        .locator("td")
        .filter({ hasText: /^—$/ }),
      "networks, ports, CPU and memory",
    ).toHaveCount(4);
    await expect(page.getByRole("row", { name: /backup-job/ })).not.toContainText(/0\.0%|0 B/);
  });

  test("the page asks the server no more often than before", async ({ page }) => {
    await page.clock.install({ time: new Date("2026-01-15T12:00:00Z") });
    const asked: Record<string, number> = {};
    await open(page, 1440, { count: 5, samples: 4 });
    page.on("request", (r) => {
      const p = new URL(r.url()).pathname.replace(/[0-9a-f]{64}/, ":id");
      if (p.startsWith("/api/")) asked[p] = (asked[p] ?? 0) + 1;
    });
    for (let i = 0; i < 12; i++) {
      await page.clock.runFor(5000);
      await page.evaluate(() => new Promise((done) => queueMicrotask(() => done(null))));
    }
    // Measured on 7.1.2 in the same way (polling, because the mocked stream never opens): 38 per minute.
    expect(
      Object.values(asked).reduce((a, b) => a + b, 0),
      JSON.stringify(asked),
    ).toBeLessThanOrEqual(38);
  });

  for (const theme of ["light", "dark"]) {
    test(`axe finds nothing and the console stays empty (${theme})`, async ({ page }) => {
      const errors: string[] = [];
      page.on("pageerror", (e) => errors.push(e.message));
      page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
      await page.addInitScript((t) => localStorage.setItem("containeryard-theme", t), theme);
      await page.emulateMedia({ reducedMotion: "reduce" });
      for (const width of [390, 1024, 1440]) {
        await open(page, width, { count: 13, samples: 4 });
        await expect(page.getByTestId("timeline-strip")).toBeVisible();
        const found = await new AxeBuilder({ page })
          .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"])
          .analyze();
        expect(
          found.violations.map((v) => `${v.id}: ${v.nodes[0].html}`),
          `${theme} ${width}px`,
        ).toEqual([]);
      }
      expect(errors).toEqual([]);
    });
  }
});

test.describe("recent events (7.2)", () => {
  test.use({ timezoneId: "UTC" });
  const NOW = new Date("2026-01-15T12:00:00Z");
  const at = (minute: number, second = 0) => new Date(NOW.getTime() - minute * 60_000 + second * 1000).toISOString();
  const event = (
    id: number,
    key: string,
    action: string,
    createdAt: string,
    attributes = {},
    containerName = "web-frontend",
  ): MockEvent => ({
    id,
    containerId: containerId(key),
    containerName,
    action,
    attributes,
    createdAt,
  });
  const recreate = [
    event(17, "a", "health_status: healthy", at(5, 8)),
    event(16, "a", "start", at(5, 3)),
    event(15, "l", "destroy", at(5, 2)),
    event(14, "l", "die", at(5, 2), { exitCode: "0" }),
    event(13, "l", "stop", at(5, 1)),
    event(12, "l", "kill", at(5, 1), { signal: "15" }),
    event(11, "a", "create", at(5), {}, `${containerId("l").slice(0, 12)}_web-frontend`),
  ];
  const crash = event(20, "k", "die", at(1), { exitCode: "137" }, "ml-trainer");

  test("a group opens with the mouse and the keyboard, and a failure stays a row", async ({ page }) => {
    await page.clock.install({ time: NOW });
    await open(page, 1440, { count: 5, samples: 4, events: [crash, ...recreate] });
    const card = page.getByTestId("events-card");
    await expect(card.getByTestId("event-row")).toHaveCount(1);
    await expect(card.getByTestId("event-row")).toHaveText(/11:59:00.*die.*ml-trainer.*exit 137/);
    const group = card.getByTestId("event-group").getByRole("button", { name: /web-frontend recreated/ });
    await expect(group).toContainText("healthy, 8 s");
    await expect(group).toHaveAttribute("aria-expanded", "false");
    await group.click();
    await expect(group).toHaveAttribute("aria-expanded", "true");
    await expect(card.getByTestId("event-row")).toHaveCount(8);
    await page.keyboard.press("Enter");
    await expect(card.getByTestId("event-row")).toHaveCount(1);
    await page.keyboard.press("Space");
    await expect(card.getByTestId("event-row")).toHaveCount(8);
    const found = await new AxeBuilder({ page }).include("[data-testid=events-card]").analyze();
    expect(found.violations.map((v) => v.id)).toEqual([]);
  });

  test("a group from before midnight has room for the dates of its first events", async ({ page }) => {
    // The container was created at 23:59:58, and it is healthy at 00:00:06.
    await page.clock.install({ time: new Date("2026-01-15T00:05:00Z") });
    const moved = recreate.map((e) => ({
      ...e,
      createdAt: new Date(
        Date.parse(e.createdAt) - Date.parse(at(5)) + Date.parse("2026-01-14T23:59:58Z"),
      ).toISOString(),
    }));
    await open(page, 1440, { count: 5, samples: 4, events: moved });
    await page.getByTestId("event-group").getByRole("button").click();
    await expect(page.getByTestId("event-row").first()).toContainText(/^00:00:06/);
    await expect(page.getByTestId("event-row").last()).toContainText(/^Jan 14 23:59:58/);
    const heights = await page
      .getByTestId("event-row")
      .evaluateAll((all) => all.map((r) => Math.round(r.getBoundingClientRect().height)));
    expect(new Set(heights).size, `heights of the rows: ${heights}`).toBe(1);
  });

  test("8 rows at most, and a date for events that are not from today", async ({ page }) => {
    await page.clock.install({ time: NOW });
    const events = Array.from({ length: 20 }, (_, i) =>
      event(40 - i, "a", "restart", at(i < 7 ? i : 60 * 24 * (i - 5))),
    );
    await open(page, 1440, { count: 5, samples: 4, events });
    const shown = page.getByTestId("event-row");
    await expect(shown).toHaveCount(8);
    await expect(shown.first()).toContainText(/^12:00:00/);
    await expect(shown.nth(7)).toContainText(/^Jan 13 12:00:00/);
  });

  test("on phone the card keeps its height: with events, without, and with an open group", async ({ page }) => {
    const height = async () => {
      const b = await box(page, "events-card");
      return Math.round(b.bottom - b.top);
    };
    await page.clock.install({ time: NOW });
    await open(page, 390, { count: 5, samples: 4, events: [crash, ...recreate] });
    const group = page.getByTestId("event-group").getByRole("button");
    await expect(group).toBeVisible();
    const closed = await height();
    await group.click();
    await expect(page.getByTestId("event-row")).toHaveCount(8);
    expect(await height()).toBe(closed);
    await page.getByTestId("event-row").last().scrollIntoViewIfNeeded();
    await expect(page.getByTestId("event-row").last()).toBeInViewport();

    await page.route("**/api/hosts/local/events?**", (route) => route.fulfill({ json: [] }));
    await page.reload();
    await expect(page.getByTestId("events-empty")).toBeVisible();
    expect(await height()).toBe(closed);
  });

  test("a viewer sees the same rows as an admin: how a container ended is not hidden", async ({ page }) => {
    await page.clock.install({ time: NOW });
    // As the server answers a viewer: names, images and labels are hidden, plain exit codes and signals are not.
    const shown = /^(exitCode|signal)$/;
    const forViewer = [crash, ...recreate].map((e) => ({
      ...e,
      attributes: {
        ...Object.fromEntries(Object.entries(e.attributes).map(([k, v]) => [k, shown.test(k) ? v : "[hidden]"])),
        name: "[hidden]",
      },
    }));
    await open(page, 1440, { count: 5, samples: 4, events: forViewer });
    await expect(page.getByTestId("event-group")).toHaveCount(1);
    await expect(page.getByTestId("event-row")).toHaveCount(1);
    await expect(page.getByTestId("event-row")).toContainText(/exit [1-9]/);
    await expect(page.getByTestId("events-card")).not.toContainText("hidden");
  });

  test("an exit code that is hidden is no failure, and nothing is grouped", async ({ page }) => {
    await page.clock.install({ time: NOW });
    const hidden = [crash, ...recreate].map((e) => ({
      ...e,
      attributes: Object.fromEntries(Object.keys(e.attributes).map((k) => [k, "[hidden]"])),
    }));
    await open(page, 1440, { count: 5, samples: 4, events: hidden });
    await expect(page.getByTestId("event-row")).toHaveCount(8);
    await expect(page.getByTestId("events-card")).not.toContainText(/exit|hidden/);
  });

  test("a stack of eight services that was recreated is eight rows after a reload", async ({ page }) => {
    await page.clock.install({ time: NOW });
    // Compose creates all new containers first, so their "create" events are the oldest.
    const id = (n: number, kind: string) => `${kind}${n}`.padEnd(64, "0");
    const services = Array.from({ length: 8 }, (_, n) => n);
    const of = (
      n: number,
      kind: string,
      action: string,
      second: number,
      attributes = {},
      name = `shop-${n}`,
    ): MockEvent => ({
      id: 0,
      containerId: id(n, kind),
      containerName: name,
      action,
      attributes,
      createdAt: at(5, second),
    });
    const events = [
      ...services.map((n) => of(n, "a", "create", 0, {}, `${id(n, "b").slice(0, 12)}_shop-${n}`)),
      ...services.flatMap((n) => [
        of(n, "b", "kill", 1, { signal: "15" }),
        of(n, "b", "stop", 2),
        of(n, "b", "die", 2, { exitCode: "0" }),
        of(n, "b", "destroy", 2),
        of(n, "a", "start", 3),
        of(n, "a", "health_status: healthy", 8),
      ]),
    ]
      .map((e, i) => ({ ...e, id: i + 1 }))
      .reverse();
    await open(page, 1440, { count: 5, samples: 4, events });
    await expect(page.getByTestId("event-group")).toHaveCount(8);
    await expect(page.getByTestId("event-row")).toHaveCount(0);
  });

  test("nothing is said about events before the host is known", async ({ page }) => {
    let answer = () => {};
    const held = new Promise<void>((resolve) => (answer = resolve));
    await installVisualMocks(page, { count: 5, samples: 4, events: [] });
    await page.route("**/api/hosts", async (route) => {
      await held;
      await route.fallback();
    });
    await page.goto("/dashboard");
    await expect(page.getByTestId("events-card")).toBeVisible();
    await expect(page.getByTestId("events-card")).not.toContainText(/No container events|does not report/);
    answer();
    await expect(page.getByTestId("events-empty")).toHaveText("No container events yet.");
  });

  test("events of other containers cost no requests in the Stacks view, and the list is new when it is shown again", async ({
    page,
  }) => {
    let send = () => {};
    const sent = new Promise<void>((resolve) => (send = resolve));
    let streams = 0;
    await installVisualMocks(page, { count: 5, samples: 4 });
    await page.route("**/events/stream", async (route) => {
      if (streams++ > 0) return new Promise<void>(() => {});
      await sent;
      const frames = [1, 2, 3].map(
        (n) =>
          `event: event\ndata: ${JSON.stringify({ ...event(100 + n, "b", "restart", at(0), {}, "api-gateway"), hostId: "local" })}\n\n`,
      );
      await route.fulfill({
        contentType: "text/event-stream",
        body: `event: connection\ndata: {"connected":true}\n\n${frames.join("")}`,
      });
    });
    await page.goto("/dashboard");
    await expect(rows(page)).toHaveCount(5, { timeout: 15_000 });
    await page.getByRole("tab", { name: "Stacks" }).click();
    await expect(page.getByRole("button", { name: "Collapse shop" })).toBeVisible();
    let lists = 0;
    let details = 0;
    page.on("request", (r) => new URL(r.url()).pathname.endsWith("/containers") && lists++);
    page.on("request", (r) => /\/containers\/[0-9a-f]{64}$/.test(r.url()) && details++);
    send();
    await expect(page.getByTestId("event-row").filter({ hasText: "api-gateway" })).toHaveCount(4);
    await page.waitForTimeout(1500); // longer than the pause before a refetch
    expect(lists, "requests for a list that nobody sees").toBe(0);
    expect(details, "requests about a container that had no event").toBe(0);
    await page.getByRole("tab", { name: "Containers" }).click();
    await expect.poll(() => lists).toBeGreaterThanOrEqual(1);
  });

  /** The Stacks view with web-frontend selected. `send` gives the page its live events; `again` ends the stream and opens the next one. */
  async function stacksWithStream(page: Page, provider: VisualMockOptions["provider"] = "DOCKER") {
    let send = (_actions: string[]) => {};
    const sent = new Promise<string[]>((resolve) => (send = resolve));
    let again = () => {};
    const reopened = new Promise<void>((resolve) => (again = resolve));
    let streams = 0;
    await installVisualMocks(page, { count: 5, samples: 4, provider });
    const connected = `event: connection\ndata: {"connected":true}\n\n`;
    await page.route("**/events/stream", async (route) => {
      const n = streams++;
      if (n > 1) return new Promise<void>(() => {});
      if (n === 1) {
        await reopened;
        return route.fulfill({ contentType: "text/event-stream", body: connected });
      }
      const frames = (await sent).map(
        (action, i) =>
          `event: event\ndata: ${JSON.stringify({ ...event(200 + i, "a", action, at(0), {}, "web-frontend"), hostId: "local" })}\n\n`,
      );
      return route.fulfill({ contentType: "text/event-stream", body: connected + frames.join("") });
    });
    await page.goto("/dashboard");
    await expect(rows(page)).toHaveCount(5, { timeout: 15_000 });
    await page.getByRole("row", { name: /web-frontend/ }).click();
    const inspector = page.getByTestId("container-inspector");
    await expect(inspector.getByText("running", { exact: true })).toBeVisible();
    await page.getByRole("tab", { name: "Stacks" }).click();
    await expect(page.getByRole("button", { name: "Collapse shop" })).toBeVisible();
    // From here on the server says that the container ended, with the health that Docker gives it then.
    const path = `/api/hosts/local/containers/${containerId("a")}`;
    const detail = await page.evaluate(async (url) => (await (await fetch(url)).json()) as object, path);
    await page.route(`**${path}`, (route) =>
      route.fulfill({ json: { ...detail, state: "exited", health: "unhealthy" } }),
    );
    const asked: string[] = [];
    page.on("request", (r) => {
      const found = /\/containers(\/[0-9a-f]{64})?$/.exec(new URL(r.url()).pathname);
      if (found)
        asked.push(
          found[1] === undefined ? "list" : found[1] === `/${containerId("a")}` ? "detail" : "detail of another",
        );
    });
    return { send, again, inspector, asked };
  }

  test("the inspector follows its container in the Stacks view, for one request per burst", async ({ page }) => {
    const { send, inspector, asked } = await stacksWithStream(page);
    send(["kill", "die", "stop"]);
    await expect(inspector.getByText("exited", { exact: true })).toBeVisible();
    await page.waitForTimeout(1000); // longer than the pause before a refetch
    expect(asked).toEqual(["detail"]);
  });

  for (const [provider, actions] of [
    ["DOCKER", ["kill", "die", "destroy"]],
    ["CADVISOR_ONLY", ["stop"]],
  ] as const)
    test(`when its container is removed in the Stacks view, the inspector shows another one (${provider})`, async ({
      page,
    }) => {
      const { send, inspector, asked } = await stacksWithStream(page, provider);
      let list: { id: string }[] = await page.evaluate(
        async () => (await (await fetch("/api/hosts/local/containers")).json()) as { id: string }[],
      );
      list = list.filter((c) => c.id !== containerId("a"));
      await page.route("**/api/hosts/local/containers", (route) => route.fulfill({ json: list }));
      await page.route(`**/api/hosts/local/containers/${containerId("a")}`, (route) =>
        route.fulfill({ status: 404, json: { error: "Not found" } }),
      );
      asked.length = 0;
      send([...actions]);
      await expect(inspector.getByRole("heading", { name: "web-frontend" })).toHaveCount(0);
      await expect(inspector.getByRole("heading")).toHaveCount(1);
      await page.waitForTimeout(1000);
      expect(asked).toEqual(["list", "detail of another"]);
    });

  test("a container of a cAdvisor host that restarts stays selected in the Stacks view", async ({ page }) => {
    const { send, inspector, asked } = await stacksWithStream(page, "CADVISOR_ONLY");
    send(["stop", "start"]);
    await expect.poll(() => asked).toEqual(["detail"]);
    await expect(inspector.getByRole("heading", { name: "web-frontend" })).toBeVisible();
  });

  test("after a lost connection the Stacks view asks once what it may have missed", async ({ page }) => {
    const { send, again, inspector, asked } = await stacksWithStream(page);
    send([]);
    await page.waitForTimeout(1000);
    expect(asked).toEqual([]);
    await expect(inspector.getByText("running", { exact: true })).toBeVisible();
    again();
    await expect(inspector.getByText("exited", { exact: true })).toBeVisible();
    expect(asked.sort()).toEqual(["detail", "list"]);
  });

  test("the events stay when the Stacks view is open", async ({ page }) => {
    await page.clock.install({ time: NOW });
    await open(page, 1440, { count: 5, samples: 4, events: [crash, ...recreate] });
    await expect(page.getByTestId("event-row")).toHaveCount(1);
    await page.getByRole("tab", { name: "Stacks" }).click();
    await expect(page.getByRole("button", { name: "Collapse shop" })).toBeVisible();
    await expect(page.getByTestId("event-row")).toHaveCount(1);
    await expect(page.getByTestId("events-empty")).toHaveCount(0);
  });

  test("without events the card is one line, and a host that has none says so", async ({ page }) => {
    await open(page, 1440, { count: 5, samples: 4, events: [] });
    await expect(page.getByTestId("events-empty")).toHaveText("No container events yet.");
    const line = await box(page, "events-card");
    expect(line.bottom - line.top).toBeLessThanOrEqual(60);
    await expect(page.getByTestId("events-limits")).toHaveCount(0);
    await open(page, 1440, { count: 5, samples: 4, provider: "CADVISOR_ONLY", noEvents: true });
    await expect(page.getByTestId("events-empty")).toHaveText("This host does not report container events.");
    await expect(page.getByTestId("events-limits")).toHaveCount(0);
  });

  test("a cAdvisor-only host shows its events and says what they lack", async ({ page }) => {
    const events = [
      event(3, "a", "start", at(0), {}, "web-frontend"),
      event(2, "a", "stop", at(5), {}, "web-frontend"),
      event(1, "a", "oom", at(6), {}, "web-frontend"),
    ];
    const heights: number[] = [];
    for (const [width, list] of [
      [1440, events],
      [390, events],
      [390, []],
    ] as const) {
      await open(page, width, { count: 5, samples: 4, provider: "CADVISOR_ONLY", events: [...list] });
      await expect(page.getByTestId("event-row")).toHaveText(list.map((e) => new RegExp(`${e.action}.*web-frontend$`)));
      await expect(page.getByTestId("events-limits")).toHaveText(
        "cAdvisor reports start, stop and out of memory, but no exit codes or health changes.",
      );
      const card = await box(page, "events-card");
      if (width === 390) heights.push(card.bottom - card.top);
    }
    expect(heights[0], "the first event does not move the page").toBe(heights[1]);
  });
});
