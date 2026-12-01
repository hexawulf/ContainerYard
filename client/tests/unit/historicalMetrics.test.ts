import test from "node:test";
import assert from "node:assert/strict";
import {
  buildMetricsHistoryPath,
  buildMetricsExportPath,
  formatMetricTimeLabel,
  toHistoricalChartPoints,
} from "../../src/features/monitoring/historicalMetricsUtils";

test("buildMetricsHistoryPath passes ?days= and encodes cAdvisor container IDs", () => {
  assert.equal(
    buildMetricsHistoryPath("local", "abc123", "30"),
    "/api/hosts/local/containers/abc123/metrics/history?days=30",
  );
  assert.equal(
    buildMetricsHistoryPath("nas-1", "/system.slice/docker-0123.scope", "1"),
    "/api/hosts/nas-1/containers/%2Fsystem.slice%2Fdocker-0123.scope/metrics/history?days=1",
  );
  assert.equal(
    buildMetricsExportPath("nas-1", "/system.slice/docker-0123.scope", "90", "csv"),
    "/api/hosts/nas-1/containers/%2Fsystem.slice%2Fdocker-0123.scope/metrics/export/csv?days=90&format=csv",
  );
});

test("formatMetricTimeLabel preserves hourly resolution instead of collapsing same-day hours", () => {
  const h1 = formatMetricTimeLabel("2026-12-01T01:00:00.000Z", "1");
  const h2 = formatMetricTimeLabel("2026-12-01T14:00:00.000Z", "1");
  assert.notEqual(h1, h2);

  const w1 = formatMetricTimeLabel("2026-12-01T01:00:00.000Z", "7");
  const w2 = formatMetricTimeLabel("2026-12-01T14:00:00.000Z", "7");
  assert.notEqual(w1, w2);
});

test("toHistoricalChartPoints preserves null I/O columns without coercing to 0 or NaN", () => {
  const points = toHistoricalChartPoints(
    [
      {
        aggregatedAt: "2026-12-01T12:00:00.000Z",
        avgCpuPercent: "12.50",
        maxCpuPercent: "42.00",
        avgMemoryPercent: "30.00",
        maxMemoryPercent: "35.00",
        avgMemoryBytes: "104857600",
        maxMemoryBytes: "125829120",
        totalNetworkRx: null,
        totalNetworkTx: null,
        totalBlockRead: null,
        totalBlockWrite: null,
      },
      {
        aggregatedAt: "2026-12-01T13:00:00.000Z",
        avgCpuPercent: "15.00",
        maxCpuPercent: "50.00",
        avgMemoryPercent: "31.00",
        maxMemoryPercent: "36.00",
        avgMemoryBytes: "104857600",
        maxMemoryBytes: "125829120",
        totalNetworkRx: String(2 * 1024 * 1024),
        totalNetworkTx: String(1 * 1024 * 1024),
        totalBlockRead: String(512 * 1024),
        totalBlockWrite: String(256 * 1024),
      },
    ],
    "1",
  );

  assert.equal(points.length, 2);
  assert.equal(points[0].netRxMB, null);
  assert.equal(points[0].netTxMB, null);
  assert.equal(points[0].blockReadMB, null);
  assert.equal(points[0].blockWriteMB, null);

  assert.equal(points[1].netRxMB, 2);
  assert.equal(points[1].netTxMB, 1);
  assert.equal(points[1].blockReadMB, 0.5);
  assert.equal(points[1].blockWriteMB, 0.25);
});
