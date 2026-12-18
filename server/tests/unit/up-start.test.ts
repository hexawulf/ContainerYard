import "./_testEnv";
import test from "node:test";
import assert from "node:assert/strict";
import { parseUpStart } from "../../src/models/containers";

/**
 * D5 server support: the list API has no StartedAt field, so the summary
 * derives an approximate start time from the Status string ("Up 2 hours").
 * Exact start times still come from inspect in the detail path.
 */

const NOW = Date.parse("2026-12-18T12:00:00.000Z");

test("parseUpStart derives the start time from the Up duration", () => {
  assert.equal(parseUpStart("Up 2 hours", NOW), "2026-12-18T10:00:00.000Z");
  assert.equal(parseUpStart("Up 5 minutes", NOW), "2026-12-18T11:55:00.000Z");
  assert.equal(parseUpStart("Up 30 seconds", NOW), "2026-12-18T11:59:30.000Z");
  assert.equal(parseUpStart("Up 3 days", NOW), "2026-12-15T12:00:00.000Z");
  assert.equal(parseUpStart("Up 2 weeks", NOW), "2026-12-04T12:00:00.000Z");
  assert.equal(parseUpStart("Up 1 month", NOW), "2026-11-18T12:00:00.000Z");
  assert.equal(parseUpStart("Up 1 year", NOW), "2025-12-18T12:00:00.000Z");
});

test("parseUpStart handles healthcheck suffixes and sub-second ups", () => {
  assert.equal(parseUpStart("Up 2 hours (healthy)", NOW), "2026-12-18T10:00:00.000Z");
  assert.equal(parseUpStart("Up 5 minutes (unhealthy)", NOW), "2026-12-18T11:55:00.000Z");
  const lessThanSecond = parseUpStart("Up Less than a second", NOW);
  assert.ok(lessThanSecond !== null);
  assert.ok(Math.abs(Date.parse(lessThanSecond) - NOW) < 2000);
});

test("parseUpStart understands Docker's rounded durations", () => {
  assert.equal(parseUpStart("Up About a minute", NOW), "2026-12-18T11:59:00.000Z");
  assert.equal(parseUpStart("Up About a minute (healthy)", NOW), "2026-12-18T11:59:00.000Z");
  assert.equal(parseUpStart("Up About an hour", NOW), "2026-12-18T11:00:00.000Z");
  assert.equal(parseUpStart("Up About an hour (Paused)", NOW), "2026-12-18T11:00:00.000Z");
});

test("parseUpStart returns null when the container is not running", () => {
  assert.equal(parseUpStart("Exited (0) 2 hours ago", NOW), null);
  assert.equal(parseUpStart("Created", NOW), null);
  assert.equal(parseUpStart("Restarting (1) 3 seconds ago", NOW), null);
  assert.equal(parseUpStart("", NOW), null);
  assert.equal(parseUpStart(null, NOW), null);
  assert.equal(parseUpStart(undefined, NOW), null);
});
