import "./_testEnv";
import test from "node:test";
import assert from "node:assert/strict";
import {
  computeCounterDelta,
  MetricsAggregatorService,
  type HourlyMetricsRow,
  type MetricsAggregatorDeps,
} from "../../src/services/metricsAggregator";
import type { HostConfig } from "../../src/config/hosts";
import type { ContainerStats, ContainerSummary } from "../../src/models/containers";

function makeSummary(overrides: Partial<ContainerSummary> = {}): ContainerSummary {
  return {
    id: "ctr-1",
    hostId: "local",
    provider: "DOCKER",
    name: "web",
    image: "nginx:alpine",
    state: "running",
    status: "Up 1 hour",
    node: "local",
    createdAt: "2026-12-01T00:00:00.000Z",
    labels: {},
    networks: [],
    ports: [],
    composeProject: null,
    ...overrides,
  };
}

function makeStats(overrides: Partial<ContainerStats> = {}): ContainerStats {
  return {
    id: "ctr-1",
    hostId: "local",
    provider: "DOCKER",
    cpuPercent: 10,
    memoryUsage: 100_000_000,
    memoryLimit: 1_000_000_000,
    memoryPercent: 10,
    networkRx: 1_000_000,
    networkTx: 500_000,
    blockRead: 200_000,
    blockWrite: 100_000,
    timestamp: "2026-12-01T12:00:00.000Z",
    ...overrides,
  };
}

test("computeCounterDelta establishes baseline on first sample, computes deltas, and handles counter reset", () => {
  // First sample ever seen: baseline only, 0 delta (never add lifetime total)
  assert.equal(computeCounterDelta(undefined, 9_000_000), 0);
  // Normal increment
  assert.equal(computeCounterDelta(9_000_000, 9_005_000), 5_000);
  // Equal counter
  assert.equal(computeCounterDelta(9_005_000, 9_005_000), 0);
  // Counter reset (container restarted, Docker cgroup counter started from 0 again)
  assert.equal(computeCounterDelta(9_005_000, 1_200), 1_200);
  // Defensive non-finite / negative clamp
  assert.equal(computeCounterDelta(100, -5), 0);
});

test("MetricsAggregatorService accumulates Net/Block deltas instead of summing cumulative totals and preserves baseline across hours", async () => {
  const saved: HourlyMetricsRow[] = [];
  const host: HostConfig = {
    id: "local",
    name: "Local",
    provider: "DOCKER",
    nodeLabel: "local",
    docker: { socketPath: "/var/run/docker.sock" },
  };
  const samples = [
    makeStats({ cpuPercent: 10, networkRx: 1_000_000, networkTx: 500_000, blockRead: 400_000, blockWrite: 200_000 }),
    makeStats({ cpuPercent: 20, networkRx: 1_002_000, networkTx: 501_000, blockRead: 405_000, blockWrite: 203_000 }),
    makeStats({ cpuPercent: 30, networkRx: 1_005_000, networkTx: 504_000, blockRead: 405_000, blockWrite: 210_000 }),
    // Next hour sample after flush (delta should be +3_000 rx from 1_005_000 -> 1_008_000)
    makeStats({ cpuPercent: 15, networkRx: 1_008_000, networkTx: 505_000, blockRead: 406_000, blockWrite: 211_000 }),
  ];
  let idx = 0;

  const deps: MetricsAggregatorDeps = {
    listHosts: () => [{ id: host.id, name: host.name, provider: host.provider, nodeLabel: host.nodeLabel }],
    getHost: () => host,
    listDockerContainers: async () => [makeSummary()],
    getDockerContainerStats: async () => samples[idx++],
    getCadvisorService: () => null,
    saveHourlyRow: async (row) => {
      saved.push(row);
    },
  };

  const svc = new MetricsAggregatorService(deps);
  await svc.collectMetrics();
  await svc.collectMetrics();
  await svc.collectMetrics();
  await svc.aggregateAndSave();

  assert.equal(saved.length, 1);
  assert.equal(saved[0].sampleCount, 3);
  assert.equal(saved[0].avgCpuPercent, "20.00");
  assert.equal(saved[0].maxCpuPercent, "30.00");
  // Deltas: (0 + 2000 + 3000) = 5000, NOT 3,007,000!
  assert.equal(saved[0].totalNetworkRx, "5000");
  assert.equal(saved[0].totalNetworkTx, "4000");
  assert.equal(saved[0].totalBlockRead, "5000");
  assert.equal(saved[0].totalBlockWrite, "10000");

  // Second hour should retain previous baseline (1_005_000 -> 1_008_000 = 3000)
  await svc.collectMetrics();
  await svc.aggregateAndSave();
  assert.equal(saved.length, 2);
  assert.equal(saved[1].totalNetworkRx, "3000");
  assert.equal(saved[1].totalNetworkTx, "1000");
  assert.equal(saved[1].totalBlockRead, "1000");
  assert.equal(saved[1].totalBlockWrite, "1000");
});

test("MetricsAggregatorService overlap guard skips concurrent collectMetrics ticks", async () => {
  let listCalls = 0;
  let releaseFirst!: () => void;
  const gate = new Promise<void>((resolve) => {
    releaseFirst = resolve;
  });

  const host: HostConfig = {
    id: "local",
    name: "Local",
    provider: "DOCKER",
    nodeLabel: "local",
    docker: { socketPath: "/var/run/docker.sock" },
  };

  const deps: MetricsAggregatorDeps = {
    listHosts: () => [{ id: host.id, name: host.name, provider: host.provider, nodeLabel: host.nodeLabel }],
    getHost: () => host,
    listDockerContainers: async () => {
      listCalls++;
      await gate;
      return [];
    },
    getDockerContainerStats: async () => makeStats(),
    getCadvisorService: () => null,
    saveHourlyRow: async () => {},
  };

  const svc = new MetricsAggregatorService(deps);
  const first = svc.collectMetrics();
  const second = svc.collectMetrics(); // must skip immediately
  await second;
  assert.equal(listCalls, 1);
  releaseFirst();
  await first;
});

test("MetricsAggregatorService polls Docker containers with bounded concurrency", async () => {
  const host: HostConfig = {
    id: "local",
    name: "Local",
    provider: "DOCKER",
    nodeLabel: "local",
    docker: { socketPath: "/var/run/docker.sock" },
  };
  const containers = Array.from({ length: 12 }, (_, i) => makeSummary({ id: `ctr-${i}`, name: `svc-${i}` }));

  let inFlight = 0;
  let maxInFlight = 0;

  const deps: MetricsAggregatorDeps = {
    listHosts: () => [{ id: host.id, name: host.name, provider: host.provider, nodeLabel: host.nodeLabel }],
    getHost: () => host,
    listDockerContainers: async () => containers,
    getDockerContainerStats: async (_h, id) => {
      inFlight++;
      maxInFlight = Math.max(maxInFlight, inFlight);
      await new Promise((r) => setTimeout(r, 15));
      inFlight--;
      return makeStats({ id });
    },
    getCadvisorService: () => null,
    saveHourlyRow: async () => {},
  };

  const svc = new MetricsAggregatorService(deps, { dockerConcurrency: 4 });
  await svc.collectMetrics();

  assert.ok(maxInFlight >= 2, `expected concurrent polling, got maxInFlight=${maxInFlight}`);
  assert.ok(maxInFlight <= 4, `expected concurrency <= 4, got maxInFlight=${maxInFlight}`);
});

test("MetricsAggregatorService uses single bulk listContainerStats call on cAdvisor hosts", async () => {
  const host: HostConfig = {
    id: "remote-1",
    name: "Remote 1",
    provider: "CADVISOR_ONLY",
    nodeLabel: "remote-1",
    cadvisorUrl: "http://cadvisor.invalid:8080",
  };
  let bulkCalls = 0;
  let singleCalls = 0;
  const saved: HourlyMetricsRow[] = [];

  const deps: MetricsAggregatorDeps = {
    listHosts: () => [{ id: host.id, name: host.name, provider: host.provider, nodeLabel: host.nodeLabel }],
    getHost: () => host,
    listDockerContainers: async () => [],
    getDockerContainerStats: async () => makeStats(),
    getCadvisorService: () => ({
      listContainers: async () => {
        throw new Error("should use bulk listContainerStats instead");
      },
      getStats: async () => {
        singleCalls++;
        return makeStats();
      },
      listContainerStats: async () => {
        bulkCalls++;
        return [
          {
            container: makeSummary({ id: "/docker/aaa", hostId: "remote-1", provider: "CADVISOR_ONLY", name: "a" }),
            stats: makeStats({ id: "/docker/aaa", hostId: "remote-1", provider: "CADVISOR_ONLY", cpuPercent: 12 }),
          },
          {
            container: makeSummary({ id: "/docker/bbb", hostId: "remote-1", provider: "CADVISOR_ONLY", name: "b" }),
            stats: makeStats({ id: "/docker/bbb", hostId: "remote-1", provider: "CADVISOR_ONLY", cpuPercent: 34 }),
          },
        ];
      },
    }),
    saveHourlyRow: async (row) => {
      saved.push(row);
    },
  };

  const svc = new MetricsAggregatorService(deps);
  await svc.collectMetrics();
  await svc.aggregateAndSave();

  assert.equal(bulkCalls, 1);
  assert.equal(singleCalls, 0);
  assert.equal(saved.length, 2);
});

test("a sample without a known memory limit does not lower the average percent", async () => {
  const saved: HourlyMetricsRow[] = [];
  const host: HostConfig = {
    id: "local",
    name: "Local",
    provider: "DOCKER",
    nodeLabel: "local",
    docker: { socketPath: "/var/run/docker.sock" },
  };
  const samples = [{ memoryLimit: 0, memoryPercent: 0 }, { memoryPercent: 40 }];
  const service = new MetricsAggregatorService({
    listHosts: () => [{ id: host.id, name: host.name, provider: host.provider, nodeLabel: host.nodeLabel }],
    getHost: () => host,
    listDockerContainers: async () => [makeSummary()],
    getDockerContainerStats: async () => makeStats(samples.shift()),
    getCadvisorService: () => null,
    saveHourlyRow: async (row) => void saved.push(row),
  });
  await service.collectMetrics();
  await service.collectMetrics();
  await service.aggregateAndSave();
  assert.deepEqual([saved[0].avgMemoryPercent, saved[0].maxMemoryPercent], ["40.00", "40.00"]);
  samples.push({ memoryLimit: 0, memoryPercent: 0 }); // an hour without any known limit
  await service.collectMetrics();
  await service.aggregateAndSave();
  assert.deepEqual([saved[1].avgMemoryPercent, saved[1].maxMemoryPercent], ["0.00", "0.00"]);
});
