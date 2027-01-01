import test from "node:test";
import assert from "node:assert/strict";
import { containerStatus } from "../../src/components/StatusPill";
import { hostLabel } from "../../src/lib/hostSelection";
import { shortcutLabel } from "../../src/lib/shortcut";
import { ioRates } from "../../src/lib/timeline";
import { formatMemory, memoryCell, shortImage } from "../../src/lib/utils";
import type { ContainerStats } from "@shared/monitoring";

const MB = 1024 * 1024;

test("the host label adds the node only when the name does not hold it", () => {
  assert.equal(hostLabel({ name: "Edge 2 (edge2)", nodeLabel: "edge2" }), "Edge 2 (edge2)");
  assert.equal(hostLabel({ name: "Local Docker", nodeLabel: "local" }), "Local Docker", "letter case does not matter");
  assert.equal(hostLabel({ name: "host-b", nodeLabel: "remote" }), "host-b (remote)");
  assert.equal(hostLabel({ name: "Edge", nodeLabel: "" }), "Edge", "no empty brackets");
});

test("the shortcut is named after the key of the platform", () => {
  for (const apple of ["MacIntel", "macOS", "iPhone", "iPad"]) assert.equal(shortcutLabel(apple), "⌘K", apple);
  for (const other of ["Linux x86_64", "Win32", "Windows", "Android", ""])
    assert.equal(shortcutLabel(other), "Ctrl K", other);
});

test("the memory cell shows bytes, and the share of the limit apart from it", () => {
  assert.deepEqual(memoryCell({ memPct: 54.02, memBytes: 415 * MB, memLimitBytes: 768 * MB }), {
    value: "415 MB",
    share: "54.0% of 768 MB limit",
  });
  assert.deepEqual(
    memoryCell({ memPct: 0, memBytes: 50 * MB, memLimitBytes: 0 }),
    { value: "50 MB", share: null },
    "no known limit",
  );
  assert.deepEqual(
    memoryCell({ memPct: 12.34, memBytes: 0 }),
    { value: "12.3%", share: null },
    "only a percentage is known",
  );
  // Other callers of the shared formatter keep what they had.
  assert.equal(formatMemory({ memPct: 54.02, memBytes: 415 * MB, memLimitBytes: 768 * MB }), "54.0%");
});

test("only a full digest is made short", () => {
  assert.equal(shortImage(`app@sha256:${"9".repeat(64)}`), `app@sha256:${"9".repeat(12)}…`);
  assert.equal(shortImage(`sha256:${"a1".repeat(32)}`), "sha256:a1a1a1a1a1a1…", "an image without a name");
  for (const same of ["app:1.2", "registry.example.invalid:5000/team/app", "app@sha256:1234", ""])
    assert.equal(shortImage(same), same);
});

test("rates are bytes per second between the last two running samples, and unknown otherwise", () => {
  const sample = (second: number, networkRx: number, stopped = false): ContainerStats => ({
    id: "a",
    hostId: "local",
    provider: "DOCKER",
    cpuPercent: 0,
    memoryUsage: 1,
    memoryLimit: 0,
    memoryPercent: 0,
    networkRx,
    networkTx: 0,
    blockRead: networkRx * 2,
    blockWrite: 0,
    timestamp: new Date(second * 1000).toISOString(),
    stopped,
  });
  const unknown = { networkRx: null, networkTx: null, blockRead: null, blockWrite: null };
  assert.deepEqual(ioRates([]), unknown);
  assert.deepEqual(ioRates([sample(0, 100)]), unknown, "one sample has no rate");
  assert.deepEqual(ioRates([sample(0, 100), sample(5, 600)]), {
    networkRx: 100,
    networkTx: 0,
    blockRead: 200,
    blockWrite: 0,
  });
  assert.deepEqual(ioRates([sample(0, 0), sample(5, 0, true)]), unknown, "stopped");
  assert.equal(
    ioRates([sample(0, 900), sample(5, 100)]).networkRx,
    0,
    "a counter that starts again counts as 0, as in the graphs",
  );
});

test("the health check says nothing about a container that is not running", () => {
  // Docker calls every container with a health check "unhealthy" once it is stopped.
  for (const state of ["exited", "created", "dead", "removing"])
    assert.deepEqual(containerStatus(state, "unhealthy"), { tone: "neutral", label: state });
  assert.equal(containerStatus("exited", "starting").label, "exited");
  assert.equal(containerStatus("running", "unhealthy").label, "unhealthy");
  assert.equal(containerStatus("restarting", "starting").label, "starting");
  assert.equal(containerStatus("paused", "unhealthy").label, "unhealthy");
});
