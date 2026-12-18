import test from "node:test";
import assert from "node:assert/strict";
import {
  AlertFireTracker,
  LogReadCursor,
  heldForDuration,
  matchesContainerFilter,
} from "../../src/lib/alertEval";
import type { ContainerSummary } from "../../src/models/containers";

/** B5/F1 + D12: the pure alert helpers — filter matching, duration, fire/resolve, log cursor. */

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

test("heldForDuration: one sample no longer satisfies 'for N minutes' (D12)", () => {
  const now = 1_000_000;
  const cycle = 30_000;
  // A single fresh sample inside the window must not trigger a 5-minute rule.
  assert.equal(heldForDuration([{ t: now - 1000, ok: true }], 5 * 60_000, now, cycle), false);
  // Samples covering the whole window, all satisfying, do trigger.
  const samples = Array.from({ length: 11 }, (_, i) => ({ t: now - i * cycle, ok: true }));
  assert.equal(heldForDuration(samples, 5 * 60_000, now, cycle), true);
  // One failing sample inside the window breaks it.
  const withFailure = samples.map((s, i) => (i === 3 ? { ...s, ok: false } : s));
  assert.equal(heldForDuration(withFailure, 5 * 60_000, now, cycle), false);
  // History that does not reach back to the window start does not cover it.
  const short = Array.from({ length: 3 }, (_, i) => ({ t: now - i * cycle, ok: true }));
  assert.equal(heldForDuration(short, 5 * 60_000, now, cycle), false);
  // durationMinutes 0 keeps the old single-sample semantics.
  assert.equal(heldForDuration([{ t: now - 1000, ok: true }], 0, now, cycle), true);
});

test("AlertFireTracker: fires once and resolves once (D12)", () => {
  const tracker = new AlertFireTracker();
  assert.equal(tracker.triggered("1:abc"), "fire");
  // Still triggering: no second fire (the old code re-fired every 5 minutes).
  assert.equal(tracker.triggered("1:abc"), null);
  assert.equal(tracker.triggered("1:abc"), null);
  // Clearing resolves exactly once.
  assert.equal(tracker.cleared("1:abc"), "resolve");
  assert.equal(tracker.cleared("1:abc"), null);
  // A new episode fires again.
  assert.equal(tracker.triggered("1:abc"), "fire");
  // Clearing a key that never fired resolves nothing.
  assert.equal(tracker.cleared("2:zzz"), null);
});

test("AlertFireTracker: preloaded active keys do not re-fire", () => {
  const tracker = new AlertFireTracker(["1:abc"]);
  assert.equal(tracker.isActive("1:abc"), true);
  assert.equal(tracker.triggered("1:abc"), null);
  assert.equal(tracker.cleared("1:abc"), "resolve");
});

test("LogReadCursor: reads only new lines, bounded in size and time", () => {
  const now = Date.parse("2026-12-18T12:00:00.000Z");
  const cursor = new LogReadCursor("local:abc");
  // First read never reaches further back than the max age.
  assert.equal(cursor.sinceMs(now), now - 10 * 60_000);

  const line = (t: string, text: string) => `${t} ${text}`;
  const t1 = "2026-12-18T11:59:00.000Z";
  const t2 = "2026-12-18T11:59:30.000Z";
  const count = cursor.absorb(
    [line(t1, "all good"), line(t2, "ERROR disk full"), line(t2, "ERROR disk full")].join("\n"),
    "ERROR",
  );
  assert.equal(count, 2);
  // The cursor advanced to the newest line; the next read starts there.
  assert.equal(cursor.sinceMs(now), Date.parse(t2));

  // Re-delivered lines from the same second are not counted again.
  const again = cursor.absorb([line(t2, "ERROR disk full"), line(t2, "ERROR disk full")].join("\n"), "ERROR");
  assert.equal(again, 0);

  // A genuinely new line is counted.
  const t3 = "2026-12-18T12:00:10.000Z";
  assert.equal(cursor.absorb(line(t3, "ERROR again"), "ERROR"), 1);
});

test("LogReadCursor: absorb caps the lines it looks at", () => {
  const cursor = new LogReadCursor("local:abc");
  const lines = Array.from({ length: 500 }, (_, i) => `2026-12-18T12:00:${String(i % 60).padStart(2, "0")}.000Z ERROR line ${i}`);
  // Only the last 200 lines are examined, so at most 200 matches count.
  assert.equal(cursor.absorb(lines.join("\n"), "ERROR"), 200);
});
