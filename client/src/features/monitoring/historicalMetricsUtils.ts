export type MetricsTimeRange = "1" | "7" | "30" | "90";

export interface HistoricalMetricsRow {
  aggregatedAt: string;
  avgCpuPercent: string;
  maxCpuPercent: string;
  avgMemoryPercent: string;
  maxMemoryPercent: string;
  avgMemoryBytes: string;
  maxMemoryBytes: string;
  totalNetworkRx?: string | null;
  totalNetworkTx?: string | null;
  totalBlockRead?: string | null;
  totalBlockWrite?: string | null;
}

export interface HistoricalChartPoint {
  time: string;
  fullTime: string;
  cpuAvg: number;
  cpuMax: number;
  memoryAvg: number;
  memoryMax: number;
  netRxMB: number | null;
  netTxMB: number | null;
  blockReadMB: number | null;
  blockWriteMB: number | null;
}

const BYTES_PER_MB = 1024 * 1024;

export function buildMetricsHistoryPath(
  hostId: string,
  containerId: string,
  days: MetricsTimeRange,
): string {
  return `/api/hosts/${encodeURIComponent(hostId)}/containers/${encodeURIComponent(containerId)}/metrics/history?days=${days}`;
}

export function buildMetricsExportPath(
  hostId: string,
  containerId: string,
  days: MetricsTimeRange,
  format: "csv" | "json",
): string {
  return `/api/hosts/${encodeURIComponent(hostId)}/containers/${encodeURIComponent(containerId)}/metrics/export/csv?days=${days}&format=${format}`;
}

export function formatMetricTimeLabel(iso: string, days: MetricsTimeRange): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;

  if (days === "1") {
    return date.toLocaleTimeString("en-US", {
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    });
  }
  if (days === "7") {
    return date.toLocaleString("en-US", {
      month: "short",
      day: "numeric",
      hour: "2-digit",
      hour12: false,
    });
  }
  return date.toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
  });
}

function parseNullableMB(raw: string | null | undefined): number | null {
  if (raw === null || raw === undefined || raw === "") return null;
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 0) return null;
  return Number((n / BYTES_PER_MB).toFixed(2));
}

export function toHistoricalChartPoints(
  rows: HistoricalMetricsRow[] | undefined,
  days: MetricsTimeRange,
): HistoricalChartPoint[] {
  if (!Array.isArray(rows) || rows.length === 0) return [];

  return rows.map((metric) => {
    const date = new Date(metric.aggregatedAt);
    const fullTime = Number.isNaN(date.getTime())
      ? metric.aggregatedAt
      : date.toLocaleString("en-US", {
          month: "short",
          day: "numeric",
          hour: "2-digit",
          minute: "2-digit",
          hour12: false,
        });

    return {
      time: formatMetricTimeLabel(metric.aggregatedAt, days),
      fullTime,
      cpuAvg: parseFloat(metric.avgCpuPercent) || 0,
      cpuMax: parseFloat(metric.maxCpuPercent) || 0,
      memoryAvg: parseFloat(metric.avgMemoryPercent) || 0,
      memoryMax: parseFloat(metric.maxMemoryPercent) || 0,
      netRxMB: parseNullableMB(metric.totalNetworkRx),
      netTxMB: parseNullableMB(metric.totalNetworkTx),
      blockReadMB: parseNullableMB(metric.totalBlockRead),
      blockWriteMB: parseNullableMB(metric.totalBlockWrite),
    };
  });
}

export function buildMetricsFirstPath(hostId: string, containerId: string): string {
  return `/api/hosts/${encodeURIComponent(hostId)}/containers/${encodeURIComponent(containerId)}/metrics/history/first`;
}

/**
 * Why the history chart is empty. The chart must say which of the three it
 * is (no database, no data in this range yet, or an error) instead of a bare
 * "no data". Pure function so the wording is unit-tested.
 */
export function emptyHistoryMessage(input: {
  dbAvailable: boolean;
  error: boolean;
  /** Undefined while the first-row answer is still loading. */
  firstAggregatedAt?: string | null;
  /** The first-row request itself failed, so there is no answer to wait for. */
  firstRowFailed?: boolean;
}): string {
  if (!input.dbAvailable) {
    return "Historical metrics need the database. This server runs without one, so no history is recorded.";
  }
  if (input.error) {
    return "Could not load historical metrics. Check the server log, then try again.";
  }
  if (input.firstRowFailed) {
    return "No data in this range yet. Could not look up when records start.";
  }
  if (input.firstAggregatedAt === undefined) {
    return "No data in this range yet. Checking when records start…";
  }
  if (input.firstAggregatedAt === null) {
    return "No hourly rows recorded for this container yet. The first row is written after the first full hour of metrics.";
  }
  const when = new Date(input.firstAggregatedAt);
  const label = Number.isNaN(when.getTime())
    ? input.firstAggregatedAt
    : when.toLocaleString("en-US", { hour12: false });
  return `No data in this range yet. The first hourly row for this container was recorded on ${label}. Rows are written once an hour.`;
}
