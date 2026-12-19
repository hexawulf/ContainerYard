import { Router } from "express";
import { prisma } from "../db/client";

const router = Router();

/**
 * Largest metrics window a request may ask for. Matches the 90-day trend
 * history the schema documents and the UI offers; each request loads every
 * hourly row in the window, so a 365-day window was a memory/CPU sink.
 */
export const MAX_METRICS_DAYS = 90;

export function safeParseInt(value: string | undefined, fallback: number, max = 10000): number {
  if (!value) return fallback;
  const n = parseInt(value, 10);
  return Number.isNaN(n) ? fallback : Math.min(Math.max(n, 1), max);
}

/**
 * Quotes a CSV field and neutralises spreadsheet formulas: a field that starts
 * with = + - @ TAB or CR is prefixed with a single quote (OWASP CSV injection
 * guidance), because container names can come from a remote cAdvisor.
 */
export function escapeCsvField(value: string): string {
  const safe = /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
  if (/[",\n\r]/.test(safe)) {
    return `"${safe.replace(/"/g, '""')}"`;
  }
  return safe;
}

function safeFilenameToken(value: string): string {
  return value.replace(/[^a-zA-Z0-9_.-]/g, "_").slice(0, 64) || "metrics";
}

// Get historical metrics for a specific container
router.get("/:hostId/containers/:containerId/metrics/history", async (req, res, next) => {
  if (!prisma) return res.json([]);
  try {
    const { hostId, containerId } = req.params;
    const days = safeParseInt(req.query.days as string, 7, MAX_METRICS_DAYS);

    const cutoffDate = new Date();
    cutoffDate.setDate(cutoffDate.getDate() - days);

    const metrics = await prisma.containerMetricsHourly.findMany({
      where: {
        hostId,
        containerId,
        aggregatedAt: { gte: cutoffDate },
      },
      orderBy: { aggregatedAt: "asc" },
    });

    res.json(metrics);
  } catch (error) {
    next(error);
  }
});

// First hourly row ever recorded for a container. The history chart asks for
// it only when the requested range is empty, so it can say when data starts
// instead of showing a bare "no data".
router.get("/:hostId/containers/:containerId/metrics/history/first", async (req, res, next) => {
  if (!prisma) return res.json({ firstAggregatedAt: null });
  try {
    const { hostId, containerId } = req.params;
    const first = await prisma.containerMetricsHourly.findFirst({
      where: { hostId, containerId },
      orderBy: { aggregatedAt: "asc" },
      select: { aggregatedAt: true },
    });
    res.json({ firstAggregatedAt: first ? first.aggregatedAt.toISOString() : null });
  } catch (error) {
    next(error);
  }
});

// Get aggregated metrics summary for all containers
router.get("/:hostId/metrics/export/csv", async (req, res, next) => {
  try {
    const { hostId } = req.params;
    const days = safeParseInt(req.query.days as string, 7, MAX_METRICS_DAYS);
    const format = req.query.format || 'csv';

    const cutoffDate = new Date();
    cutoffDate.setDate(cutoffDate.getDate() - days);

    const metrics = prisma
      ? await prisma.containerMetricsHourly.findMany({
          where: {
            hostId,
            aggregatedAt: { gte: cutoffDate },
          },
          orderBy: { aggregatedAt: "asc" },
        })
      : [];

    if (format === 'json') {
      res.setHeader('Content-Type', 'application/json');
      res.setHeader('Content-Disposition', `attachment; filename="metrics-${safeFilenameToken(hostId)}-${Date.now()}.json"`);
      res.json(metrics);
      return;
    }

    const csvHeader = [
      'Container ID',
      'Container Name',
      'Timestamp',
      'Avg CPU %',
      'Max CPU %',
      'Avg Memory %',
      'Max Memory %',
      'Avg Memory (Bytes)',
      'Max Memory (Bytes)',
      'Network Rx',
      'Network Tx',
      'Block Read',
      'Block Write',
      'Sample Count'
    ].join(',');

    const csvRows = metrics.map((metric) => [
      escapeCsvField(metric.containerId),
      escapeCsvField(metric.containerName),
      escapeCsvField(metric.aggregatedAt.toISOString()),
      metric.avgCpuPercent,
      metric.maxCpuPercent,
      metric.avgMemoryPercent,
      metric.maxMemoryPercent,
      metric.avgMemoryBytes,
      metric.maxMemoryBytes,
      metric.totalNetworkRx ?? '',
      metric.totalNetworkTx ?? '',
      metric.totalBlockRead ?? '',
      metric.totalBlockWrite ?? '',
      metric.sampleCount
    ].join(','));

    const csvContent = [csvHeader, ...csvRows].join('\n');

    res.setHeader('Content-Type', 'text/csv');
    res.setHeader('Content-Disposition', `attachment; filename="metrics-${safeFilenameToken(hostId)}-${Date.now()}.csv"`);
    res.send(csvContent);
  } catch (error) {
    next(error);
  }
});

// Export container-specific metrics as CSV
router.get("/:hostId/containers/:containerId/metrics/export/csv", async (req, res, next) => {
  try {
    const { hostId, containerId } = req.params;
    const days = safeParseInt(req.query.days as string, 7, MAX_METRICS_DAYS);
    const format = req.query.format || 'csv';

    const cutoffDate = new Date();
    cutoffDate.setDate(cutoffDate.getDate() - days);

    const metrics = prisma
      ? await prisma.containerMetricsHourly.findMany({
          where: {
            hostId,
            containerId,
            aggregatedAt: { gte: cutoffDate },
          },
          orderBy: { aggregatedAt: "asc" },
        })
      : [];

    if (format === 'json') {
      res.setHeader('Content-Type', 'application/json');
      res.setHeader('Content-Disposition', `attachment; filename="container-metrics-${safeFilenameToken(containerId)}-${Date.now()}.json"`);
      res.json(metrics);
      return;
    }

    const csvHeader = [
      'Timestamp',
      'Avg CPU %',
      'Max CPU %',
      'Avg Memory %',
      'Max Memory %',
      'Avg Memory (Bytes)',
      'Max Memory (Bytes)',
      'Network Rx',
      'Network Tx',
      'Block Read',
      'Block Write',
      'Sample Count'
    ].join(',');

    const csvRows = metrics.map((metric) => [
      escapeCsvField(metric.aggregatedAt.toISOString()),
      metric.avgCpuPercent,
      metric.maxCpuPercent,
      metric.avgMemoryPercent,
      metric.maxMemoryPercent,
      metric.avgMemoryBytes,
      metric.maxMemoryBytes,
      metric.totalNetworkRx ?? '',
      metric.totalNetworkTx ?? '',
      metric.totalBlockRead ?? '',
      metric.totalBlockWrite ?? '',
      metric.sampleCount
    ].join(','));

    const csvContent = [csvHeader, ...csvRows].join('\n');

    res.setHeader('Content-Type', 'text/csv');
    res.setHeader('Content-Disposition', `attachment; filename="container-metrics-${safeFilenameToken(containerId)}-${Date.now()}.csv"`);
    res.send(csvContent);
  } catch (error) {
    next(error);
  }
});

export { router as metricsRouter };
