// client/src/demo/derive.ts
// Pure functions of (world, now). No timers here; the streams own theirs.
// The numbers agree with each other because every view reads through these
// functions: the cards are the sum of the rows, the detail panel equals the
// row, and the chart ends at the current value.

import type {
  ContainerDetail,
  ContainerSummary,
  DiskUsage,
  DanglingImages,
  HostProvider,
  NormalizedStats,
  StackSummary,
} from "@shared/monitoring";
import type { HistoricalMetricsRow } from "@/features/monitoring/historicalMetricsUtils";
import { runtimeMs } from "./logs";
import { randAt, hashString, stableId } from "./rng";
import { DEMO_HOST_LOCAL, DEMO_HOST_NAS } from "./fleet";
import type { DemoContainer, DemoNasContainer, DemoWorld } from "./types";

const MB = 1048576;

/** Smooth, repeatable load curve around the base value (same shape as the README data). */
function wave(tSec: number, k: number): number {
  return Math.sin(tSec / 19 + k) * 0.16 + Math.sin(tSec / 6.3 + k * 2) * 0.1 + Math.sin(tSec / 2.9 + k * 5) * 0.06;
}

function statusText(c: DemoContainer, now: number): string {
  if (c.state === "running" || c.state === "paused") {
    const h = Math.floor((now - Date.parse(c.startedAt ?? c.createdAt)) / 3600000);
    const m = Math.floor(((now - Date.parse(c.startedAt ?? c.createdAt)) / 60000) % 60);
    const up = h > 48 ? `Up ${Math.round(h / 24)} days` : `Up ${h} hours${m ? ` ${m} minutes` : ""}`;
    return c.state === "paused" ? `${up} (Paused)` : up;
  }
  if (c.state === "exited")
    return `Exited (${c.exitCode ?? 0}) ${c.exitedAt ? timeAgo(now, Date.parse(c.exitedAt)) : ""} ago`;
  return c.state;
}

function timeAgo(now: number, then: number): string {
  const min = Math.max(1, Math.round((now - then) / 60000));
  if (min < 60) return `${min} minutes`;
  const h = Math.round(min / 60);
  return h < 48 ? `${h} hours` : `${Math.round(h / 24)} days`;
}

function containerSummary(world: DemoWorld, now: number, c: DemoContainer): ContainerSummary {
  return {
    id: c.id,
    hostId: c.hostId,
    provider: "DOCKER",
    name: c.name,
    image: c.image,
    state: c.state,
    status: statusText(c, now),
    node: c.hostId,
    createdAt: c.createdAt,
    labels: c.labels,
    networks: c.networks,
    ports: c.ports,
    composeProject: c.project,
    health: c.health,
    startedAt: c.startedAt,
  };
}

function nasSummary(world: DemoWorld, c: DemoNasContainer): ContainerSummary {
  return {
    id: c.id,
    hostId: DEMO_HOST_NAS,
    provider: "CADVISOR_ONLY",
    name: c.name,
    image: c.image,
    state: "running",
    status: "Up 8 days",
    node: DEMO_HOST_NAS,
    createdAt: new Date(world.bootedAt - 8 * 86400000).toISOString(),
    labels: {},
    networks: [],
    ports: [],
    composeProject: null,
    health: null,
    startedAt: new Date(world.bootedAt - 8 * 86400000).toISOString(),
  };
}

export function listContainers(world: DemoWorld, now: number, hostId: string): ContainerSummary[] {
  if (hostId === DEMO_HOST_NAS) return world.nas.map((c) => nasSummary(world, c));
  if (hostId !== DEMO_HOST_LOCAL) return [];
  return world.containers.map((c) => containerSummary(world, now, c));
}

export function findContainer(world: DemoWorld, hostId: string, containerId: string): DemoContainer | undefined {
  if (hostId !== DEMO_HOST_LOCAL) return undefined;
  return world.containers.find((c) => c.id === containerId);
}

export function containerDetail(
  world: DemoWorld,
  now: number,
  hostId: string,
  containerId: string,
): ContainerDetail | null {
  const c = findContainer(world, hostId, containerId);
  if (!c) return null;
  const s = containerSummary(world, now, c);
  return {
    ...s,
    command:
      c.kind === "db" ? "postgres" : c.kind === "cache" ? "redis-server" : `/${c.image.split(":")[0].split("/").pop()}`,
    env: [
      { key: "PATH", value: "/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin" },
      { key: "NODE_ENV", value: "production" },
      { key: "PORT", value: String(c.ports[0]?.privatePort ?? "8080") },
    ],
    mounts: c.state === "running" ? [{ source: "/srv/shop/data", destination: "/data", mode: "rw", rw: true }] : [],
  };
}

/** Live stats of one container; the single source for row, cards, detail and chart. */
export function statsFor(world: DemoWorld, now: number, c: DemoContainer): NormalizedStats {
  const running = c.state === "running";
  const paused = c.state === "paused";
  const k = hashString(c.name) % 97;
  const t = now / 1000;
  // While stopped or paused the counters stay where they are, like Docker.
  const sinceStart = runtimeMs(c, now) / 1000;
  // A paused container uses no CPU but keeps its memory, like Docker stats.
  const cpu = running ? Math.max(0.1, c.cpuBase * (1 + wave(t, k))) : 0;
  const mem = running || paused ? c.memMB * (1 + wave(t / 4, k) / 4) : 0;
  return {
    cpuPct: +cpu.toFixed(1),
    memPct: c.limitMB ? +((mem / c.limitMB) * 100).toFixed(1) : 0,
    memBytes: Math.round(mem * MB),
    memLimitBytes: c.limitMB * MB,
    blkRead: Math.round(sinceStart * 21000 + Math.sin(sinceStart / 8) * 60000 + 4e6),
    blkWrite: Math.round(sinceStart * 34000 + Math.cos(sinceStart / 10) * 90000 + 9e6),
    netRx: Math.round(sinceStart * 48000 + Math.sin(sinceStart / 9) * 160000 + 3e7),
    netTx: Math.round(sinceStart * 91000 + Math.cos(sinceStart / 7) * 210000 + 5e7),
    ts: new Date(now).toISOString(),
    stopped: !running && !paused,
  };
}

function nasStats(world: DemoWorld, now: number, c: DemoNasContainer): NormalizedStats {
  const k = hashString(c.name) % 89;
  const t = now / 1000;
  const cpu = Math.max(0.1, c.cpuBase * (1 + wave(t, k)));
  return {
    cpuPct: +cpu.toFixed(1),
    memPct: +((c.memMB / c.limitMB) * 100).toFixed(1),
    memBytes: c.memMB * MB,
    memLimitBytes: c.limitMB * MB,
    blkRead: 0,
    blkWrite: 0,
    netRx: 12e6,
    netTx: 4e6,
    ts: new Date(now).toISOString(),
  };
}

export function statsForAny(
  world: DemoWorld,
  now: number,
  hostId: string,
  containerId: string,
): NormalizedStats | null {
  if (hostId === DEMO_HOST_NAS) {
    const c = world.nas.find((n) => n.id === containerId);
    return c ? nasStats(world, now, c) : null;
  }
  const c = findContainer(world, hostId, containerId);
  return c ? statsFor(world, now, c) : null;
}

export interface DemoHostSummary {
  totalCpu: number;
  memUsed: number;
  topCpu: Array<{ name: string; id: string; state: string; cpuPct: number; memBytes: number; memLimit: number }>;
  topMem: Array<{ name: string; id: string; state: string; cpuPct: number; memBytes: number; memLimit: number }>;
  byContainer: Record<string, { cpuPct: number; memPct: number; memBytes: number; memLimitBytes: number }>;
  containers: number;
}

/** The cards: the sum of the rows, computed from the same statsFor as the list. */
export function summaryFor(world: DemoWorld, now: number, hostId: string): DemoHostSummary {
  const rows =
    hostId === DEMO_HOST_NAS
      ? world.nas.map((c) => ({ name: c.name, id: c.id, state: "running", s: nasStats(world, now, c) }))
      : world.containers
          .filter((c) => c.state === "running" || c.state === "paused")
          .map((c) => ({ name: c.name, id: c.id, state: c.state, s: statsFor(world, now, c) }));
  const strip = (r: { name: string; id: string; state: string; s: NormalizedStats }) => ({
    name: r.name,
    id: r.id,
    state: r.state,
    cpuPct: r.s.cpuPct,
    memBytes: r.s.memBytes,
    memLimit: r.s.memLimitBytes ?? 0,
  });
  return {
    totalCpu: rows.length ? rows.reduce((a, r) => a + r.s.cpuPct, 0) / rows.length : 0,
    memUsed: rows.reduce((a, r) => a + r.s.memBytes, 0),
    topCpu: [...rows]
      .sort((a, b) => b.s.cpuPct - a.s.cpuPct)
      .slice(0, 5)
      .map(strip),
    topMem: [...rows]
      .sort((a, b) => b.s.memBytes - a.s.memBytes)
      .slice(0, 5)
      .map(strip),
    byContainer: Object.fromEntries(
      rows.map((r) => [
        r.id,
        { cpuPct: r.s.cpuPct, memPct: r.s.memPct, memBytes: r.s.memBytes, memLimitBytes: r.s.memLimitBytes ?? 0 },
      ]),
    ),
    containers: rows.length,
  };
}

/** Compose stacks of a host, grouped exactly like server/src/models/stacks.ts. */
export function stacksFor(
  world: DemoWorld,
  now: number,
  hostId: string,
): { stacks: StackSummary[]; standaloneContainers: ContainerSummary[] } {
  const list = listContainers(world, now, hostId);
  const byProject = new Map<string, ContainerSummary[]>();
  const standalone: ContainerSummary[] = [];
  for (const c of list) {
    const p = c.composeProject ?? c.labels["com.docker.compose.project"];
    if (!p) {
      standalone.push(c);
      continue;
    }
    const arr = byProject.get(p) ?? [];
    arr.push(c);
    byProject.set(p, arr);
  }
  const stacks: StackSummary[] = Array.from(byProject.entries()).map(([name, containers]) => {
    const running = containers.filter((c) => c.state === "running").length;
    const stopped = containers.filter((c) => c.state === "exited" || c.state === "created").length;
    const restarting = containers.filter((c) => c.state === "restarting").length;
    const paused = containers.filter((c) => c.state === "paused").length;
    const unhealthy = containers.some((c) => c.health === "unhealthy");
    const healthyCount = containers.filter((c) => c.health === "healthy").length;
    return {
      name,
      containers,
      containerCount: containers.length,
      runningCount: running,
      stoppedCount: stopped,
      restartingCount: restarting,
      pausedCount: paused,
      healthStatus: unhealthy
        ? "unhealthy"
        : healthyCount === containers.length && containers.length > 0
          ? "healthy"
          : containers.length > 0
            ? "partial"
            : "unknown",
    };
  });
  return { stacks, standaloneContainers: standalone };
}

/**
 * Hourly history for the chart. Deterministic per (container, hour); the last
 * row of the current hour carries the live value, so the chart ends at the
 * current value.
 */
export function historyFor(world: DemoWorld, now: number, containerId: string, days: number): HistoricalMetricsRow[] {
  const c = world.containers.find((x) => x.id === containerId);
  const k = c ? hashString(c.name) % 53 : hashString(containerId) % 53;
  const baseCpu = c?.cpuBase ?? 5;
  const limitMB = c?.limitMB ?? 512;
  const hours = Math.max(1, days * 24);
  const currentHour = Math.floor(now / 3600000);
  const rows: HistoricalMetricsRow[] = [];
  for (let i = hours - 1; i >= 0; i--) {
    const h = currentHour - i;
    const d = new Date(h * 3600000);
    const day = Math.max(0, Math.sin(((d.getUTCHours() - 7) / 24) * 2 * Math.PI));
    const j = randAt(world.seed, h * 31 + k);
    const isCurrent = i === 0;
    const cpu = isCurrent && c ? statsFor(world, now, c).cpuPct : 14 + day * 30 + j * 6 * (baseCpu / 20 + 0.5);
    const mem = 41 + day * 9 + (j % 0.6) * 2 + j * 1.5;
    rows.push({
      aggregatedAt: d.toISOString(),
      avgCpuPercent: cpu.toFixed(2),
      maxCpuPercent: (cpu + 9 + j * 14).toFixed(2),
      avgMemoryPercent: mem.toFixed(2),
      maxMemoryPercent: (mem + 3 + j * 4).toFixed(2),
      avgMemoryBytes: String(Math.round((mem / 100) * limitMB * MB)),
      maxMemoryBytes: String(Math.round(((mem + 4) / 100) * limitMB * MB)),
      totalNetworkRx: String(Math.round((60 + day * 150 + j * 20) * MB)),
      totalNetworkTx: String(Math.round((110 + day * 260 + j * 30) * MB)),
      totalBlockRead: String(Math.round((12 + j * 9) * MB)),
      totalBlockWrite: String(Math.round((30 + day * 22) * MB)),
    });
  }
  return rows;
}

/** Disk usage as Docker reports it: total and active are counts, size and reclaimable are bytes. */
export function diskFor(world: DemoWorld): DiskUsage {
  const dangling = danglingFor(world).images;
  const freed = dangling.reduce((sum, img) => sum + (img.uniqueSize ?? 0), 0);
  const used = new Set(world.containers.map((c) => c.image)).size;
  const all = world.containers.length;
  const running = world.containers.filter((c) => c.state === "running").length;
  return {
    images: { total: 9 + dangling.length, active: used, size: 2.9e9 + freed, reclaimable: (9 - used) * 210e6 + freed },
    containers: { total: all, active: running, size: all * 31e6, reclaimable: (all - running) * 31e6 },
    volumes: { total: 5, active: 4, size: 18e9, reclaimable: 2.1e9 },
    buildCache: { total: 37, active: null, size: 3.3e9, reclaimable: 3.3e9 },
  };
}

export function danglingFor(world: DemoWorld): DanglingImages {
  const mk = (name: string, daysAgo: number, size: number) => ({
    id: `sha256:${stableId(`dangling-${name}`)}`,
    createdAt: new Date(world.bootedAt - daysAgo * 86400000).toISOString(),
    size,
    uniqueSize: Math.round(size * 0.6),
  });
  const images = [
    mk("old-api", 40, 184e6),
    mk("old-worker", 33, 176e6),
    mk("scratch", 12, 42e6),
    mk("base-alpine", 90, 8e6),
  ].filter((img) => !world.removedImageIds.includes(img.id));
  return { total: images.length, images };
}

export interface DemoHostLogSource {
  name: string;
  title: string;
  kind: string;
  path?: string;
  exists: boolean;
  hint?: string;
  size?: number;
  mtime?: string;
}

export function hostLogsList(
  world: DemoWorld,
  now: number,
  hostId: string,
): { logs: DemoHostLogSource[]; message?: string } {
  if (hostId !== DEMO_HOST_LOCAL) {
    return { logs: [], message: "No log source is configured for this host." };
  }
  return {
    logs: [
      {
        name: "nginx_access",
        title: "Nginx Access Log",
        kind: "file",
        path: "/var/log/nginx/access.log",
        exists: true,
        size: 4821100,
        mtime: new Date(now - 30000).toISOString(),
      },
      {
        name: "nginx_error",
        title: "Nginx Error Log",
        kind: "file",
        path: "/var/log/nginx/error.log",
        exists: true,
        size: 90412,
        mtime: new Date(now - 120000).toISOString(),
      },
      {
        name: "app",
        title: "Application Log",
        kind: "docker",
        exists: true,
        hint: "Container stdout of the app",
        size: 2210340,
        mtime: new Date(now - 5000).toISOString(),
      },
    ],
  };
}

function providerOf(hostId: string): HostProvider {
  return hostId === DEMO_HOST_NAS ? "CADVISOR_ONLY" : "DOCKER";
}
