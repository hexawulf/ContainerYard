import test from "node:test";
import assert from "node:assert/strict";
import {
  HoldTimer,
  LOG_PATTERN_MAX_LINES,
  LogReadCursor,
  countMatches,
  matchesContainerFilter,
} from "../../src/lib/alertEval";
import type { ContainerSummary } from "../../src/models/containers";

/** B5/F1 + D12: the pure alert helpers — filter matching, duration, log cursor. The worker as a whole: alert-worker.test.ts. */

function container(over: Partial<ContainerSummary> = {}): ContainerSummary {
  return {
    id: "abc123",
    hostId: "local",
    provider: "DOCKER",
    name: "web",
    image: "nginx:1.27",
    state: "running",
    status: "Up 2 hours",
    node: "local",
    createdAt: "2026-12-18T00:00:00.000Z",
    labels: { "com.docker.compose.project": "shop" },
    networks: [],
    ports: [],
    ...over,
  };
}

test("matchesContainerFilter: empty filter matches everything", () => {
  assert.equal(matchesContainerFilter(container(), null), true);
  assert.equal(matchesContainerFilter(container(), ""), true);
  assert.equal(matchesContainerFilter(container(), "   "), true);
});

test("matchesContainerFilter: names, images and labels narrow the match", () => {
  assert.equal(matchesContainerFilter(container(), JSON.stringify({ names: ["web"] })), true);
  assert.equal(matchesContainerFilter(container(), JSON.stringify({ names: ["api"] })), false);
  assert.equal(matchesContainerFilter(container(), JSON.stringify({ images: ["nginx"] })), true);
  assert.equal(matchesContainerFilter(container(), JSON.stringify({ images: ["redis"] })), false);
  assert.equal(
    matchesContainerFilter(container(), JSON.stringify({ labels: { "com.docker.compose.project": "shop" } })),
    true,
  );
  assert.equal(
    matchesContainerFilter(container(), JSON.stringify({ labels: { "com.docker.compose.project": "other" } })),
    false,
  );
});

test("matchesContainerFilter: an unreadable filter matches NOTHING (D12)", () => {
  // The old code returned every container on a parse error.
  assert.equal(matchesContainerFilter(container(), "{not json"), false);
  assert.equal(matchesContainerFilter(container(), "[1,2]"), false);
  assert.equal(matchesContainerFilter(container(), '"text"'), false);
  assert.equal(matchesContainerFilter(container(), JSON.stringify({ names: "web" })), false);
  assert.equal(matchesContainerFilter(container(), JSON.stringify({ labels: { a: 1 } })), false);
});

test("HoldTimer: the condition must hold at every check for the whole window (D12)", () => {
  const min = 60_000;
  const timer = new HoldTimer(90_000);
  // A single sample does not satisfy a 5-minute rule.
  assert.equal(timer.held("a", true, 0, 5 * min), false);
  for (let t = 30_000; t < 5 * min; t += 30_000) assert.equal(timer.held("a", true, t, 5 * min), false);
  assert.equal(timer.held("a", true, 5 * min, 5 * min), true);
  // One failing check starts the window again.
  assert.equal(timer.held("a", false, 5 * min + 30_000, 5 * min), false);
  assert.equal(timer.held("a", true, 6 * min, 5 * min), false);
  // A pause longer than the allowed gap proves nothing about the time between.
  assert.equal(timer.held("a", true, 60 * min, 5 * min), false);
  // Zero minutes means at once; keys do not share a window.
  assert.equal(timer.held("b", true, 60 * min, 0), true);
});

test("LogReadCursor: reads only new lines, bounded in size and time", () => {
  const now = Date.parse("2026-12-18T12:00:00.000Z");
  const cursor = new LogReadCursor();
  // First read never reaches further back than the max age.
  assert.equal(cursor.sinceMs(now), now - 10 * 60_000);

  const line = (t: string, text: string) => `${t} ${text}`;
  const t1 = "2026-12-18T11:59:00.000Z";
  const t2 = "2026-12-18T11:59:30.000Z";
  const fresh = cursor.takeNew(
    [line(t1, "all good"), line(t2, "ERROR disk full"), line(t2, "ERROR disk full")].join("\n"),
  );
  cursor.done();
  assert.equal(fresh.length, 3);
  assert.equal(countMatches(fresh, "ERROR"), 2);
  assert.equal(countMatches(fresh, "good"), 1);
  // The cursor advanced to the newest line; the next read starts there.
  assert.equal(cursor.sinceMs(now), Date.parse(t2));

  // Re-delivered lines from the same second are not counted again.
  assert.deepEqual(cursor.takeNew([line(t2, "ERROR disk full"), line(t2, "ERROR disk full")].join("\n")), []);

  // A genuinely new line is counted.
  const t3 = "2026-12-18T12:00:10.000Z";
  assert.equal(cursor.takeNew(line(t3, "ERROR again")).length, 1);
});

test("LogReadCursor: takeNew caps the lines it looks at", () => {
  const cursor = new LogReadCursor();
  const lines = Array.from(
    { length: LOG_PATTERN_MAX_LINES + 300 },
    (_, i) => `2026-12-18T12:00:${String(i % 60).padStart(2, "0")}.000Z ERROR line ${i}`,
  );
  // Only the last lines are examined, so no more than the limit can count.
  assert.equal(cursor.takeNew(lines.join("\n")).length, LOG_PATTERN_MAX_LINES);
  assert.equal(LOG_PATTERN_MAX_LINES, 5000);
});
