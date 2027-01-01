import test from "node:test";
import assert from "node:assert/strict";
import { filterAndSortContainers, mergeSummaryStats } from "../../src/features/monitoring/dashboardFilters";
import type { ContainerSummary, ContainerStats } from "@shared/monitoring";

function makeContainer(overrides: Partial<ContainerSummary>): ContainerSummary {
  return {
    id: "c1",
    hostId: "local",
    provider: "DOCKER",
    name: "app",
    image: "nginx:alpine",
    state: "running",
    status: "Up 1h",
    node: "Local",
    createdAt: "2026-12-01T00:00:00.000Z",
    labels: {},
    networks: [],
    ports: [],
    composeProject: null,
    ...overrides,
  };
}

test("filterAndSortContainers filters by name and sorts by CPU/Memory across all rows", () => {
  const list = [
    makeContainer({ id: "a", name: "redis-cache" }),
    makeContainer({ id: "b", name: "api-gateway" }),
    makeContainer({ id: "c", name: "api-worker" }),
  ];

  const filtered = filterAndSortContainers(
    list,
    { name: "API", state: "all", label: "", image: "" },
    { field: "name", direction: "asc" },
    {},
  );
  assert.deepEqual(
    filtered.map((c) => c.name),
    ["api-gateway", "api-worker"],
  );

  const stats: Record<string, ContainerStats | undefined> = {
    a: {
      id: "a",
      hostId: "local",
      provider: "DOCKER",
      cpuPercent: 5,
      memoryUsage: 10,
      memoryLimit: 100,
      memoryPercent: 10,
      networkRx: 0,
      networkTx: 0,
      blockRead: 0,
      blockWrite: 0,
      timestamp: "",
    },
    b: {
      id: "b",
      hostId: "local",
      provider: "DOCKER",
      cpuPercent: 40,
      memoryUsage: 20,
      memoryLimit: 100,
      memoryPercent: 20,
      networkRx: 0,
      networkTx: 0,
      blockRead: 0,
      blockWrite: 0,
      timestamp: "",
    },
    c: {
      id: "c",
      hostId: "local",
      provider: "DOCKER",
      cpuPercent: 15,
      memoryUsage: 80,
      memoryLimit: 100,
      memoryPercent: 80,
      networkRx: 0,
      networkTx: 0,
      blockRead: 0,
      blockWrite: 0,
      timestamp: "",
    },
  };

  const byCpuDesc = filterAndSortContainers(
    list,
    { name: "", state: "all", label: "", image: "" },
    { field: "cpu", direction: "desc" },
    stats,
  );
  assert.deepEqual(
    byCpuDesc.map((c) => c.id),
    ["b", "c", "a"],
  );

  const byMemDesc = filterAndSortContainers(
    list,
    { name: "", state: "all", label: "", image: "" },
    { field: "memory", direction: "desc" },
    stats,
  );
  assert.deepEqual(
    byMemDesc.map((c) => c.id),
    ["c", "b", "a"],
  );
});

test("memory sorts by bytes, as the list shows it, and not by the share of each limit", () => {
  const stat = (id: string, memoryUsage: number, memoryLimit: number): ContainerStats => ({
    id,
    hostId: "local",
    provider: "DOCKER",
    cpuPercent: 0,
    memoryUsage,
    memoryLimit,
    memoryPercent: memoryLimit ? (memoryUsage / memoryLimit) * 100 : 0,
    networkRx: 0,
    networkTx: 0,
    blockRead: 0,
    blockWrite: 0,
    timestamp: "",
  });
  const list = ["small-but-full", "large", "no-limit", "stopped"].map((id) => makeContainer({ id, name: id }));
  // 90 % of a small limit, 10 % of a large one, and one without a limit (0 %).
  const stats = {
    "small-but-full": stat("small-but-full", 90, 100),
    large: stat("large", 1000, 10_000),
    "no-limit": stat("no-limit", 500, 0),
  };
  const order = (direction: string) =>
    filterAndSortContainers(
      list,
      { name: "", state: "all", label: "", image: "" },
      { field: "memory", direction },
      stats,
    ).map((c) => c.id);
  assert.deepEqual(order("desc"), ["large", "no-limit", "small-but-full", "stopped"]);
  assert.deepEqual(order("asc"), ["stopped", "small-but-full", "no-limit", "large"]);
});

test("mergeSummaryStats seeds all containers from host summary and overlays fresher polled stats", () => {
  const merged = mergeSummaryStats(
    {
      a: { cpuPct: 12.5, memPct: 22.0, memBytes: 220, memLimitBytes: 1000 },
      b: { cpuPct: 4.0, memPct: 10.0, memBytes: 100, memLimitBytes: 1000 },
    },
    {
      "local:a": [
        {
          id: "a",
          hostId: "local",
          provider: "DOCKER",
          cpuPercent: 18.2,
          memoryUsage: 250,
          memoryLimit: 1000,
          memoryPercent: 25.0,
          networkRx: 0,
          networkTx: 0,
          blockRead: 0,
          blockWrite: 0,
          timestamp: "2026-12-01T12:00:00Z",
        },
      ],
    },
    "local",
    "DOCKER",
  );

  assert.equal(merged.a?.cpuPercent, 18.2);
  assert.equal(merged.b?.cpuPercent, 4.0);
  assert.equal(merged.b?.memoryPercent, 10.0);

  // When activeContainerId is 'b', stale statsHistory for 'a' must not overwrite fresh summary stats.
  const mergedWithActive = mergeSummaryStats(
    {
      a: { cpuPct: 12.5, memPct: 22.0, memBytes: 220, memLimitBytes: 1000 },
      b: { cpuPct: 4.0, memPct: 10.0, memBytes: 100, memLimitBytes: 1000 },
    },
    {
      "local:a": [
        {
          id: "a",
          hostId: "local",
          provider: "DOCKER",
          cpuPercent: 99.9,
          memoryUsage: 999,
          memoryLimit: 1000,
          memoryPercent: 99.9,
          networkRx: 0,
          networkTx: 0,
          blockRead: 0,
          blockWrite: 0,
          timestamp: "2026-12-01T11:00:00Z",
        },
      ],
    },
    "local",
    "DOCKER",
    "b",
  );
  assert.equal(mergedWithActive.a?.cpuPercent, 12.5);
});
