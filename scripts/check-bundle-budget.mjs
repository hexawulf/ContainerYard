#!/usr/bin/env node
// Author:      0xWulf
// Description: Bundle budget gate. Reads the Vite build manifest
//              (dist/public/.vite/manifest.json) and fails when a page's
//              JavaScript grows past its budget. Budgets are ceilings measured
//              on the 6.2.5 baseline (see docs/ARCHITECTURE.md); a later
//              package may lower them, never raise them.
//              "Dashboard open" = the entry chunk plus the Dashboard chunk and
//              the chunks that render when the dashboard opens (container
//              table, stats chips, timeline strip), each with its static
//              imports. Lazy dialogs and the history chart are not counted.
// Usage:       node scripts/check-bundle-budget.mjs [distDir]   (default: dist/public)
// Modified:    2026-12-18
import console from "node:console";
import fs from "node:fs";
import path from "node:path";
import process from "node:process";
import zlib from "node:zlib";

const distDir = path.resolve(process.argv[2] ?? "dist/public");
const manifestPath = path.join(distDir, ".vite", "manifest.json");
if (!fs.existsSync(manifestPath)) {
  console.error(`❌ No build manifest at ${manifestPath}; run npm run build:client first`);
  process.exit(1);
}
const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf-8"));

const KB = 1000;
// Ceilings measured on the 6.2.5 baseline (main 4fd1a13, image cy7-base,
// 2026-12-18) with this script's definitions; docs/ARCHITECTURE.md records the
// same baseline rounded (§1: index 153.4 kB gzip, charts 105.5 kB gzip,
// Landing 507 kB / Dashboard 958 kB unpacked). A later package may lower these
// ceilings (A6 lowers dashboardOpenRaw to 600 kB), never raise them.
const BUDGETS = {
  initialRaw: 508 * KB, // baseline entry chunk raw: 507,507 B
  dashboardOpenRaw: 600 * KB, // 7.0 target: 958 kB baseline -> <= 600 kB; measured 545.8 kB
  indexGzip: 153.4 * KB, // §1 baseline; measured 151,720 B (gzip level 9)
  // History-chart feature gzip: the download cost of the chart feature — every
  // emitted file that carries recharts content markers plus the
  // HistoricalMetricsChart screen chunk, deduplicated, gzip level 9. Baseline
  // 129,048 B measured on the 6.2.5 image (cy7-base): LineChart + XAxis +
  // HistoricalMetricsChart chunks. After A6 the library is fused into the
  // screen chunk (it is the only importer left), so the feature is one file;
  // the definition is identical on both sides and the ceiling is the baseline
  // measurement, not a raise. A6 moved this cost off the dashboard open
  // (dashboardOpenRaw dropped 979.7 -> 545.3 kB) without growing the feature.
  historyChartGzip: 129048,
};

const raw = (file) => fs.statSync(path.join(distDir, file)).size;
const gzip = (file) =>
  zlib.gzipSync(fs.readFileSync(path.join(distDir, file)), { level: 9 }).length;

/** Transitive static-import closure of a manifest key (dynamic imports excluded). */
function closure(key, seen = new Set()) {
  if (seen.has(key)) return seen;
  seen.add(key);
  for (const imp of manifest[key]?.imports ?? []) closure(imp, seen);
  return seen;
}

function sumRaw(keys) {
  const files = new Set([...keys].map((k) => manifest[k].file));
  return [...files].reduce((n, f) => n + raw(f), 0);
}

const entry = Object.keys(manifest).find((k) => manifest[k].isEntry);
if (!entry) {
  console.error("❌ Manifest has no entry chunk");
  process.exit(1);
}
const initial = closure(entry);

const pageKey = (suffix) => {
  const key = Object.keys(manifest).find((k) => k.endsWith(suffix));
  if (!key) {
    console.error(`❌ Manifest has no chunk for *${suffix}`);
    process.exit(1);
  }
  return key;
};

const dashboardOpen = new Set([
  ...initial,
  ...closure(pageKey("src/pages/Dashboard.tsx")),
  ...closure(pageKey("src/features/monitoring/ContainerTable.tsx")),
  ...closure(pageKey("src/features/monitoring/StatsChips.tsx")),
  ...closure(pageKey("src/components/TimelineStrip.tsx")),
]);

// Files whose content carries recharts class markers (recharts-cartesian-axis,
// …). Content-based, so hash renames cannot hide the library. Chunk file names
// never contain the string, so preload metadata cannot false-positive.
const markerFiles = fs
  .readdirSync(path.join(distDir, "assets"))
  .filter((f) => f.endsWith(".js"))
  .filter((f) => fs.readFileSync(path.join(distDir, "assets", f), "utf-8").includes("recharts-"))
  .map((f) => `assets/${f}`);
const historyKey = pageKey("src/features/monitoring/HistoricalMetricsChart.tsx");
const historyScreenFile = manifest[historyKey].file;
const historyFeatureFiles = [...new Set([...markerFiles, historyScreenFile])];
const rechartsMarkersInDashboard = [...dashboardOpen]
  .map((k) => manifest[k].file)
  .filter((f) => fs.readFileSync(path.join(distDir, f), "utf-8").includes("recharts-"));
const indexFile = manifest[entry].file;

const historyGzip = historyFeatureFiles.reduce((n, f) => n + gzip(f), 0);

// Demo chunks: everything reachable from the demo entry (a dynamic import of
// main.tsx), minus the files the normal entry already loads. Normal pages
// must never load these files; the demo entry stays tiny.
const demoEntryKey = Object.keys(manifest).find((k) => k.endsWith("src/demo/index.tsx") && manifest[k].isDynamicEntry);
if (!demoEntryKey) {
  console.error("❌ Manifest has no dynamic demo entry (src/demo/index.tsx)");
  process.exit(1);
}
// Traverse a branch without crossing back into the entry (chunks can import
// the entry key, which would merge both branches and hide the demo files).
function closureWithDynamic(key, seen = new Set()) {
  if (seen.has(key) || key === "index.html") return seen;
  seen.add(key);
  for (const imp of manifest[key]?.imports ?? []) closureWithDynamic(imp, seen);
  for (const imp of manifest[key]?.dynamicImports ?? []) closureWithDynamic(imp, seen);
  return seen;
}
const demoClosure = closureWithDynamic(demoEntryKey);
// "Normal pages" means everything reachable from the App branch (the other
// dynamic import of main.tsx), including its lazy chunks. Demo-only files
// must never be requested by a normal page.
const appEntryKey = Object.keys(manifest).find((k) => k.endsWith("src/App.tsx") && manifest[k].isDynamicEntry);
if (!appEntryKey) {
  console.error("❌ Manifest has no dynamic App entry (src/App.tsx)");
  process.exit(1);
}
const appAllFiles = new Set([...closureWithDynamic(appEntryKey)].map((k) => manifest[k].file));
const demoFiles = [...demoClosure].map((k) => manifest[k].file);
const demoOnly = demoFiles.filter((f) => !appAllFiles.has(f));
// A leak is demo code in the normal app's bundles: the demo entry chunk itself
// in the app closure, or demo content markers in any file the entry or the app
// loads (content-based, like the recharts markers above — a rename cannot hide
// it, and inlined modules are caught too).
const DEMO_MARKERS = ["shop-worker-1", "cy.demo."];
const normalFiles = [...new Set([...initial, ...[...appAllFiles]].map((k) => manifest[k]?.file ?? k).filter(Boolean))];
const demoInApp = [
  ...(appAllFiles.has(manifest[demoEntryKey].file) ? [manifest[demoEntryKey].file] : []),
  ...normalFiles.filter((f) => DEMO_MARKERS.some((m) => fs.readFileSync(path.join(distDir, f), "utf-8").includes(m))),
];
const demoGzip = demoOnly.reduce((n, f) => n + gzip(f), 0);

const metrics = [
  { name: "entry chunk raw JS (demo may add at most 2 kB over the 476.5 kB 7.0 entry)", value: raw(indexFile), budget: 478.5 * KB, unit: "kB" },
  { name: "demo-only chunks gzip (everything the demo entry loads that the normal entry does not)", value: demoGzip, budget: 25 * KB, unit: "kB", note: demoOnly.join(", ") },
  { name: "demo chunks reachable from the normal app entry", value: demoInApp.length, budget: 0, unit: "count", note: demoInApp.join(", ") || "none (normal pages load no demo chunk)" },
  { name: "initial raw JS", value: sumRaw(initial), budget: BUDGETS.initialRaw, unit: "kB" },
  { name: "dashboard open raw JS", value: sumRaw(dashboardOpen), budget: BUDGETS.dashboardOpenRaw, unit: "kB" },
  { name: "index chunk gzip", value: gzip(indexFile), budget: BUDGETS.indexGzip, unit: "kB" },
  {
    name: "history chart feature gzip",
    value: historyGzip,
    budget: BUDGETS.historyChartGzip,
    unit: "kB",
    note: historyFeatureFiles.join(", "),
  },
  {
    name: "recharts markers in dashboard-open chunks",
    value: rechartsMarkersInDashboard.length,
    budget: 0,
    unit: "count",
    note: rechartsMarkersInDashboard.join(", ") || "none (recharts loads only with the history chart)",
  },
];

let failed = false;
for (const m of metrics) {
  const ok = m.value <= m.budget;
  if (!ok) failed = true;
  const fmt = m.unit === "count" ? (v) => `${v}` : (v) => `${(v / KB).toFixed(1)} kB`;
  console.log(
    `${ok ? "✅" : "❌"} ${m.name}: ${fmt(m.value)} / budget ${fmt(m.budget)}${m.note ? ` (${m.note})` : ""}`,
  );
}
if (failed) {
  console.error("❌ Bundle budget exceeded");
  process.exit(1);
}
console.log("✅ Bundle budget OK");
