import path from "node:path";
import { fileURLToPath } from "node:url";
import { test, expect } from "@playwright/test";
import { demoByService, waitForDemo } from "./demo";

/**
 * B4/F2 container events against the demo workload:
 * - stop/start actions appear in the overview events list and update the row
 *   within 3s (event-driven refetch over the shared server stream),
 * - crash (die) events from the crash-looping container show up in the list,
 * - the selected container's events appear as marks on the performance
 *   timeline.
 * All waits are state-based; the 3s budget is measured from the confirm click.
 */

const __dirname = path.dirname(fileURLToPath(import.meta.url));
test.use({ storageState: path.join(__dirname, ".auth", "admin.json") });

const SERVICES = ["web", "api", "worker", "flaky", "migrate", "burner"];
const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

test.describe("container events (7.0)", () => {
  test("stop and start appear in the events list and the row within 3s", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/dashboard");
    const host = await waitForDemo(page, SERVICES);
    // web is the calm container: the busy burner's live CPU meter shifts the
    // row layout while the menu is open, which makes menu clicks unstable.
    const target = demoByService(host, "web");

    const card = page.getByTestId("events-card");
    await expect(card).toBeVisible();

    // The row menu closes on any scroll (intentional UX), and this row sorts
    // late in the list, outside the list scroll window: bring it into view
    // first and let the scroll settle, like a user scrolling to the row.
    const actionsButton = page.getByTestId(`button-actions-${target.name}`);
    await actionsButton.scrollIntoViewIfNeeded();
    await page.waitForTimeout(300);

    // Stop via the row menu; the destructive action keeps its confirmation.
    await actionsButton.click();
    await expect(page.getByTestId(`menu-actions-${target.name}`)).toBeVisible();
    await page.getByTestId(`button-stop-${target.name}`).click();
    const dialog = page.getByRole("alertdialog");
    await expect(dialog).toBeVisible();
    const stoppedAt = Date.now();
    await page.getByTestId("button-confirm-stop").click();

    // The event appears in the overview list within 3s of the action.
    const stopRow = card.getByTestId("event-row").filter({ hasText: target.name }).first();
    await expect(stopRow).toBeVisible({ timeout: 3_000 });
    expect(Date.now() - stoppedAt).toBeLessThan(3_000);
    await expect(stopRow).toContainText(/stop|die/);

    // The row state follows within 3s too (event-driven refetch, not polling).
    const row = page.getByRole("row", { name: new RegExp(esc(target.name)) });
    await expect(row).toContainText("exited", { timeout: 3_000 });

    // Start it again the same way; start is not destructive, so it runs
    // without a confirmation dialog. The start event arrives within 3s.
    await actionsButton.scrollIntoViewIfNeeded();
    await page.waitForTimeout(300);
    await actionsButton.click();
    await expect(page.getByTestId(`menu-actions-${target.name}`)).toBeVisible();
    const startedAt = Date.now();
    await page.getByTestId(`button-start-${target.name}`).click();
    const startRow = card.getByTestId("event-row").filter({ hasText: target.name }).first();
    await expect(startRow).toContainText("start", { timeout: 3_000 });
    expect(Date.now() - startedAt).toBeLessThan(3_000);
    // The row leaves "exited" within 3s. The pill then reads "starting" until
    // the container's healthcheck passes (web has a 5s interval), so assert
    // the exit state is gone rather than a specific running word.
    await expect(row).not.toContainText("exited", { timeout: 3_000 });
  });

  test("crash events from the crash-looping container appear in the list", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/dashboard");
    const host = await waitForDemo(page, SERVICES);
    const flaky = demoByService(host, "flaky");

    // The flaky container exits ~every 15s and Docker restarts it; its die
    // events must show up in the overview list (cycle + delivery margin).
    const card = page.getByTestId("events-card");
    const dieRow = card.getByTestId("event-row").filter({ hasText: flaky.name }).filter({ hasText: "die" }).first();
    await expect(dieRow).toBeVisible({ timeout: 25_000 });
  });

  test("the selected container's events mark the performance timeline", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/dashboard");
    const host = await waitForDemo(page, SERVICES);
    const burner = demoByService(host, "burner");

    // Select the container so the detail panel and its timeline open.
    await page.getByRole("row", { name: new RegExp(esc(burner.name)) }).click();
    const timeline = page.getByTestId("timeline-strip");
    await expect(timeline).toBeVisible({ timeout: 15_000 });
    // Marks are placed by time, so there are none before the second sample. It
    // comes 5 s after the first, plus the time Docker needs for its answer.
    await expect(page.getByText("Collecting samples")).toHaveCount(0, { timeout: 15_000 });

    // Restart it: the restart produces stop+start marks on the timeline.
    const restartButton = page.getByTestId(`button-actions-${burner.name}`);
    await restartButton.scrollIntoViewIfNeeded();
    await page.waitForTimeout(300);
    await restartButton.click();
    await page.getByTestId(`button-restart-${burner.name}`).click();
    await expect(page.getByRole("alertdialog")).toBeVisible();

    // The confirm dialog closes when the request is sent, not when Docker
    // finishes, and a mark from an earlier run can satisfy the assertion
    // below instantly — so wait until this restart has actually completed
    // server-side (the container's startedAt changes) before asserting
    // anything. Without this wait the test can end while its restart is
    // still in flight and the late stop/start clobbers the next test's
    // container state.
    const readStartedAt = () =>
      page.evaluate(
        async ({ hostId, id }) => {
          const res = await fetch(`/api/hosts/${encodeURIComponent(hostId)}/containers/${encodeURIComponent(id)}`);
          return (await res.json()).startedAt as string;
        },
        { hostId: host.id, id: burner.id },
      );
    const startedBefore = await readStartedAt();
    await page.getByTestId("button-confirm-restart").click();
    await expect.poll(readStartedAt, { timeout: 15_000 }).not.toBe(startedBefore);

    const mark = timeline.locator(`[title*="${burner.name}"]`).first();
    await expect(mark).toBeVisible({ timeout: 5_000 });

    // Every graph has the same marks, each at the place of its time.
    const graphs = await timeline.locator("[data-start]").evaluateAll((plots) =>
      plots.map((plot) => {
        const box = plot.getBoundingClientRect();
        const [start, end] = [Number(plot.getAttribute("data-start")), Number(plot.getAttribute("data-end"))];
        return Array.from(plot.querySelectorAll('[data-testid="timeline-mark"]'), (m) => ({
          time: Number(m.getAttribute("data-time")),
          off:
            m.getBoundingClientRect().left -
            (box.left + ((Number(m.getAttribute("data-time")) - start) / (end - start)) * box.width),
          inside: m.getBoundingClientRect().left >= box.left - 1 && m.getBoundingClientRect().left <= box.right + 1,
        }));
      }),
    );
    expect(graphs).toHaveLength(3);
    for (const marks of graphs) {
      expect(marks.map((m) => m.time)).toEqual(graphs[0].map((m) => m.time));
      expect(marks.length).toBeGreaterThan(0);
      for (const m of marks) {
        expect(Math.abs(m.off), "a mark is at its time").toBeLessThan(1.5);
        expect(m.inside, "a mark is inside its graph").toBe(true);
      }
    }
  });
});
