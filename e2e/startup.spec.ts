import path from "node:path";
import { fileURLToPath } from "node:url";
import { test, expect, type Page } from "@playwright/test";

/**
 * The app and the demo are lazy chunks (main.tsx). A dropped request for one
 * of them must not leave the visitor with the static page from the server.
 */

const __dirname = path.dirname(fileURLToPath(import.meta.url));
test.use({ storageState: path.join(__dirname, ".auth", "admin.json") });

const PAGES = [
  { name: "app", url: "/dashboard", chunk: /\/assets\/App-[^/]*\.js$/, ready: (p: Page) => p.getByTestId("container-list-scroll") },
  { name: "demo", url: "/demo", chunk: /\/assets\/demo-[^/]*\.js$/, ready: (p: Page) => p.getByTestId("demo-banner") },
];

for (const { name, url, chunk, ready } of PAGES) {
  test(`${name}: one dropped request is tried again`, async ({ page }) => {
    let requests = 0;
    await page.route(chunk, (route) => (++requests === 1 ? route.abort("connectionreset") : route.continue()));
    await page.goto(url);
    await expect(ready(page)).toBeVisible({ timeout: 15_000 });
    expect(requests).toBe(2);
  });
}

test("when the app cannot be loaded at all, the page says so and Reload brings it back", async ({ page }) => {
  const { url, chunk, ready } = PAGES[0];
  await page.route(chunk, (route) => route.abort("failed"));
  await page.goto(url);
  await expect(page.getByRole("alert")).toContainText("could not be loaded", { timeout: 15_000 });
  await page.unroute(chunk);
  await page.getByRole("button", { name: "Reload" }).click();
  await expect(ready(page)).toBeVisible({ timeout: 15_000 });
});
