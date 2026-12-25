import test from "node:test";
import assert from "node:assert/strict";
import { hostLabel } from "../../src/lib/hostSelection";
import { shortcutLabel } from "../../src/lib/shortcut";
import { formatMemory, memoryCell } from "../../src/lib/utils";

const MB = 1024 * 1024;

test("the host label adds the node only when the name does not hold it", () => {
  assert.equal(hostLabel({ name: "Edge 2 (edge2)", nodeLabel: "edge2" }), "Edge 2 (edge2)");
  assert.equal(hostLabel({ name: "Local Docker", nodeLabel: "local" }), "Local Docker", "letter case does not matter");
  assert.equal(hostLabel({ name: "host-b", nodeLabel: "remote" }), "host-b (remote)");
  assert.equal(hostLabel({ name: "Edge", nodeLabel: "" }), "Edge", "no empty brackets");
});

test("the shortcut is named after the key of the platform", () => {
  for (const apple of ["MacIntel", "macOS", "iPhone", "iPad"]) assert.equal(shortcutLabel(apple), "⌘K", apple);
  for (const other of ["Linux x86_64", "Win32", "Windows", "Android", ""]) assert.equal(shortcutLabel(other), "Ctrl K", other);
});

test("the memory cell shows bytes, and the share of the limit apart from it", () => {
  assert.deepEqual(memoryCell({ memPct: 54.02, memBytes: 415 * MB, memLimitBytes: 768 * MB }), {
    value: "415 MB",
    share: "54.0% of 768 MB limit",
  });
  assert.deepEqual(memoryCell({ memPct: 0, memBytes: 50 * MB, memLimitBytes: 0 }), { value: "50 MB", share: null }, "no known limit");
  assert.deepEqual(memoryCell({ memPct: 12.34, memBytes: 0 }), { value: "12.3%", share: null }, "only a percentage is known");
  // Other callers of the shared formatter keep what they had.
  assert.equal(formatMemory({ memPct: 54.02, memBytes: 415 * MB, memLimitBytes: 768 * MB }), "54.0%");
});
