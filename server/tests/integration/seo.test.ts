/**
 * Crawl signals in the HTML as served, before any JavaScript runs. Needs no
 * login, so it runs in CI against the Compose stack without credentials:
 *
 *   CY_BASE_URL=http://127.0.0.1:5008 npm run test:integration
 *
 * Every request is a GET of a public page, so it is also safe against a live
 * instance.
 */
import { test } from "node:test";
import assert from "node:assert/strict";

const BASE = (process.env.CY_BASE_URL ?? "http://127.0.0.1:5008").replace(/\/+$/, "");
const ROBOTS_NOINDEX = /<meta name="robots" content="noindex"\s*\/?>/;

async function page(path: string) {
  const res = await fetch(`${BASE}${path}`, { redirect: "manual" });
  return { status: res.status, robotsHeader: res.headers.get("x-robots-tag"), html: await res.text() };
}

for (const path of ["/login", "/styleguide"]) {
  test(`${path} is noindex in the served HTML and the X-Robots-Tag header`, async () => {
    const { status, robotsHeader, html } = await page(path);
    assert.equal(status, 200);
    assert.match(html, ROBOTS_NOINDEX);
    assert.equal(robotsHeader, "noindex");
    // A noindex page must not point its canonical at the indexable landing page.
    assert.doesNotMatch(html, /<link rel="canonical"/);
  });
}

test("the landing page stays indexable with its canonical", async () => {
  const { status, robotsHeader, html } = await page("/");
  assert.equal(status, 200);
  assert.doesNotMatch(html, ROBOTS_NOINDEX);
  assert.equal(robotsHeader, null);
  assert.match(html, /<link rel="canonical" href="[^"]+\/"/);
});
