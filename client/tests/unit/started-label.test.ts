import test from "node:test";
import assert from "node:assert/strict";
import { startedLabel } from "../../src/lib/utils";

/**
 * D4: "Started" must show when the container actually started (startedAt),
 * not when it was created — a restarted container started minutes ago even
 * if it was created hours ago.
 */

test("startedLabel prefers startedAt over createdAt", () => {
  const now = Date.now();
  const label = startedLabel({
    createdAt: new Date(now - 3 * 3600e3).toISOString(), // created 3h ago
    startedAt: new Date(now - 30e3).toISOString(), // started 30s ago
  });
  assert.ok(!/hour/.test(label), `expected a recent start, got "${label}"`);
  assert.ok(/second|less than a minute|minute/.test(label), `unexpected label "${label}"`);
});

test("startedLabel falls back to createdAt when startedAt is missing", () => {
  const now = Date.now();
  const label = startedLabel({
    createdAt: new Date(now - 3 * 3600e3).toISOString(),
    startedAt: null,
  });
  assert.ok(/hour/.test(label), `expected the creation-time fallback, got "${label}"`);
});

test("startedLabel handles missing input", () => {
  assert.equal(startedLabel({}), "unknown");
  assert.equal(startedLabel({ createdAt: null, startedAt: null }), "unknown");
});
