import "./_testEnv";
import test from "node:test";
import assert from "node:assert/strict";
import {
  MetricsAggregatorService,
  type HourlyMetricsRow,
  type MetricsAggregatorDeps,
} from "../../src/services/metricsAggregator";
import type { HostConfig } from "../../src/config/hosts";
import type { ContainerStats, ContainerSummary } from "../../src/models/containers";

/**
 * D11: hourly rows must carry the hour they MEASURED, not the hour they were
 * saved in. D10: a clean shutdown must flush the partial hour instead of
 * losing it.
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

function makeStats(): ContainerStats {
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
  };
}

function makeDeps(saved: HourlyMetricsRow[]): MetricsAggregatorDeps {
  return {
    listHosts: () => [{ id: host.id, name: host.name, provider: host.provider, nodeLabel: host.nodeLabel }],
    getHost: () => host,
    listDockerContainers: async () => [makeSummary()],
    getDockerContainerStats: async () => makeStats(),
    getCadvisorService: () => null,
    saveHourlyRow: async (row) => {
      saved.push(row);
    },
  };
}

test("D11: hourly rows are stamped with the hour the samples were measured", async () => {
  const saved: HourlyMetricsRow[] = [];
  let current = new Date("2026-12-18T10:05:00.000Z");
  const svc = new MetricsAggregatorService(makeDeps(saved), { now: () => current });

  await svc.collectMetrics(); // sample in hour 10
  current = new Date("2026-12-18T10:35:00.000Z");
  await svc.collectMetrics(); // another sample in hour 10
  current = new Date("2026-12-18T11:00:00.000Z");
  await svc.aggregateAndSave(); // saved during hour 11

  assert.equal(saved.length, 1);
  assert.equal(
    saved[0].aggregatedAt.toISOString(),
    "2026-12-18T10:00:00.000Z",
    "row must carry the hour it measured (10:00), not the hour it was saved (11:00)",
  );
  assert.equal(saved[0].sampleCount, 2);
});

test("D10: flush() saves the partial hour so a shutdown loses nothing", async () => {
  const saved: HourlyMetricsRow[] = [];
  const svc = new MetricsAggregatorService(makeDeps(saved));
  await svc.collectMetrics();
  await svc.flush();
  assert.equal(saved.length, 1, "flush must save the accumulated partial hour");
  assert.equal(saved[0].sampleCount, 1);
});

test("D10: flush() with no samples saves nothing", async () => {
  const saved: HourlyMetricsRow[] = [];
  const svc = new MetricsAggregatorService(makeDeps(saved));
  await svc.flush();
  assert.equal(saved.length, 0);
});

test("D11: samples on both sides of an hour boundary go to their own rows", async () => {
  const saved: HourlyMetricsRow[] = [];
  let current = new Date("2026-12-18T10:40:00.000Z");
  const svc = new MetricsAggregatorService(makeDeps(saved), { now: () => current });

  await svc.collectMetrics(); // hour 10
  current = new Date("2026-12-18T11:05:00.000Z");
  await svc.collectMetrics(); // hour 11
  current = new Date("2026-12-18T11:40:00.000Z");
  await svc.saveCompletedHours(); // the hourly timer of an app started at 10:40
  assert.deepEqual(
    saved.map((r) => [r.aggregatedAt.toISOString(), r.sampleCount]),
    [["2026-12-18T10:00:00.000Z", 1]],
    "the running hour is not saved yet, so one hour never gets two rows",
  );

  current = new Date("2026-12-18T11:50:00.000Z");
  await svc.collectMetrics(); // hour 11 again
  current = new Date("2026-12-18T12:40:00.000Z");
  await svc.saveCompletedHours();
  assert.deepEqual(
    saved.map((r) => [r.aggregatedAt.toISOString(), r.sampleCount]),
    [
      ["2026-12-18T10:00:00.000Z", 1],
      ["2026-12-18T11:00:00.000Z", 2],
    ],
  );
});

test("D10: flush() saves completed hours and the running one", async () => {
  const saved: HourlyMetricsRow[] = [];
  let current = new Date("2026-12-18T10:59:00.000Z");
  const svc = new MetricsAggregatorService(makeDeps(saved), { now: () => current });
  await svc.collectMetrics();
  current = new Date("2026-12-18T11:01:00.000Z");
  await svc.collectMetrics();
  await svc.flush();
  assert.deepEqual(
    saved.map((r) => r.aggregatedAt.toISOString()),
    ["2026-12-18T10:00:00.000Z", "2026-12-18T11:00:00.000Z"],
  );
});
