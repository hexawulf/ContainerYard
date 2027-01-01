import path from "node:path";
import { fileURLToPath } from "node:url";
import { test, expect, type Page } from "@playwright/test";

/**
 * The System page: disk usage, image clean-up and activity.
 *
 * The server under test talks to the Docker of the machine it runs on, so the
 * clean-up request never leaves the browser here: every test that can click
 * "Remove" answers it itself. The removal is tested against a fake Docker
 * engine in server/tests/unit/disk-route.test.ts.
 */

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const auth = (name: string) => path.join(__dirname, ".auth", `${name}.json`);
const id = (c: string) => `sha256:${c.repeat(64)}`;
const day = (n: number) => new Date(Date.now() - n * 86_400_000).toISOString();

const IMAGES = [
  { id: id("a"), createdAt: day(40), size: 640_000_000, uniqueSize: 310_000_000 },
  { id: id("b"), createdAt: day(3), size: 120_000_000, uniqueSize: 20_000_000 },
];

/** Answers the image endpoints in the browser and records what the page asks for. */
async function mockImages(page: Page, results: Array<{ id: string; outcome: string; reason?: string }>) {
  const state = { images: IMAGES, posted: [] as unknown[] };
  await page.route(/\/api\/hosts\/[^/]+\/images\/dangling$/, (route) =>
    route.fulfill({ json: { total: state.images.length, images: state.images } }),
  );
  await page.route(/\/api\/hosts\/[^/]+\/images\/cleanup$/, (route) => {
    state.posted.push(route.request().postDataJSON());
    state.images = state.images.filter((i) => !results.some((r) => r.id === i.id && r.outcome === "removed"));
    return route.fulfill({ json: { results } });
  });
  return state;
}

test.describe("System page as ADMIN", () => {
  test.use({ storageState: auth("admin") });

  test("opens from the dashboard and shows the real disk usage, loaded once", async ({ page }) => {
    let diskRequests = 0;
    page.on("request", (r) => {
      if (/\/api\/hosts\/[^/]+\/disk$/.test(r.url())) diskRequests += 1;
    });
    await page.goto("/dashboard");
    await page.getByTestId("link-system").click();
    await expect(page).toHaveURL(/\/system$/);
    for (const row of ["images", "containers", "volumes", "buildCache"]) {
      await expect(page.getByTestId(`disk-row-${row}`)).toContainText(/\d (B|KB|MB|GB|TB)/, { timeout: 30_000 });
    }
    // The demo workload runs, so neither of these can be empty.
    await expect(page.getByTestId("disk-row-images")).not.toContainText("0 in use");
    await expect(page.getByTestId("disk-row-containers")).not.toContainText(/\b0 running/);
    await page.waitForTimeout(6_000);
    expect(diskRequests, "on demand only, no polling").toBe(1);
    await page.getByTestId("button-refresh-disk").click();
    await expect.poll(() => diskRequests).toBe(2);
  });

  test("the preview lists exactly the images that are sent; Cancel sends nothing", async ({ page }) => {
    const state = await mockImages(
      page,
      IMAGES.map((i) => ({ id: i.id, outcome: "removed" })),
    );
    await page.goto("/system");
    await expect(page.getByTestId("dangling-summary")).toContainText("2 images");

    await page.getByTestId("button-preview-cleanup").click();
    const dialog = page.getByTestId("dialog-cleanup");
    await expect(dialog).toContainText("Remove 2 dangling images");
    await expect(dialog.getByTestId("cleanup-freed")).toContainText("at least 315 MB");
    await page.getByRole("button", { name: "Cancel" }).click();
    await expect(dialog).toBeHidden();
    expect(state.posted).toEqual([]);

    await page.getByTestId("button-preview-cleanup").click();
    await expect(dialog.getByTestId("cleanup-item")).toHaveCount(IMAGES.length);
    const listed = await dialog
      .getByTestId("cleanup-item")
      .evaluateAll((items) => items.map((item) => item.getAttribute("data-image-id")));
    await page.getByTestId("button-confirm-cleanup").click();
    await expect(page.getByTestId("dangling-summary")).toContainText("None.");
    expect(state.posted).toEqual([{ ids: listed }]);
    expect(listed).toEqual(IMAGES.map((i) => i.id));
    await expect(page.getByTestId("button-preview-cleanup")).toHaveCount(0);

    // The server never saw a clean-up.
    const audit = await page.evaluate(async () => (await fetch("/api/audit?action=image.&limit=100")).json());
    expect((audit as { entries: Array<{ outcome: string }> }).entries.filter((e) => e.outcome !== "denied")).toEqual(
      [],
    );
  });

  test("an image that stays is shown with its reason", async ({ page }) => {
    await mockImages(page, [
      { id: IMAGES[0].id, outcome: "removed" },
      { id: IMAGES[1].id, outcome: "skipped", reason: "it has a name now" },
    ]);
    await page.goto("/system");
    await page.getByTestId("button-preview-cleanup").click();
    await page.getByTestId("button-confirm-cleanup").click();
    await expect(page.getByTestId("cleanup-kept")).toContainText("bbbbbbbbbbbb: it has a name now");
    await expect(page.getByTestId("dangling-summary")).toContainText("1 image ");
  });

  test("activity is readable, can be filtered and loads older entries", async ({ page }) => {
    await page.goto("/system");
    const rows = page.getByTestId("activity-row");
    await expect(rows.first()).toBeVisible();

    await page.getByTestId("select-activity").click();
    await page.getByRole("option", { name: "Sign-in" }).click();
    await expect(rows.first()).toContainText("Sign in");
    await expect(rows.first().locator("time")).toHaveAttribute("datetime", /^\d{4}-/);

    // Paging, with a log of known length.
    const entry = (n: number) => ({
      id: n,
      createdAt: day(1),
      userEmail: "someone@example.invalid",
      action: "container.stop",
      outcome: "success",
      hostId: "local",
      target: `job-${n}`,
      detail: null,
      ip: "127.0.0.1",
    });
    await page.route(/\/api\/audit\?.*action=container\./, (route) => {
      const before = Number(new URL(route.request().url()).searchParams.get("before") ?? 61);
      const entries = Array.from({ length: Math.min(50, before - 1) }, (_, i) => entry(before - 1 - i));
      return route.fulfill({ json: { entries, nextBefore: entries.at(-1)?.id ?? null } });
    });
    await page.getByTestId("select-activity").click();
    await page.getByRole("option", { name: "Containers" }).click();
    await expect(rows).toHaveCount(50);
    await expect(rows.first()).toContainText("Stop container");
    await page.getByTestId("button-older-activity").click();
    await expect(rows).toHaveCount(60);
    await expect(rows.last()).toContainText("job-1");
    await expect(page.getByTestId("button-older-activity")).toHaveCount(0);
  });

  test("a Docker error is shown and the rest of the page works", async ({ page }) => {
    await page.route(/\/api\/hosts\/[^/]+\/disk$/, (route) =>
      route.fulfill({ status: 500, json: { error: "docker is away" } }),
    );
    await page.goto("/system");
    await expect(page.getByTestId("disk-error")).toContainText("docker is away");
    await expect(page.getByTestId("activity-row").first()).toBeVisible();
  });

  test("fits a 390 px phone, also with the preview open", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await mockImages(page, []);
    await page.goto("/system");
    await expect(page.getByTestId("activity-row").first()).toBeVisible();
    await expect(page.getByTestId("disk-row-images")).toContainText("in use", { timeout: 30_000 });
    const overflow = () =>
      page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(await overflow()).toBeLessThanOrEqual(0);
    await page.getByTestId("button-preview-cleanup").click();
    const box = await page.getByTestId("dialog-cleanup").boundingBox();
    expect(box!.x).toBeGreaterThanOrEqual(0);
    expect(box!.x + box!.width).toBeLessThanOrEqual(390);
    expect(await overflow()).toBeLessThanOrEqual(0);
  });
});

test.describe("System page as VIEWER", () => {
  test.use({ storageState: auth("viewer") });

  test("no link on the dashboard, an explanation on the page, and no request for the data", async ({ page }) => {
    const asked: string[] = [];
    page.on("request", (r) => {
      if (/\/disk$|\/images\/|\/api\/audit/.test(r.url())) asked.push(r.url());
    });
    await page.goto("/dashboard");
    await expect(page.getByRole("heading", { name: "Dashboard" })).toBeVisible();
    await expect(page.getByTestId("link-system")).toHaveCount(0);
    await page.goto("/system");
    await expect(page.getByTestId("system-subtitle")).toContainText("Only administrators");
    await expect(page.getByTestId("disk-card")).toHaveCount(0);
    await expect(page.getByTestId("activity-card")).toHaveCount(0);
    await page.waitForTimeout(1_000);
    expect(asked).toEqual([]);
  });
});
