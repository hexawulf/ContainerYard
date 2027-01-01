// Author:      0xWulf <dev@0xwulf.dev>
// Description: Fails when a test run skipped something, so that a missing setting cannot turn tests
//              off unseen. Reads the TAP file of node:test (*.tap) or the JSON file of Playwright.
// Usage:       node scripts/assert-results.mjs <results.tap|results.json>...
// Modified:    2027-01-01
import console from "node:console";
import fs from "node:fs";
import process from "node:process";

function fromTap(text) {
  const count = (name) => Number(new RegExp(`^# ${name} (\\d+)$`, "m").exec(text)?.[1] ?? NaN);
  const names = Array.from(text.matchAll(/^\s*(?:not )?ok \d+ - (.*) # (?:SKIP|TODO)\b.*$/gm), (m) => m[1]);
  return {
    passed: count("pass"),
    failed: count("fail") + count("cancelled"),
    skipped: count("skipped") + count("todo"),
    flaky: 0,
    names,
  };
}

function fromPlaywright(text) {
  const report = JSON.parse(text);
  const names = [];
  const visit = (suite) => {
    for (const spec of suite.specs ?? [])
      if (spec.tests.some((t) => t.status === "skipped")) names.push(`${spec.file}: ${spec.title}`);
    for (const inner of suite.suites ?? []) visit(inner);
  };
  for (const suite of report.suites) visit(suite);
  const { expected, unexpected, skipped, flaky } = report.stats;
  return { passed: expected, failed: unexpected + report.errors.length, skipped, flaky, names };
}

const files = process.argv.slice(2);
if (files.length === 0) throw new Error("usage: node scripts/assert-results.mjs <results.tap|results.json>...");
for (const file of files) {
  const text = fs.readFileSync(file, "utf8");
  const { passed, failed, skipped, flaky, names } = file.endsWith(".tap") ? fromTap(text) : fromPlaywright(text);
  console.log(`${file}: ${passed} passed, ${failed} failed, ${skipped} skipped, ${flaky} flaky`);
  for (const name of names) console.error(`  skipped: ${name}`);
  // Written so that a number that could not be read fails too.
  if (!(passed > 0 && failed === 0 && skipped === 0 && flaky === 0)) process.exitCode = 1;
}
