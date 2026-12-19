import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { Router, type NextFunction, type Response } from "express";
import rateLimit from "express-rate-limit";
import type { ContainerMetricsHourly } from "@prisma/client";
import { prisma } from "../db/client";
import { errorInfo } from "../lib/httpError";
import { rateLimitKey } from "../lib/rateLimitKey";
import { log } from "../../vite";

const router = Router();

/**
 * Largest metrics window a request may ask for. Matches the 90-day trend
 * history the schema documents and the UI offers; a request reads the window
 * one day at a time, so a 365-day window was a memory/CPU sink.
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

// Get historical metrics for a specific container. The rows are read one day
// per query and streamed out as JSON, exactly like the exports: many parallel
// 90-day requests never hold a whole window in memory at once, and the answer
// is identical to the old single-query answer (hourly rows are unique per
// container and hour, so the order is the same).
router.get("/:hostId/containers/:containerId/metrics/history", async (req, res, next) => {
  if (!prisma) return res.json([]);
  try {
    const { hostId, containerId } = req.params;
    const days = safeParseInt(req.query.days as string, 7, MAX_METRICS_DAYS);

    const cutoffDate = new Date();
    cutoffDate.setDate(cutoffDate.getDate() - days);

    // Pull the first chunk before writing anything: a database error on the
    // very first day must answer 500 like the old single-query code did, not
    // a 200 with a truncated body.
    const chunks = hourlyRows({ hostId, containerId }, cutoffDate);
    let firstChunk: IteratorResult<ContainerMetricsHourly[]>;
    try {
      firstChunk = await chunks.next();
    } catch (error) {
      next(error);
      return;
    }
    res.status(200);
    res.setHeader("content-type", "application/json; charset=utf-8");
    res.write("[");
    let first = true;
    const writeRows = (rows: ContainerMetricsHourly[]) => {
      for (const row of rows) {
        if (!first) res.write(",");
        first = false;
        res.write(JSON.stringify(row));
      }
    };
    if (!firstChunk.done) writeRows(firstChunk.value);
    try {
      for await (const rows of { [Symbol.asyncIterator]: () => chunks }) {
        writeRows(rows);
      }
    } catch (error) {
      if (res.headersSent) res.end();
      else next(error);
      return;
    }
    res.end("]");
  } catch (error) {
    if (res.headersSent) res.end();
    else next(error);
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

const DAY_MS = 24 * 60 * 60 * 1000;

const exportRateLimiter = rateLimit({
  windowMs: 60 * 1000,
  keyGenerator: rateLimitKey,
  max: 20,
  standardHeaders: "draft-7",
  legacyHeaders: false,
  message: { error: "Too many metrics exports. Please wait a minute." },
});

/** Hourly rows since `since`, oldest first, one day per step: a fleet's 90 days never sit in memory at once. */
async function* hourlyRows(
  where: { hostId: string; containerId?: string },
  since: Date,
): AsyncGenerator<ContainerMetricsHourly[]> {
  if (!prisma) return;
  for (let from = since.getTime(), last = false; !last; from += DAY_MS) {
    last = from + DAY_MS > Date.now();
    const rows = await prisma.containerMetricsHourly.findMany({
      where: { ...where, aggregatedAt: { gte: new Date(from), ...(last ? {} : { lt: new Date(from + DAY_MS) }) } },
      orderBy: [{ aggregatedAt: "asc" }, { id: "asc" }],
    });
    if (rows.length > 0) yield rows;
  }
}

interface ExportFormat {
  header: string[];
  line(row: ContainerMetricsHourly): Array<string | number>;
}

const VALUE_COLUMNS: ExportFormat = {
  header: [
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
    'Sample Count',
  ],
  line: (row) => [
    escapeCsvField(row.aggregatedAt.toISOString()),
    row.avgCpuPercent,
    row.maxCpuPercent,
    row.avgMemoryPercent,
    row.maxMemoryPercent,
    row.avgMemoryBytes,
    row.maxMemoryBytes,
    row.totalNetworkRx ?? '',
    row.totalNetworkTx ?? '',
    row.totalBlockRead ?? '',
    row.totalBlockWrite ?? '',
    row.sampleCount,
  ],
};

const HOST_COLUMNS: ExportFormat = {
  header: ['Container ID', 'Container Name', ...VALUE_COLUMNS.header],
  line: (row) => [escapeCsvField(row.containerId), escapeCsvField(row.containerName), ...VALUE_COLUMNS.line(row)],
};

async function* csvChunks(steps: AsyncIterable<ContainerMetricsHourly[]>, format: ExportFormat): AsyncGenerator<string> {
  yield format.header.join(',');
  for await (const rows of steps) yield rows.map((row) => `\n${format.line(row).join(',')}`).join('');
}

async function* jsonChunks(steps: AsyncIterable<ContainerMetricsHourly[]>): AsyncGenerator<string> {
  let separator = '[';
  for await (const rows of steps) {
    yield separator + rows.map((row) => JSON.stringify(row)).join(',');
    separator = ',';
  }
  yield separator === '[' ? '[]' : ']';
}

/** Sends the rows as a download, at the speed the client reads. */
async function sendExport(
  res: Response,
  next: NextFunction,
  request: { where: { hostId: string; containerId?: string }; days: unknown; json: boolean; format: ExportFormat; name: string },
): Promise<void> {
  try {
    const since = new Date();
    since.setDate(since.getDate() - safeParseInt(request.days as string, 7, MAX_METRICS_DAYS));
    const steps = hourlyRows(request.where, since);
    // The first step runs before the headers go out, so a broken database still answers 500.
    const first = await steps.next();
    const rows = (async function* () {
      if (!first.done) yield first.value;
      yield* steps;
    })();

    res.setHeader('Content-Type', request.json ? 'application/json; charset=utf-8' : 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${request.name}-${Date.now()}.${request.json ? 'json' : 'csv'}"`);
    const chunks = request.json ? jsonChunks(rows) : csvChunks(rows, request.format);
    await pipeline(Readable.from(chunks, { highWaterMark: 1 }), res);
  } catch (error) {
    if (!res.headersSent) return next(error);
    // The client left, or the database failed half way: the download is cut off.
    if (errorInfo(error).code !== "ERR_STREAM_PREMATURE_CLOSE") log("Metrics export failed", "error", error);
  }
}

// Export the metrics of all containers of a host (CSV, or JSON with ?format=json)
router.get("/:hostId/metrics/export/csv", exportRateLimiter, async (req, res, next) => {
  const hostId = String(req.params.hostId);
  await sendExport(res, next, {
    where: { hostId },
    days: req.query.days,
    json: req.query.format === 'json',
    format: HOST_COLUMNS,
    name: `metrics-${safeFilenameToken(hostId)}`,
  });
});

// Export the metrics of one container
router.get("/:hostId/containers/:containerId/metrics/export/csv", exportRateLimiter, async (req, res, next) => {
  const hostId = String(req.params.hostId);
  const containerId = String(req.params.containerId);
  await sendExport(res, next, {
    where: { hostId, containerId },
    days: req.query.days,
    json: req.query.format === 'json',
    format: VALUE_COLUMNS,
    name: `container-metrics-${safeFilenameToken(containerId)}`,
  });
});

export { router as metricsRouter };
