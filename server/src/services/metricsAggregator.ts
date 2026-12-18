import { prisma } from "../db/client";
import { listContainers as listDockerContainers, getContainerStats as getDockerContainerStats } from "./docker";
import { getCadvisorService } from "./cadvisor";
import { getHost, listHosts, type HostConfig } from "../config/hosts";
import { mapWithConcurrency } from "../lib/concurrency";
import type { ContainerSummary, ContainerStats } from "../models/containers";
import type { HostSummary } from "@shared/monitoring";

const DEFAULT_DOCKER_CONCURRENCY = 5;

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

export interface CadvisorMetricsSource {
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
    await prisma.containerMetricsHourly.create({ data: row });
  },
};

/** UTC hour start of the instant `d` — hour buckets are stored timezone-independent. */
function startOfUtcHour(d: Date): Date {
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), d.getUTCHours()));
}

export class MetricsAggregatorService {
  private interval: NodeJS.Timeout | null = null;
  private collectionInterval: NodeJS.Timeout | null = null;
  private aggregationIntervalMs = 60 * 60 * 1000; // 1 hour
  private metricsAccumulators = new Map<string, MetricsAccumulator>();
  private lastCounters = new Map<string, CounterSnapshot>();
  private isCollecting = false;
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
      console.log("Metrics aggregator already running");
      return;
    }

    if (this.deps === defaultDeps && !prisma) {
      console.log("Metrics aggregator not started - DATABASE_URL not configured");
      return;
    }

    console.log("Starting metrics aggregator service...");

    this.startMetricsCollection();

    this.interval = setInterval(() => {
      this.aggregateAndSave().catch((error) => {
        console.error("Error aggregating metrics:", error);
      });
    }, this.aggregationIntervalMs);

    console.log("Metrics aggregator started");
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
    console.log("Metrics aggregator stopped");
  }

  /**
   * Saves the accumulated partial hour before a shutdown, so a restart does
   * not lose the metrics collected so far (D10). No-op when nothing was
   * collected since the last aggregation.
   */
  async flush(): Promise<void> {
    const hasSamples = Array.from(this.metricsAccumulators.values()).some((a) => a.sampleCount > 0);
    if (!hasSamples) return;
    await this.aggregateAndSave();
  }

  private startMetricsCollection() {
    this.collectionInterval = setInterval(() => {
      this.collectMetrics().catch((error) => {
        console.error("Error collecting metrics:", error);
      });
    }, 60 * 1000);

    this.collectMetrics().catch((error) => {
      console.error("Error in initial metrics collection:", error);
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
                    console.error(`Error collecting stats for container ${container.id}:`, error);
                  }
                },
              );
              return;
            }

            // CADVISOR_ONLY: single /subcontainers fetch returns every container + stats.
            const service = this.deps.getCadvisorService(host);
            if (!service) {
              console.warn(`cAdvisor service unavailable for host ${host.id}`);
              return;
            }
            const entries = await service.listContainerStats(host);
            for (const { container, stats } of entries) {
              if (container.state === "running" && stats) {
                this.accumulateMetrics(container, stats);
              }
            }
          } catch (error) {
            console.error(`Error collecting metrics from host ${hostSummary.id}:`, error);
          }
        }),
      );
    } catch (error) {
      console.error("Error in collectMetrics:", error);
    } finally {
      this.isCollecting = false;
    }
  }

  private accumulateMetrics(container: ContainerSummary, stats: ContainerStats) {
    const key = `${container.hostId}:${container.id}`;

    if (!this.metricsAccumulators.has(key)) {
      this.metricsAccumulators.set(key, {
        hostId: container.hostId,
        containerId: container.id,
        containerName: container.name,
        windowStart: startOfUtcHour(this.now()),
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
    accumulator.memorySamples.push(stats.memoryPercent);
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

  async aggregateAndSave() {
    if (this.deps === defaultDeps && !prisma) return;
    try {
      console.log(`Aggregating metrics for ${this.metricsAccumulators.size} containers...`);

      const entries = Array.from(this.metricsAccumulators.entries());
      const activeKeys = new Set<string>();

      for (const [key, accumulator] of entries) {
        if (accumulator.sampleCount === 0) {
          continue;
        }
        activeKeys.add(key);

        try {
          const avgCpu = this.average(accumulator.cpuSamples);
          const maxCpu = Math.max(...accumulator.cpuSamples);
          const avgMemory = this.average(accumulator.memorySamples);
          const maxMemory = Math.max(...accumulator.memorySamples);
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

          console.log(`Saved hourly metrics for ${accumulator.containerName}`);
        } catch (error) {
          console.error(`Error saving metrics for container ${key}:`, error);
        }
      }

      // Drop baselines for containers that produced no samples in this hour.
      for (const key of Array.from(this.lastCounters.keys())) {
        if (!activeKeys.has(key)) {
          this.lastCounters.delete(key);
        }
      }

      this.metricsAccumulators.clear();
      console.log("Metrics aggregation completed");
    } catch (error) {
      console.error("Error in aggregateAndSave:", error);
    }
  }

  private average(numbers: number[]): number {
    if (numbers.length === 0) return 0;
    return numbers.reduce((a, b) => a + b, 0) / numbers.length;
  }
}

export const metricsAggregator = new MetricsAggregatorService();
