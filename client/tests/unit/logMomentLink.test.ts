import test from "node:test";
import assert from "node:assert/strict";
import { buildLogMomentUrl, parseLogMomentParams } from "../../src/lib/logMomentLink";

test("buildLogMomentUrl and parseLogMomentParams round-trip host, container, timestamp, and filters", () => {
  const url = buildLogMomentUrl("https://containeryard.org/dashboard", {
    hostId: "edge-01",
    containerId: "abc123def456",
    timestamp: "2026-12-01T14:00:00.000Z",
    filters: "ERROR timeout",
  });

  const parsed = new URL(url);
  assert.equal(parsed.pathname, "/dashboard");
  assert.equal(parsed.searchParams.get("host"), "edge-01");
  assert.equal(parsed.searchParams.get("container"), "abc123def456");
  assert.equal(parsed.searchParams.get("timestamp"), "2026-12-01T14:00:00.000Z");
  assert.equal(parsed.searchParams.get("filters"), "ERROR timeout");

  const moment = parseLogMomentParams(parsed.search);
  assert.deepEqual(moment, {
    hostId: "edge-01",
    containerId: "abc123def456",
    timestamp: "2026-12-01T14:00:00.000Z",
    filters: "ERROR timeout",
  });
});

test("parseLogMomentParams returns null when container or timestamp is absent", () => {
  assert.equal(parseLogMomentParams(""), null);
  assert.equal(parseLogMomentParams("?container=abc"), null);
  assert.equal(parseLogMomentParams("?timestamp=2026-12-01T14:00:00.000Z"), null);

  // Backwards-compatible link without host param still parses
  assert.deepEqual(
    parseLogMomentParams("?container=abc&timestamp=2026-12-01T14:00:00.000Z"),
    {
      hostId: null,
      containerId: "abc",
      timestamp: "2026-12-01T14:00:00.000Z",
      filters: null,
    },
  );
});
