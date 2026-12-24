import { prisma } from "../db/client";
import { listContainers as listDockerContainers, getContainerStats as getDockerContainerStats } from "./docker";
import { getCadvisorService } from "./cadvisor";
import { getHost, listHosts, type HostConfig } from "../config/hosts";
import { mapWithConcurrency } from "../lib/concurrency";
import type { ContainerSummary, ContainerStats } from "../models/containers";
import type { HostSummary } from "@shared/monitoring";
import { log } from "../../vite";

const DEFAULT_DOCKER_CONCURRENCY = 5;
/** Hours kept in memory while they cannot be saved: a day of about 80 containers. */
const MAX_UNSAVED_WINDOWS = 2000;
/** Containers of one host that get a row for the same hour. */
const MAX_WINDOWS_PER_HOUR = 2000;

interface MetricsAccumulator {
  hostId: string;
  containerId: string;
  containerName: string;
  /** UTC hour start of the window these samples belong to (D11: rows carry the hour they measured). */
  windowStart: Date;
  cpuSamples: number[];
  memorySamples: number[];
  memoryBytesSamples: number[];
  networkRxDelta: number;
  networkTxDelta: number;
  blockReadDelta: number;
  blockWriteDelta: number;
  sampleCount: number;
}

interface CounterSnapshot {
  networkRx: number;
  networkTx: number;
  blockRead: number;
  blockWrite: number;
}

export interface HourlyMetricsRow {
  hostId: string;
  containerId: string;
  containerName: string;
  aggregatedAt: Date;
  avgCpuPercent: string;
  maxCpuPercent: string;
  avgMemoryPercent: string;
  maxMemoryPercent: string;
  avgMemoryBytes: string;
  maxMemoryBytes: string;
  totalNetworkRx: string;
  totalNetworkTx: string;
  totalBlockRead: string;
  totalBlockWrite: string;
  sampleCount: number;
}

/** Row shape as read back from the database: the counter totals are nullable. */
type StoredHourlyRow = Omit<HourlyMetricsRow, "totalNetworkRx" | "totalNetworkTx" | "totalBlockRead" | "totalBlockWrite"> & {
  totalNetworkRx: string | null;
  totalNetworkTx: string | null;
  totalBlockRead: string | null;
  totalBlockWrite: string | null;
};

/**
 * Merge a freshly aggregated row into the row already stored for the same
 * container and hour (B0: a restart inside an hour must not write a second
 * row). Averages are weighted by sampleCount, maxima are kept, counter
 * totals are added, sampleCount is added. No schema change: the merge only
 * rewrites the existing columns.
 */
export function mergeHourlyRows(existing: StoredHourlyRow, incoming: HourlyMetricsRow): HourlyMetricsRow {
  const oldCount = existing.sampleCount;
  const newCount = incoming.sampleCount;
  const total = oldCount + newCount;

  const weighted = (oldValue: string, newValue: string, digits: number): string => {
    const oldN = Number(oldValue);
    const newN = Number(newValue);
    if (total <= 0 || !Number.isFinite(oldN) || !Number.isFinite(newN)) return newValue;
    return ((oldN * oldCount + newN * newCount) / total).toFixed(digits);
  };
  const weightedInt = (oldValue: string, newValue: string): string => {
    const oldN = Number(oldValue);
    const newN = Number(newValue);
    if (total <= 0 || !Number.isFinite(oldN) || !Number.isFinite(newN)) return newValue;
    return Math.round((oldN * oldCount + newN * newCount) / total).toString();
  };
  const maxOf = (oldValue: string, newValue: string, digits: number): string => {
    const oldN = Number(oldValue);
    const newN = Number(newValue);
    const best = Math.max(Number.isFinite(oldN) ? oldN : -Infinity, Number.isFinite(newN) ? newN : -Infinity);
    return best.toFixed(digits);
  };
  const maxOfInt = (oldValue: string, newValue: string): string => {
    const oldN = Number(oldValue);
    const newN = Number(newValue);
    const best = Math.max(Number.isFinite(oldN) ? oldN : -Infinity, Number.isFinite(newN) ? newN : -Infinity);
    return Math.round(best).toString();
  };
  const add = (oldValue: string | null, newValue: string | null): string => {
    const oldN = Number(oldValue ?? 0);
    const newN = Number(newValue ?? 0);
    return Math.round((Number.isFinite(oldN) ? oldN : 0) + (Number.isFinite(newN) ? newN : 0)).toString();
  };

  return {
    hostId: incoming.hostId,
    containerId: incoming.containerId,
    containerName: incoming.containerName,
    aggregatedAt: incoming.aggregatedAt,
    avgCpuPercent: weighted(existing.avgCpuPercent, incoming.avgCpuPercent, 2),
    maxCpuPercent: maxOf(existing.maxCpuPercent, incoming.maxCpuPercent, 2),
    avgMemoryPercent: weighted(existing.avgMemoryPercent, incoming.avgMemoryPercent, 2),
    maxMemoryPercent: maxOf(existing.maxMemoryPercent, incoming.maxMemoryPercent, 2),
    avgMemoryBytes: weightedInt(existing.avgMemoryBytes, incoming.avgMemoryBytes),
    maxMemoryBytes: maxOfInt(existing.maxMemoryBytes, incoming.maxMemoryBytes),
    totalNetworkRx: add(existing.totalNetworkRx, incoming.totalNetworkRx),
    totalNetworkTx: add(existing.totalNetworkTx, incoming.totalNetworkTx),
    totalBlockRead: add(existing.totalBlockRead, incoming.totalBlockRead),
    totalBlockWrite: add(existing.totalBlockWrite, incoming.totalBlockWrite),
    sampleCount: total,
  };
}

type MetricsTable = {
  findFirst: (args: {
    where: { hostId: string; containerId: string; aggregatedAt: Date };
  }) => Promise<(StoredHourlyRow & { id: number }) | null>;
  create: (args: { data: HourlyMetricsRow }) => Promise<unknown>;
  update: (args: { where: { id: number }; data: HourlyMetricsRow }) => Promise<unknown>;
};

/**
 * Save one hourly row, merging into the stored row when one already exists
 * for the same host, container and hour (the restart-inside-an-hour case).
 * Exported so tests can drive it against a stubbed table.
 */
export async function upsertHourlyRow(client: { containerMetricsHourly: MetricsTable }, row: HourlyMetricsRow): Promise<void> {
  const existing = await client.containerMetricsHourly.findFirst({
    where: { hostId: row.hostId, containerId: row.containerId, aggregatedAt: row.aggregatedAt },
  });
  if (existing) {
    await client.containerMetricsHourly.update({
      where: { id: existing.id },
      data: mergeHourlyRows(existing, row),
    });
  } else {
    await client.containerMetricsHourly.create({ data: row });
  }
}

interface CadvisorMetricsSource {
  listContainers(host: HostConfig): Promise<ContainerSummary[]>;
  getStats(host: HostConfig, containerId: string): Promise<ContainerStats>;
  listContainerStats(host: HostConfig): Promise<Array<{ container: ContainerSummary; stats: ContainerStats }>>;
}

export interface MetricsAggregatorDeps {
  listHosts: () => HostSummary[];
  getHost: (id: string) => HostConfig;
  listDockerContainers: (host: HostConfig) => Promise<ContainerSummary[]>;
  getDockerContainerStats: (host: HostConfig, containerId: string) => Promise<ContainerStats>;
  getCadvisorService: (host: HostConfig) => CadvisorMetricsSource | null;
  saveHourlyRow: (row: HourlyMetricsRow) => Promise<void>;
}

/**
 * Compute bytes transferred since the previous sample for a monotonic cgroup
 * counter (Docker/cAdvisor networkRx/Tx and blockRead/Write).
 *
 * - First observation (`previous === undefined`): returns 0 so the container's
 *   lifetime counter is never misattributed to a single polling minute.
 * - Normal increment (`current >= previous`): returns `current - previous`.
 * - Counter reset (`current < previous`, e.g. container recreated/restarted):
 *   returns `current` (bytes transferred since reset).
 */
export function computeCounterDelta(previous: number | undefined, current: number): number {
  if (!Number.isFinite(current) || current < 0) return 0;
  if (previous === undefined || !Number.isFinite(previous) || previous < 0) return 0;
  if (current >= previous) return current - previous;
  return current;
}

const defaultDeps: MetricsAggregatorDeps = {
  listHosts,
  getHost,
  listDockerContainers,
  getDockerContainerStats,
  getCadvisorService,
  saveHourlyRow: async (row) => {
    if (!prisma) return;
    await upsertHourlyRow(prisma, row);
  },
};

/** UTC hour start of the instant `d` — hour buckets are stored timezone-independent. */
function startOfUtcHour(d: Date): Date {
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), d.getUTCHours()));
}

export class MetricsAggregatorService {
  private interval: NodeJS.Timeout | null = null;
  private collectionInterval: NodeJS.Timeout | null = null;
  /** An hour is saved within this time after it ends. */
  private aggregationIntervalMs = 5 * 60 * 1000;
  private metricsAccumulators = new Map<string, MetricsAccumulator>();
  /** Windows whose hour ended while their container kept running; saved by the next aggregation. */
  private closedAccumulators: MetricsAccumulator[] = [];
  private openedWindows = new Map<string, { hour: number; count: number }>();
  private lastCounters = new Map<string, CounterSnapshot>();
  private isCollecting = false;
  /** The save that runs now; a shutdown and the next save wait for it. */
  private saving: Promise<void> = Promise.resolve();
  private readonly deps: MetricsAggregatorDeps;
  private readonly dockerConcurrency: number;
  private readonly now: () => Date;

  constructor(
    deps: MetricsAggregatorDeps = defaultDeps,
    options: { dockerConcurrency?: number; now?: () => Date } = {},
  ) {
    this.deps = deps;
    this.dockerConcurrency = options.dockerConcurrency ?? DEFAULT_DOCKER_CONCURRENCY;
    this.now = options.now ?? (() => new Date());
  }

  async start() {
    if (this.interval) {
      log("Metrics aggregator already running");
      return;
    }

    if (this.deps === defaultDeps && !prisma) {
      log("Metrics aggregator not started - DATABASE_URL not configured");
      return;
    }

    log("Starting metrics aggregator service...");

    this.startMetricsCollection();

    this.interval = setInterval(() => {
      this.saveCompletedHours().catch((error) => {
        log("Error aggregating metrics", "error", error);
      });
    }, this.aggregationIntervalMs);

    log("Metrics aggregator started");
  }

  stop() {
    if (this.collectionInterval) {
      clearInterval(this.collectionInterval);
      this.collectionInterval = null;
    }
    if (this.interval) {
      clearInterval(this.interval);
      this.interval = null;
    }
    log("Metrics aggregator stopped");
  }

  /**
   * Saves the accumulated partial hour before a shutdown, so a restart does
   * not lose the metrics collected so far (D10). No-op when nothing was
   * collected since the last aggregation.
   */
  async flush(): Promise<void> {
    await this.saving;
    const hasSamples = [...this.closedAccumulators, ...Array.from(this.metricsAccumulators.values())].some(
      (a) => a.sampleCount > 0,
    );
    if (!hasSamples) return;
    await this.aggregateAndSave();
  }

  private startMetricsCollection() {
    this.collectionInterval = setInterval(() => {
      this.collectMetrics().catch((error) => {
        log("Error collecting metrics", "error", error);
      });
    }, 60 * 1000);

    this.collectMetrics().catch((error) => {
      log("Error in initial metrics collection", "error", error);
    });
  }

  async collectMetrics() {
    if (this.isCollecting) {
      return;
    }
    this.isCollecting = true;
    try {
      const hostSummaries = this.deps.listHosts();

      await Promise.allSettled(
        hostSummaries.map(async (hostSummary) => {
          try {
            const host = this.deps.getHost(hostSummary.id);

            if (host.provider === "DOCKER") {
              const containers = await this.deps.listDockerContainers(host);
              const runningContainers = containers.filter((c) => c.state === "running");

              await mapWithConcurrency(
                runningContainers,
                this.dockerConcurrency,
                async (container) => {
                  try {
                    const stats = await this.deps.getDockerContainerStats(host, container.id);
                    if (stats) {
                      this.accumulateMetrics(container, stats);
                    }
                  } catch (error) {
                    log(`Error collecting stats for container ${container.id}`, "error", error);
                  }
                },
              );
              return;
            }

            // CADVISOR_ONLY: single /subcontainers fetch returns every container + stats.
            const service = this.deps.getCadvisorService(host);
            if (!service) {
              log(`cAdvisor service unavailable for host ${host.id}`, "warn");
              return;
            }
            const entries = await service.listContainerStats(host);
            for (const { container, stats } of entries) {
              if (container.state === "running" && stats) {
                this.accumulateMetrics(container, stats);
              }
            }
          } catch (error) {
            log(`Error collecting metrics from host ${hostSummary.id}`, "error", error);
          }
        }),
      );
    } catch (error) {
      log("Error in collectMetrics", "error", error);
    } finally {
      this.isCollecting = false;
    }
  }

  private accumulateMetrics(container: ContainerSummary, stats: ContainerStats) {
    // One odd value would turn the averages of the whole hour into NaN.
    if (![stats.cpuPercent, stats.memoryPercent, stats.memoryUsage].every(Number.isFinite)) return;

    const key = `${container.hostId}:${container.id}`;
    const windowStart = startOfUtcHour(this.now());

    const open = this.metricsAccumulators.get(key);
    if (open && open.windowStart.getTime() !== windowStart.getTime()) {
      this.closedAccumulators.push(open);
      this.metricsAccumulators.delete(key);
    }

    if (!this.metricsAccumulators.has(key)) {
      if (!this.mayOpenWindow(container.hostId, windowStart)) return;
      this.metricsAccumulators.set(key, {
        hostId: container.hostId,
        containerId: container.id,
        containerName: container.name,
        windowStart,
        cpuSamples: [],
        memorySamples: [],
        memoryBytesSamples: [],
        networkRxDelta: 0,
        networkTxDelta: 0,
        blockReadDelta: 0,
        blockWriteDelta: 0,
        sampleCount: 0,
      });
    }

    const prev = this.lastCounters.get(key);
    const currRx = Number.isFinite(stats.networkRx) ? Math.max(0, stats.networkRx) : 0;
    const currTx = Number.isFinite(stats.networkTx) ? Math.max(0, stats.networkTx) : 0;
    const currRead = Number.isFinite(stats.blockRead) ? Math.max(0, stats.blockRead) : 0;
    const currWrite = Number.isFinite(stats.blockWrite) ? Math.max(0, stats.blockWrite) : 0;

    const accumulator = this.metricsAccumulators.get(key)!;
    accumulator.containerName = container.name;
    accumulator.cpuSamples.push(stats.cpuPercent);
    // Bytes without a known limit say nothing about percent; a 0 would lower the average.
    if (stats.memoryLimit > 0 || stats.memoryUsage <= 0) accumulator.memorySamples.push(stats.memoryPercent);
    accumulator.memoryBytesSamples.push(stats.memoryUsage);
    accumulator.networkRxDelta += computeCounterDelta(prev?.networkRx, currRx);
    accumulator.networkTxDelta += computeCounterDelta(prev?.networkTx, currTx);
    accumulator.blockReadDelta += computeCounterDelta(prev?.blockRead, currRead);
    accumulator.blockWriteDelta += computeCounterDelta(prev?.blockWrite, currWrite);
    accumulator.sampleCount++;

    this.lastCounters.set(key, {
      networkRx: currRx,
      networkTx: currTx,
      blockRead: currRead,
      blockWrite: currWrite,
    });
  }

  /** False when a host already has MAX_WINDOWS_PER_HOUR containers in this hour: made-up ids would fill the table. */
  private mayOpenWindow(hostId: string, windowStart: Date): boolean {
    const hour = windowStart.getTime();
    let opened = this.openedWindows.get(hostId);
    if (opened?.hour !== hour) this.openedWindows.set(hostId, (opened = { hour, count: 0 }));
    if (++opened.count === MAX_WINDOWS_PER_HOUR + 1) {
      log(`Host ${hostId} has more than ${MAX_WINDOWS_PER_HOUR} containers in this hour; no metrics are kept for the others`, "warn");
    }
    return opened.count <= MAX_WINDOWS_PER_HOUR;
  }

  /**
   * The hourly timer: saves every hour that has ended and leaves the running
   * one open, so an app started at 10:40 does not write two rows per hour.
   */
  async saveCompletedHours(): Promise<void> {
    await this.aggregateAndSave(startOfUtcHour(this.now()));
  }

  /** Saves the collected windows; with `before`, only those that started earlier. */
  aggregateAndSave(before?: Date): Promise<void> {
    this.saving = this.saving.then(() => this.saveWindows(before));
    return this.saving;
  }

  private async saveWindows(before?: Date): Promise<void> {
    if (this.deps === defaultDeps && !prisma) return;
    try {
      // Taken out before the first await, so samples collected meanwhile are kept.
      const due = this.closedAccumulators;
      this.closedAccumulators = [];
      for (const [key, accumulator] of Array.from(this.metricsAccumulators)) {
        if (before && accumulator.windowStart.getTime() >= before.getTime()) continue;
        due.push(accumulator);
        this.metricsAccumulators.delete(key);
      }
      if (due.length === 0) return;
      log(`Aggregating ${due.length} hourly metric windows...`);

      const activeKeys = new Set<string>(this.metricsAccumulators.keys());

      for (const accumulator of due) {
        if (accumulator.sampleCount === 0) {
          continue;
        }
        const key = `${accumulator.hostId}:${accumulator.containerId}`;
        activeKeys.add(key);

        try {
          const avgCpu = this.average(accumulator.cpuSamples);
          const maxCpu = Math.max(...accumulator.cpuSamples);
          const avgMemory = this.average(accumulator.memorySamples);
          const maxMemory = Math.max(0, ...accumulator.memorySamples);
          const avgMemoryBytes = this.average(accumulator.memoryBytesSamples);
          const maxMemoryBytes = Math.max(...accumulator.memoryBytesSamples);

          await this.deps.saveHourlyRow({
            hostId: accumulator.hostId,
            containerId: accumulator.containerId,
            containerName: accumulator.containerName,
            // D11: the row carries the hour the samples were measured in,
            // not the hour this aggregation happened to run in.
            aggregatedAt: accumulator.windowStart,
            avgCpuPercent: avgCpu.toFixed(2),
            maxCpuPercent: maxCpu.toFixed(2),
            avgMemoryPercent: avgMemory.toFixed(2),
            maxMemoryPercent: maxMemory.toFixed(2),
            avgMemoryBytes: Math.round(avgMemoryBytes).toString(),
            maxMemoryBytes: Math.round(maxMemoryBytes).toString(),
            totalNetworkRx: Math.round(accumulator.networkRxDelta).toString(),
            totalNetworkTx: Math.round(accumulator.networkTxDelta).toString(),
            totalBlockRead: Math.round(accumulator.blockReadDelta).toString(),
            totalBlockWrite: Math.round(accumulator.blockWriteDelta).toString(),
            sampleCount: accumulator.sampleCount,
          });

          log(`Saved hourly metrics for ${accumulator.containerName}`);
        } catch (error) {
          log(`Error saving metrics for container ${key}`, "error", error);
          // Tried again with the next save, unless the database has been gone for long.
          if (this.closedAccumulators.length < MAX_UNSAVED_WINDOWS) this.closedAccumulators.push(accumulator);
        }
      }

      // Drop baselines for containers that produced no samples since the last run.
      for (const key of Array.from(this.lastCounters.keys())) {
        if (!activeKeys.has(key)) {
          this.lastCounters.delete(key);
        }
      }

      log("Metrics aggregation completed");
    } catch (error) {
      log("Error in aggregateAndSave", "error", error);
    }
  }

  private average(numbers: number[]): number {
    if (numbers.length === 0) return 0;
    return numbers.reduce((a, b) => a + b, 0) / numbers.length;
  }
}

export const metricsAggregator = new MetricsAggregatorService();
