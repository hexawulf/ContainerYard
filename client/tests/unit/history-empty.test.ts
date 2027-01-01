import test from "node:test";
import assert from "node:assert/strict";
import { emptyHistoryMessage, buildMetricsFirstPath } from "../../src/features/monitoring/historicalMetricsUtils";

/**
 * B7: an empty history chart says WHY it is empty — no database, no data in
 * this range yet (with the time of the first hourly row), or an error —
 * instead of a bare "no data".
 */

test("no database says the server runs without one", () => {
  const msg = emptyHistoryMessage({ dbAvailable: false, error: false, firstAggregatedAt: null });
  assert.match(msg, /need the database/);
  assert.match(msg, /without one/);
});

test("an error says the load failed and to try again", () => {
  const msg = emptyHistoryMessage({ dbAvailable: true, error: true });
  assert.match(msg, /Could not load historical metrics/);
});

test("an empty range with no rows at all says when the first row appears", () => {
  const msg = emptyHistoryMessage({ dbAvailable: true, error: false, firstAggregatedAt: null });
  assert.match(msg, /No hourly rows recorded/);
  assert.match(msg, /first full hour/);
});

test("an empty range with older rows names the time of the first hourly row", () => {
  const msg = emptyHistoryMessage({
    dbAvailable: true,
    error: false,
    firstAggregatedAt: "2026-12-18T10:00:00.000Z",
  });
  assert.match(msg, /No data in this range yet/);
  assert.match(msg, /first hourly row/);
  assert.match(msg, /2026/); // the recorded date appears in the message
});

test("while the first-row answer loads, the message says it is checking", () => {
  const msg = emptyHistoryMessage({ dbAvailable: true, error: false, firstAggregatedAt: undefined });
  assert.match(msg, /Checking when records start/);
});

test("a failed first-row lookup ends the checking state", () => {
  const msg = emptyHistoryMessage({
    dbAvailable: true,
    error: false,
    firstAggregatedAt: undefined,
    firstRowFailed: true,
  });
  assert.match(msg, /No data in this range yet/);
  assert.match(msg, /Could not look up/);
  assert.doesNotMatch(msg, /Checking/);
});

test("an unparseable first-row time is shown verbatim, not as Invalid Date", () => {
  const msg = emptyHistoryMessage({ dbAvailable: true, error: false, firstAggregatedAt: "not-a-date" });
  assert.match(msg, /not-a-date/);
  assert.doesNotMatch(msg, /Invalid Date/);
});

test("buildMetricsFirstPath encodes host and container", () => {
  assert.equal(buildMetricsFirstPath("local", "a b/c"), "/api/hosts/local/containers/a%20b%2Fc/metrics/history/first");
});
