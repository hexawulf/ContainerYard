import test from "node:test";
import assert from "node:assert/strict";
import {
  appendLogLines,
  createLogBatcher,
  createReplayFilter,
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

test("createReplayFilter: equal lines are kept, only the block sent again after a reconnect is dropped", () => {
  let now = 0;
  const filter = createReplayFilter(() => now);
  const show = (lines: string[]) => lines.filter((l) => filter.accept(l));
  assert.deepEqual(show(["ping", "ping", "ping", "up"]), ["ping", "ping", "ping", "up"]);

  // The server sends its last three lines again, then new ones, one of them equal to an old line.
  filter.reconnected();
  assert.deepEqual(show(["ping", "ping", "up", "new", "ping"]), ["new", "ping"]);

  // Nothing is dropped once the replay is over, even if no new line marked its end.
  filter.reconnected();
  assert.deepEqual(show(["new", "ping"]), []);
  now += 3000;
  assert.deepEqual(show(["ping", "ping"]), ["ping", "ping"]);

  // So many new lines during the cut that the old ones are gone: all are shown.
  filter.reconnected();
  assert.deepEqual(show(["x1", "x2", "ping"]), ["x1", "x2", "ping"]);
});

test("createLogBatcher: flush delivers at once and leaves nothing for the next frame", () => {
  const frames: Array<() => void> = [];
  const cancelled: number[] = [];
  const batches: string[][] = [];
  const batcher = createLogBatcher(
    (batch) => batches.push(batch),
    (cb) => frames.push(cb),
    (id) => cancelled.push(id),
  );
  batcher.push("a");
  batcher.push("b");
  batcher.flush();
  assert.deepEqual(batches, [["a", "b"]]);
  assert.deepEqual(cancelled, [1]);
  batcher.flush();
  batcher.dispose();
  assert.equal(batches.length, 1);
});
