import "./_testEnv";
import test from "node:test";
import assert from "node:assert/strict";
import {
  mergeHourlyRows,
  MetricsAggregatorService,
  upsertHourlyRow,
  type HourlyMetricsRow,
  type MetricsAggregatorDeps,
} from "../../src/services/metricsAggregator";
import { prisma } from "../../src/db/client";
import type { HostConfig } from "../../src/config/hosts";
import type { ContainerStats, ContainerSummary } from "../../src/models/containers";

/**
 * B0: a restart inside an hour must merge into the existing metrics row for
 * that container and hour instead of writing a second row. Averages are
 * weighted by sampleCount, maxima are kept, totals are added. No schema
 * change: the merge happens on the existing columns.
 */

const host: HostConfig = {
  id: "local",
  name: "Local",
  provider: "DOCKER",
  nodeLabel: "local",
  docker: { socketPath: "/var/run/docker.sock" },
};

function makeSummary(): ContainerSummary {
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

function makeRow(overrides: Partial<HourlyMetricsRow> = {}): HourlyMetricsRow {
  return {
    hostId: "local",
    containerId: "ctr-1",
    containerName: "web",
    aggregatedAt: new Date("2026-12-18T10:00:00.000Z"),
    avgCpuPercent: "10.00",
    maxCpuPercent: "20.00",
    avgMemoryPercent: "30.00",
    maxMemoryPercent: "40.00",
    avgMemoryBytes: "100000000",
    maxMemoryBytes: "200000000",
    totalNetworkRx: "1000",
    totalNetworkTx: "2000",
    totalBlockRead: "3000",
    totalBlockWrite: "4000",
    sampleCount: 2,
    ...overrides,
  };
}

test("mergeHourlyRows weights averages by sampleCount, keeps maxima, adds totals", () => {
  const existing = makeRow({ sampleCount: 2, avgCpuPercent: "10.00", maxCpuPercent: "20.00", totalNetworkRx: "1000" });
  const incoming = makeRow({ sampleCount: 1, avgCpuPercent: "40.00", maxCpuPercent: "15.00", totalNetworkRx: "500" });
  const merged = mergeHourlyRows(existing, incoming);
  // (10*2 + 40*1) / 3 = 20
  assert.equal(merged.avgCpuPercent, "20.00");
  // max kept: max(20, 15) = 20
  assert.equal(merged.maxCpuPercent, "20.00");
  // totals added
  assert.equal(merged.totalNetworkRx, "1500");
  assert.equal(merged.sampleCount, 3);
});

test("mergeHourlyRows keeps the higher maximum when the incoming row is lower", () => {
  const existing = makeRow({ maxCpuPercent: "55.00", maxMemoryBytes: "900000000" });
  const incoming = makeRow({ maxCpuPercent: "12.00", maxMemoryBytes: "100000000" });
  const merged = mergeHourlyRows(existing, incoming);
  assert.equal(merged.maxCpuPercent, "55.00");
  assert.equal(merged.maxMemoryBytes, "900000000");
});

test("mergeHourlyRows adds all four counter totals", () => {
  const existing = makeRow({
    totalNetworkRx: "100",
    totalNetworkTx: "200",
    totalBlockRead: "300",
    totalBlockWrite: "400",
  });
  const incoming = makeRow({
    totalNetworkRx: "1",
    totalNetworkTx: "2",
    totalBlockRead: "3",
    totalBlockWrite: "4",
  });
  const merged = mergeHourlyRows(existing, incoming);
  assert.equal(merged.totalNetworkRx, "101");
  assert.equal(merged.totalNetworkTx, "202");
  assert.equal(merged.totalBlockRead, "303");
  assert.equal(merged.totalBlockWrite, "404");
});

/** In-memory stub of prisma.containerMetricsHourly, same pattern as alerts-route.test.ts. */
function stubMetricsTable() {
  assert.ok(prisma, "prisma client is available in tests");
  const store = new Map<number, Record<string, unknown>>();
  let nextId = 1;
  Object.assign(prisma.containerMetricsHourly, {
    findFirst: async ({ where }: { where: { hostId: string; containerId: string; aggregatedAt: Date } }) =>
      Array.from(store.values()).find(
        (r) =>
          r.hostId === where.hostId &&
          r.containerId === where.containerId &&
          (r.aggregatedAt as Date).getTime() === where.aggregatedAt.getTime(),
      ) ?? null,
    create: async ({ data }: { data: Record<string, unknown> }) => {
      const row = { id: nextId++, createdAt: new Date(), ...data };
      store.set(row.id as number, row);
      return row;
    },
    update: async ({ where, data }: { where: { id: number }; data: Record<string, unknown> }) => {
      const row = store.get(where.id);
      assert.ok(row, `row ${where.id} must exist for update`);
      Object.assign(row, data);
      return row;
    },
  });
  return store;
}

function makeDeps(
  saveHourlyRow: (row: HourlyMetricsRow) => Promise<void>,
  stats: () => ContainerStats,
): MetricsAggregatorDeps {
  return {
    listHosts: () => [{ id: host.id, name: host.name, provider: host.provider, nodeLabel: host.nodeLabel }],
    getHost: () => host,
    listDockerContainers: async () => [makeSummary()],
    getDockerContainerStats: async () => stats(),
    getCadvisorService: () => null,
    saveHourlyRow,
  };
}

test("a restart inside the same hour merges into one row instead of writing a second", async () => {
  const store = stubMetricsTable();
  const save = (row: HourlyMetricsRow) => upsertHourlyRow(prisma!, row);

  // "Process 1": two samples in hour 10, then flush (shutdown inside the hour).
  let cpu = 10;
  const svc1 = new MetricsAggregatorService(
    makeDeps(save, () => makeStats({ cpuPercent: cpu })),
    {
      now: () => new Date("2026-12-18T10:05:00.000Z"),
    },
  );
  await svc1.collectMetrics();
  cpu = 20;
  await svc1.collectMetrics();
  await svc1.flush();
  assert.equal(store.size, 1, "first process writes one row");

  // "Restart": a new service instance, same hour, one more sample, flush again.
  const svc2 = new MetricsAggregatorService(
    makeDeps(save, () => makeStats({ cpuPercent: 60 })),
    {
      now: () => new Date("2026-12-18T10:40:00.000Z"),
    },
  );
  await svc2.collectMetrics();
  await svc2.flush();

  assert.equal(store.size, 1, `restart must merge into the existing row, got ${store.size} rows`);
  const row = Array.from(store.values())[0] as unknown as HourlyMetricsRow & { id: number };
  assert.equal(row.sampleCount, 3);
  // weighted average: (mean(10,20)*2 + 60*1)/3 = (15*2 + 60)/3 = 30
  assert.equal(row.avgCpuPercent, "30.00");
  // maximum kept across both processes
  assert.equal(row.maxCpuPercent, "60.00");
});

test("upsertHourlyRow keeps rows of different hours and containers separate", async () => {
  const store = stubMetricsTable();
  await upsertHourlyRow(prisma!, makeRow({ aggregatedAt: new Date("2026-12-18T10:00:00.000Z") }));
  await upsertHourlyRow(prisma!, makeRow({ aggregatedAt: new Date("2026-12-18T11:00:00.000Z") }));
  await upsertHourlyRow(prisma!, makeRow({ containerId: "ctr-2", aggregatedAt: new Date("2026-12-18T10:00:00.000Z") }));
  assert.equal(store.size, 3, "different hour or container must not merge");
  // Saving the same hour+container twice merges into one row.
  await upsertHourlyRow(prisma!, makeRow({ aggregatedAt: new Date("2026-12-18T10:00:00.000Z"), sampleCount: 1 }));
  assert.equal(store.size, 3, "same hour+container must merge, not create");
});
