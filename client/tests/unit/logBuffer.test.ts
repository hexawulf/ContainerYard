import test from "node:test";
import assert from "node:assert/strict";
import {
  appendLogLines,
  createLogBatcher,
  MAX_LOG_BUFFER_LINES,
} from "../../src/lib/logBuffer";

test("appendLogLines enforces bounded ring buffer cap without mutating input", () => {
  const initial = ["a", "b", "c"];
  const next = appendLogLines(initial, ["d", "e"], 4);
  assert.deepEqual(initial, ["a", "b", "c"]);
  assert.deepEqual(next, ["b", "c", "d", "e"]);

  // Incoming burst larger than maxLines keeps only the tail
  const huge = Array.from({ length: 10 }, (_, i) => `line-${i}`);
  assert.deepEqual(appendLogLines(["old"], huge, 3), ["line-7", "line-8", "line-9"]);

  // Empty incoming returns the same reference (no spurious React re-render)
  assert.equal(appendLogLines(initial, [], 10), initial);
  assert.equal(MAX_LOG_BUFFER_LINES, 5000);
});

test("createLogBatcher coalesces bursts into a single scheduled flush and supports cancel/clear", () => {
  const flushes: string[][] = [];
  const scheduled: Array<() => void> = [];
  let cancelledId: number | null = null;

  const batcher = createLogBatcher(
    (batch) => flushes.push(batch),
    (cb) => {
      scheduled.push(cb);
      return scheduled.length;
    },
    (id) => {
      cancelledId = id;
    },
  );

  batcher.push("line-1");
  batcher.push("line-2");
  batcher.push("line-3");

  // Only one frame scheduled for 3 pushes
  assert.equal(scheduled.length, 1);
  assert.equal(flushes.length, 0);

  // Trigger the scheduled frame
  scheduled[0]();
  assert.deepEqual(flushes, [["line-1", "line-2", "line-3"]]);

  // Pushing again schedules a new frame; clear() cancels it and drops pending lines
  batcher.push("line-4");
  assert.equal(scheduled.length, 2);
  batcher.clear();
  assert.equal(cancelledId, 2);
  scheduled[1]();
  assert.equal(flushes.length, 1);
});

test("createLogBatcher respects maxPending cap when paused/backpressured", () => {
  const flushes: string[][] = [];
  const scheduled: Array<() => void> = [];

  const batcher = createLogBatcher(
    (batch) => flushes.push(batch),
    (cb) => {
      scheduled.push(cb);
      return scheduled.length;
    },
    () => {},
    3,
  );

  for (let i = 0; i < 10; i++) {
    batcher.push(`l-${i}`);
  }
  scheduled[0]();
  assert.deepEqual(flushes, [["l-7", "l-8", "l-9"]]);
});
