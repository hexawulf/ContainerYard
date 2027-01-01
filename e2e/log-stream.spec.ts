import net from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { test, expect } from "@playwright/test";
import { demoByService, waitForDemo } from "./demo";

/**
 * B3/F3 log viewer contract:
 * - ANSI colour codes render as classes, never raw escapes or HTML.
 * - Severity filter narrows lines client-side.
 * - JSON lines open into a pretty view.
 * - A cut stream reconnects with a visible state and resumes without
 *   doubled lines (the test proves the block took effect).
 * - Large tails stay virtualized: the DOM holds only the visible window.
 */

const __dirname = path.dirname(fileURLToPath(import.meta.url));
test.use({ storageState: path.join(__dirname, ".auth", "admin.json") });

const SERVICES = ["web", "api", "worker", "flaky", "migrate", "burner"];

/** A TCP proxy on a free port of 127.0.0.1 that can be cut and restored. */
async function startProxy(target: URL) {
  const open = new Set<net.Socket>();
  let isCut = false;
  let refused = 0;
  const server = net.createServer((client) => {
    if (isCut) {
      refused += 1;
      client.destroy();
      return;
    }
    const upstream = net.connect(Number(target.port), target.hostname);
    for (const [a, b] of [
      [client, upstream],
      [upstream, client],
    ]) {
      open.add(a);
      a.pipe(b);
      a.on("error", () => b.destroy());
      a.on("close", () => {
        open.delete(a);
        b.destroy();
      });
    }
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as net.AddressInfo;
  const cut = () => {
    isCut = true;
    const count = open.size;
    for (const s of open) s.destroy();
    return count;
  };
  return {
    url: `http://127.0.0.1:${port}`,
    cut,
    restore: () => {
      isCut = false;
    },
    refused: () => refused,
    close: () => {
      cut();
      return new Promise((resolve) => server.close(resolve));
    },
  };
}

async function openApiLogs(page: import("@playwright/test").Page) {
  await page.goto("/dashboard");
  const host = await waitForDemo(page, SERVICES);
  const api = demoByService(host, "api");
  await page.getByLabel(`View logs for ${api.name}`).click();
  const drawer = page.getByRole("dialog");
  await expect(drawer).toBeVisible();
  await expect(drawer.getByTestId("log-line").first()).toBeVisible({ timeout: 15000 });
  return { drawer, api, host };
}

test.describe("log viewer (7.0)", () => {
  test("ANSI codes become classes; no raw escapes or HTML from the log", async ({ page }) => {
    const { drawer } = await openApiLogs(page);

    // The demo api prints '\033[33mWARN\033[0m cache miss …' every 5s.
    const warnLine = drawer.getByTestId("log-line").filter({ hasText: "cache miss" }).first();
    await expect(warnLine).toBeVisible({ timeout: 20000 });

    // No raw escape bytes or bracket codes anywhere in the rendered lines.
    const texts = await drawer.getByTestId("log-line").allInnerTexts();
    for (const t of texts) {
      expect(t).not.toContain("\u001b");
      expect(t).not.toMatch(/\[3[0-9]m/);
    }
    // The WARN word renders inside a span carrying the warn colour class.
    const warnSpan = warnLine.locator("span.log-warn").first();
    await expect(warnSpan).toBeVisible();
    await expect(warnSpan).toHaveText(/WARN/);
    // The class must take effect: the WARN word's computed colour differs
    // from a plain line's, in the theme the test runs in.
    const plainLine = drawer.getByTestId("log-line").filter({ hasText: "request served" }).first();
    const warnColor = await warnSpan.evaluate((el) => getComputedStyle(el).color);
    const plainColor = await plainLine.evaluate((el) => getComputedStyle(el).color);
    expect(warnColor).not.toBe(plainColor);
  });

  test("severity filter narrows the lines client-side", async ({ page }) => {
    const { drawer } = await openApiLogs(page);
    await expect(drawer.getByTestId("log-line").filter({ hasText: "cache miss" }).first()).toBeVisible({
      timeout: 20000,
    });

    await drawer.getByLabel("Filter by severity").click();
    await page.getByRole("option", { name: "Error+" }).click();

    // WARN lines disappear, ERROR lines stay.
    await expect(drawer.getByTestId("log-line").filter({ hasText: "cache miss" })).toHaveCount(0);
    const errorLine = drawer.getByTestId("log-line").filter({ hasText: "upstream timeout" }).first();
    await expect(errorLine).toBeVisible({ timeout: 20000 });

    // Back to All restores the WARN lines.
    await drawer.getByLabel("Filter by severity").click();
    await page.getByRole("option", { name: "All" }).click();
    await expect(drawer.getByTestId("log-line").filter({ hasText: "cache miss" }).first()).toBeVisible({
      timeout: 20000,
    });

    // Info+ sees the lowercase level=info lines (logrus format): proof that
    // severity detection is case-insensitive, not just uppercase keywords.
    await drawer.getByLabel("Filter by severity").click();
    await page.getByRole("option", { name: "Info+" }).click();
    await expect(drawer.getByTestId("log-line").filter({ hasText: "request served" }).first()).toBeVisible({
      timeout: 20000,
    });
  });

  test("JSON lines open into a pretty view", async ({ page }) => {
    const { drawer } = await openApiLogs(page);
    const jsonLine = drawer.getByTestId("log-line").filter({ hasText: '"json line"' }).first();
    await expect(jsonLine).toBeVisible({ timeout: 25000 });

    const toggle = jsonLine.getByRole("button", { name: "Expand JSON line" });
    await expect(toggle).toBeVisible();
    await toggle.click();
    const pretty = jsonLine.locator("pre");
    await expect(pretty).toBeVisible();
    await expect(pretty).toContainText('"msg": "json line"');
    // Collapse again.
    await jsonLine.getByRole("button", { name: "Collapse JSON line" }).click();
    await expect(jsonLine.locator("pre")).toHaveCount(0);
  });

  test("a cut connection shows its state, then the tail resumes without doubled lines", async ({
    browser,
    baseURL,
  }) => {
    // The page runs behind a proxy of this test. Cutting it drops the open
    // stream and refuses every request, like a restart of the server does.
    const proxy = await startProxy(new URL(baseURL!));
    const context = await browser.newContext({
      baseURL: proxy.url,
      storageState: path.join(__dirname, ".auth", "admin.json"),
    });
    try {
      const page = await context.newPage();
      const { drawer } = await openApiLogs(page);
      const state = drawer.getByTestId("stream-state");
      const lines = () => drawer.getByTestId("log-line").allInnerTexts();
      await drawer.getByRole("button", { name: "Go Live" }).click();
      await expect(state).toContainText("Live", { timeout: 15000 });
      await expect.poll(async () => (await lines()).length, { timeout: 15000 }).toBeGreaterThan(0);

      expect(proxy.cut(), "open connections dropped").toBeGreaterThan(0);
      await expect(state).toContainText("Reconnecting", { timeout: 5000 });
      // Several attempts must fail before the server is back.
      await expect.poll(() => proxy.refused(), { timeout: 15000 }).toBeGreaterThan(3);
      const last = (await lines()).at(-1);
      proxy.restore();
      await expect(state).toContainText("Live", { timeout: 40000 });

      // New lines arrive, and no line is there twice: Docker lines carry a
      // timestamp, so a repeated block would give exact duplicates.
      await expect.poll(async () => (await lines()).at(-1), { timeout: 20000 }).not.toBe(last);
      const texts = await lines();
      expect(new Set(texts).size).toBe(texts.length);
    } finally {
      await context.close();
      await proxy.close();
    }
  });

  test("large tails stay virtualized: the DOM holds only the visible window", async ({ page }) => {
    const { drawer, api, host } = await openApiLogs(page);

    // Ask the server for the biggest tail and count the real line total.
    const total = await page.evaluate(
      async ({ hostId, containerId }) => {
        const res = await fetch(
          `/api/hosts/${encodeURIComponent(hostId)}/containers/${encodeURIComponent(containerId)}/logs?tail=5000&since=0s&stdout=true&stderr=true&follow=false`,
          { credentials: "include" },
        );
        const data = await res.json();
        return data.mode === "docker" && data.content ? data.content.split("\n").filter(Boolean).length : 0;
      },
      { hostId: host.id, containerId: api.id },
    );

    // Select the 5000-line tail in the drawer.
    await drawer.getByLabel("Tail").click();
    await page.getByRole("option", { name: "5000 lines" }).click();
    await expect(drawer.getByTestId("log-line").first()).toBeVisible({ timeout: 15000 });
    await page.waitForTimeout(1500);

    const domRows = await drawer.getByTestId("log-line").count();
    // Virtualization: the DOM holds only the visible window plus overscan,
    // never the whole buffer.
    expect(domRows).toBeLessThan(150);
    if (total > 150) {
      expect(domRows).toBeLessThan(total);
    }
    // Scrolling to the bottom renders the last lines.
    await drawer.getByTestId("logs-scroll-container").evaluate((el) => {
      el.scrollTop = el.scrollHeight;
    });
    await expect
      .poll(async () => {
        const texts = await drawer.getByTestId("log-line").allInnerTexts();
        return texts.some((t) => t.includes("request served") || t.includes("cache miss") || t.includes("upstream"));
      })
      .toBe(true);
  });
});
