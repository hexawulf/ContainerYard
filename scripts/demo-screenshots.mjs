#!/usr/bin/env node
// Author:      0xWulf
// Description: Takes the README pictures of the public demo from /demo. The clock starts at a
//              fixed time and animations are off, so running it twice produces the same layout.
//              The pictures are written to the given output folder only: they are copied into
//              docs/screenshots/ at release, because until then the demo footer shows a test
//              version.
// Usage:       node scripts/demo-screenshots.mjs <outdir> [base-url]   (default http://127.0.0.1:5008)
// Modified:    2026-12-19
import { createRequire } from "node:module";
import console from "node:console";
import fs from "node:fs";
import path from "node:path";
import process from "node:process";

/* global localStorage, document, requestAnimationFrame */

const { chromium } = createRequire(import.meta.url)("@playwright/test");

const out = process.argv[2];
const BASE = process.argv[3] ?? "http://127.0.0.1:5008";
if (!out) {
  console.error("usage: node scripts/demo-screenshots.mjs <outdir> [base-url]");
  process.exit(64);
}

// Same fixed instant and theme key as the visual tests, so the pictures match
// the demo-dashboard visual references.
const FIXED_NOW = "2026-01-15T12:00:00.000Z";
const NO_ANIMATION_CSS =
  "*, *::before, *::after { animation: none !important; transition: none !important; caret-color: transparent !important; }";

const SHOTS = [
  { file: "demo-dashboard-light.png", theme: "light", width: 1440 },
  { file: "demo-dashboard-dark.png", theme: "dark", width: 1440 },
  { file: "demo-dashboard-phone-light.png", theme: "light", width: 390 },
];

fs.mkdirSync(out, { recursive: true });
const browser = await chromium.launch();
for (const shot of SHOTS) {
  const ctx = await browser.newContext({
    viewport: { width: shot.width, height: shot.width < 500 ? 844 : 900 },
    baseURL: BASE,
  });
  const page = await ctx.newPage();
  // Fixed clock before the load, exactly like the demo visual test: the world
  // is created from the frozen time and nothing ticks, so two runs of this
  // script produce the same layout, byte for byte.
  await page.clock.setFixedTime(new Date(FIXED_NOW));
  await page.addInitScript((t) => localStorage.setItem("containeryard-theme", t), shot.theme);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/demo");
  await page.getByText("shop-api-1", { exact: true }).first().waitFor({ timeout: 15000 });
  await page.addStyleTag({ content: NO_ANIMATION_CSS });
  await page.evaluate(() => document.fonts.ready);
  // Two frames so the no-animation style is applied before the capture.
  await page.evaluate(
    () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))),
  );
  await page.screenshot({ path: path.join(out, shot.file) });
  await ctx.close();
}
await browser.close();
console.log(`demo screenshots written to ${out}: ${SHOTS.map((s) => s.file).join(", ")}`);
