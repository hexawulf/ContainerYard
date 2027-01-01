import test from "node:test";
import assert from "node:assert/strict";
import { filterAndSortContainers } from "../../src/features/monitoring/dashboardFilters";
import type { ContainerSummary } from "@shared/monitoring";

/**
 * D5: sorting by uptime must use the start time (startedAt), not the creation
 * time, and "desc" must put the longest-running container first.
 */

function makeContainer(overrides: Partial<ContainerSummary> & { id: string }): ContainerSummary {
  return {
    hostId: "local",
    provider: "DOCKER",
    name: overrides.id,
    image: "img",
    state: "running",
    status: "Up 1 hour",
    node: "local",
    createdAt: "2026-12-18T08:00:00.000Z",
    labels: {},
    networks: [],
    ports: [],
    composeProject: null,
    ...overrides,
  } as ContainerSummary;
}

const NO_FILTERS = { name: "", state: "all", label: "", image: "" };

test("D5: uptime sort uses startedAt, not createdAt", () => {
  const now = Date.now();
  // Created recently but restarted 5min ago (short uptime) vs created 3h ago
  // and never restarted (long uptime). By creation time the first container
  // sorts first on desc; by real uptime the second one must.
  const restarted = makeContainer({
    id: "restarted",
    createdAt: new Date(now - 10 * 60e3).toISOString(), // created 10min ago
    startedAt: new Date(now - 5 * 60e3).toISOString(), // restarted 5min ago
  });
  const steady = makeContainer({
    id: "steady",
    createdAt: new Date(now - 3 * 3600e3).toISOString(), // created 3h ago
    startedAt: new Date(now - 3 * 3600e3).toISOString(), // up 3h
  });
  const sorted = filterAndSortContainers([restarted, steady], NO_FILTERS, { field: "uptime", direction: "desc" }, {});
  // Longest uptime first: steady (3h) before restarted (5min).
  assert.deepEqual(
    sorted.map((c) => c.id),
    ["steady", "restarted"],
  );
});

test("D5: uptime desc puts the longest-running first, asc the shortest", () => {
  const now = Date.now();
  const short = makeContainer({
    id: "short",
    createdAt: new Date(now - 3600e3).toISOString(),
    startedAt: new Date(now - 60e3).toISOString(),
  });
  const long = makeContainer({
    id: "long",
    createdAt: new Date(now - 3600e3).toISOString(),
    startedAt: new Date(now - 3000e3).toISOString(),
  });
  const desc = filterAndSortContainers([short, long], NO_FILTERS, { field: "uptime", direction: "desc" }, {});
  assert.deepEqual(
    desc.map((c) => c.id),
    ["long", "short"],
  );
  const asc = filterAndSortContainers([short, long], NO_FILTERS, { field: "uptime", direction: "asc" }, {});
  assert.deepEqual(
    asc.map((c) => c.id),
    ["short", "long"],
  );
});

test("D5: containers without startedAt fall back to createdAt", () => {
  const now = Date.now();
  const old = makeContainer({ id: "old", createdAt: new Date(now - 7200e3).toISOString() });
  const recent = makeContainer({ id: "recent", createdAt: new Date(now - 60e3).toISOString() });
  const sorted = filterAndSortContainers([recent, old], NO_FILTERS, { field: "uptime", direction: "desc" }, {});
  assert.deepEqual(
    sorted.map((c) => c.id),
    ["old", "recent"],
  );
});
