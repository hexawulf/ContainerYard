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
  dashboardOpenRaw: 980 * KB, // baseline closure under this definition: ~979.7 kB (A6 target: 600 kB)
  indexGzip: 153.4 * KB, // §1 baseline; measured 151,720 B (gzip level 9)
  chartsGzip: 105.5 * KB, // §1 baseline; measured 104,236 B (gzip level 9)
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

// The recharts chunks: emitted files whose content carries recharts' class
// markers (recharts-cartesian-axis, …). Content-based, so hash renames and
// chunk splits cannot hide the library from the budget. The budget applies to
// the largest of them (the main library chunk, §1's "charts" figure).
const chartsFiles = fs
  .readdirSync(path.join(distDir, "assets"))
  .filter((f) => f.endsWith(".js"))
  .filter((f) => fs.readFileSync(path.join(distDir, "assets", f), "utf-8").includes("recharts-"))
  .map((f) => ({ file: `assets/${f}`, gzip: gzip(`assets/${f}`) }))
  .sort((a, b) => b.gzip - a.gzip);
const indexFile = manifest[entry].file;

const metrics = [
  { name: "initial raw JS", value: sumRaw(initial), budget: BUDGETS.initialRaw },
  { name: "dashboard open raw JS", value: sumRaw(dashboardOpen), budget: BUDGETS.dashboardOpenRaw },
  { name: "index chunk gzip", value: gzip(indexFile), budget: BUDGETS.indexGzip },
  {
    name: "recharts main chunk gzip",
    value: chartsFiles.length ? chartsFiles[0].gzip : 0,
    budget: BUDGETS.chartsGzip,
    note: chartsFiles.map((c) => c.file).join(", ") || "none found",
  },
];

let failed = false;
for (const m of metrics) {
  const ok = m.value <= m.budget;
  if (!ok) failed = true;
  console.log(
    `${ok ? "✅" : "❌"} ${m.name}: ${(m.value / KB).toFixed(1)} kB / budget ${(m.budget / KB).toFixed(1)} kB${m.note ? ` (${m.note})` : ""}`,
  );
}
if (failed) {
  console.error("❌ Bundle budget exceeded");
  process.exit(1);
}
console.log("✅ Bundle budget OK");
