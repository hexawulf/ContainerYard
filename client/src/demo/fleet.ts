// client/src/demo/fleet.ts
// The demo fleet of the runbook: a "Web server" Docker host (local) with the
// shop and monitoring Compose projects, and a "NAS" host that only has
// cAdvisor (start and stop events, no actions, no logs). Container ids are derived from
// the name, so a copied log link still opens after a reload.

import type { HostSummary } from "@shared/monitoring";
import { firstLineSince, lineCount, lineTime, logLine } from "./logs";
import { hashString, stableId } from "./rng";
import type {
  DemoAlert,
  DemoAudit,
  DemoBookmark,
  DemoChannel,
  DemoContainer,
  DemoEvent,
  DemoNasContainer,
  DemoRule,
  DemoSavedSearch,
  DemoUser,
  DemoWorld,
} from "./types";

const MB = 1048576;

const ago = (now: number, min: number) => new Date(now - min * 60000).toISOString();

interface FleetDef {
  name: string;
  image: string;
  state: string;
  health: string | null;
  cpu: number;
  memMB: number;
  limitMB: number;
  upMin: number;
  project: string | null;
  kind: DemoContainer["kind"];
  ports: [number, number][];
}

const FLEET: FleetDef[] = [
  {
    name: "shop-web-1",
    image: "nginx:1.29-alpine",
    state: "running",
    health: "healthy",
    cpu: 1.8,
    memMB: 46,
    limitMB: 256,
    upMin: 74 * 60,
    project: "shop",
    kind: "web",
    ports: [[8080, 80]],
  },
  {
    name: "shop-api-1",
    image: "ghcr.io/example/shop-api:2.8.1",
    state: "running",
    health: "healthy",
    cpu: 38.4,
    memMB: 412,
    limitMB: 768,
    upMin: 26 * 60,
    project: "shop",
    kind: "api",
    ports: [[3000, 3000]],
  },
  {
    name: "shop-worker-1",
    image: "ghcr.io/example/shop-worker:2.8.1",
    state: "running",
    health: null,
    cpu: 61.7,
    memMB: 338,
    limitMB: 512,
    upMin: 132,
    project: "shop",
    kind: "worker",
    ports: [],
  },
  {
    name: "shop-db-1",
    image: "postgres:17-alpine",
    state: "running",
    health: "healthy",
    cpu: 12.6,
    memMB: 604,
    limitMB: 1024,
    upMin: 74 * 60,
    project: "shop",
    kind: "db",
    ports: [[5432, 5432]],
  },
  {
    name: "shop-cache-1",
    image: "redis:7-alpine",
    state: "running",
    health: "healthy",
    cpu: 2.4,
    memMB: 88,
    limitMB: 256,
    upMin: 74 * 60,
    project: "shop",
    kind: "cache",
    ports: [[6379, 6379]],
  },
  {
    name: "shop-migrate-1",
    image: "ghcr.io/example/shop-api:2.8.1",
    state: "exited",
    health: null,
    cpu: 0,
    memMB: 0,
    limitMB: 0,
    upMin: 0,
    project: "shop",
    kind: "migrate",
    ports: [],
  },
  {
    name: "monitoring-grafana-1",
    image: "grafana/grafana:12.1",
    state: "running",
    health: "healthy",
    cpu: 3.1,
    memMB: 142,
    limitMB: 512,
    upMin: 190 * 60,
    project: "monitoring",
    kind: "grafana",
    ports: [[3001, 3000]],
  },
  {
    name: "monitoring-prometheus-1",
    image: "prom/prometheus:v3.5",
    state: "running",
    health: "unhealthy",
    cpu: 7.9,
    memMB: 466,
    limitMB: 1024,
    upMin: 190 * 60,
    project: "monitoring",
    kind: "prometheus",
    ports: [[9090, 9090]],
  },
];

const NAS_FLEET: Array<Omit<DemoNasContainer, "id">> = [
  { name: "nas-media-1", image: "ghcr.io/example/media-server:4.2", cpuBase: 6.2, memMB: 512, limitMB: 2048 },
  { name: "nas-backup-1", image: "ghcr.io/example/backup-agent:1.9", cpuBase: 0.8, memMB: 96, limitMB: 512 },
  { name: "nas-dns-1", image: "ghcr.io/example/dns:2.0", cpuBase: 0.2, memMB: 24, limitMB: 128 },
  { name: "nas-proxy-1", image: "ghcr.io/example/proxy:0.14", cpuBase: 1.5, memMB: 64, limitMB: 256 },
];

export const DEMO_SEED = 20261219;
export const DEMO_HOST_LOCAL = "local";
export const DEMO_HOST_NAS = "nas";
export const DEMO_USER_EMAIL = "admin@example.com";

/** The migration job ran for twelve seconds, minutes ago. */
const MIGRATE_START_MIN = 132.4;
const MIGRATE_END_MIN = 132.2;

function containerFromDef(def: FleetDef, now: number): DemoContainer {
  const id = stableId(def.name);
  const running = def.state === "running";
  const createdMin = running ? def.upMin + 137 : MIGRATE_START_MIN + 60;
  return {
    id,
    hostId: DEMO_HOST_LOCAL,
    name: def.name,
    image: def.image,
    project: def.project,
    state: def.state,
    health: def.health,
    createdAt: ago(now, createdMin),
    startedAt: running ? ago(now, def.upMin) : null,
    exitedAt: running ? null : ago(now, MIGRATE_END_MIN),
    runStartedAt: ago(now, running ? def.upMin : MIGRATE_START_MIN),
    pauses: [],
    healthcheck: def.health !== null,
    exitCode: running ? null : 0,
    restartCount: def.name === "shop-worker-1" ? 2 : 0,
    cpuBase: def.cpu,
    memMB: def.memMB,
    limitMB: def.limitMB,
    kind: def.kind,
    ports: def.ports.map(([pub, priv]) => ({ ip: "127.0.0.1", publicPort: pub, privatePort: priv, protocol: "tcp" })),
    networks: running
      ? [
          {
            name: `${def.project}_default`,
            ipAddress: `192.0.2.${10 + (hashString(def.name) % 40)}`,
            gateway: "192.0.2.1",
            macAddress: `02:42:ac:11:${(10 + (hashString(def.name) % 40)).toString(16).padStart(2, "0")}:${(10 + (hashString(def.name + "mac") % 200)).toString(16).padStart(2, "0")}`,
          },
        ]
      : [],
    labels: def.project
      ? {
          "com.docker.compose.project": def.project,
          "com.docker.compose.service": def.name.replace(/^(shop|monitoring)-/, "").replace(/-1$/, ""),
        }
      : {},
  };
}

/** The last "payment provider timeout" line that is at least `min` minutes old. */
function paymentTimeoutBefore(world: DemoWorld, now: number, min: number): string {
  const api = world.containers.find((c) => c.kind === "api")!;
  let i = firstLineSince(api, now, now - min * 60000);
  while (i > 0 && !logLine(world, api, i).includes("payment provider timeout")) i--;
  return new Date(lineTime(api, i)).toISOString();
}

const filt = (name: string) => JSON.stringify({ names: [name] });

/** The world of one demo tab, created at page load. Pure data; no timers. */
export function createWorld(seed: number, now: number): DemoWorld {
  const containers = FLEET.map((def) => containerFromDef(def, now));
  const byName = (n: string) => containers.find((c) => c.name === n)!;

  const hosts: HostSummary[] = [
    { id: DEMO_HOST_LOCAL, name: "Web server", provider: "DOCKER", nodeLabel: "local" },
    { id: DEMO_HOST_NAS, name: "NAS", provider: "CADVISOR_ONLY", nodeLabel: "nas" },
  ];

  const nas: DemoNasContainer[] = NAS_FLEET.map((c) => ({ ...c, id: stableId(c.name) }));

  const ev = (id: number, name: string, action: string, min: number): DemoEvent => ({
    id,
    hostId: DEMO_HOST_LOCAL,
    containerId: byName(name).id,
    containerName: name,
    action,
    attributes: {},
    createdAt: ago(now, min),
  });
  /** cAdvisor's events: start and stop, without attributes that say why. */
  const nasEv = (id: number, name: string, action: string, min: number): DemoEvent => ({
    id,
    hostId: DEMO_HOST_NAS,
    containerId: nas.find((c) => c.name === name)!.id,
    containerName: name,
    action,
    attributes: {},
    createdAt: ago(now, min),
  });
  const events: DemoEvent[] = [
    ev(8, "monitoring-prometheus-1", "health_status: unhealthy", 4),
    ev(7, "shop-worker-1", "start", 131.8),
    ev(6, "shop-worker-1", "die", 132.0),
    ev(5, "shop-migrate-1", "die", MIGRATE_END_MIN),
    ev(4, "shop-migrate-1", "start", MIGRATE_START_MIN),
    nasEv(3, "nas-backup-1", "start", 410.2),
    nasEv(2, "nas-backup-1", "stop", 410.3),
  ];

  const channels: DemoChannel[] = [
    {
      id: 1,
      name: "Phone (ntfy)",
      type: "ntfy",
      config: JSON.stringify({ url: "https://ntfy.example.com", topic: "ops" }),
      enabled: "true",
      createdAt: ago(now, 9000),
      updatedAt: ago(now, 9000),
    },
    {
      id: 2,
      name: "Ops webhook",
      type: "webhook",
      config: JSON.stringify({ url: "https://hooks.example.com/ops" }),
      enabled: "true",
      createdAt: ago(now, 9000),
      updatedAt: ago(now, 9000),
    },
  ];

  const rule = (
    id: number,
    name: string,
    conditionType: string,
    operator: string,
    threshold: string,
    durationMinutes: number,
    container: string | null,
    channelId: number,
    enabled = "true",
  ): DemoRule => ({
    id,
    name,
    description: null,
    conditionType,
    operator,
    threshold,
    durationMinutes,
    containerFilter: container ? filt(container) : null,
    channelId,
    enabled,
    createdAt: ago(now, 8000),
    updatedAt: ago(now, 8000),
  });
  const rules: DemoRule[] = [
    rule(1, "Prometheus unhealthy", "unhealthy", "==", "unhealthy", 2, "monitoring-prometheus-1", 1),
    rule(2, "Payment errors", "log_pattern", "contains", "payment provider timeout", 0, "shop-api-1", 2),
    rule(3, "Worker CPU high", "cpu_percent", ">", "90", 15, "shop-worker-1", 1),
    rule(4, "Restart loop", "restart_count", ">=", "3", 10, null, 1),
    rule(5, "Database memory", "memory_percent", ">", "85", 10, "shop-db-1", 2, "false"),
  ];

  const al = (
    id: number,
    ruleId: number,
    name: string,
    what: string,
    severity: DemoAlert["severity"],
    min: number,
    ackMin: number | null,
    resMin: number | null,
  ): DemoAlert => ({
    id,
    ruleId,
    containerId: byName(name).id,
    containerName: name,
    message: `Alert: ${rules[ruleId - 1].name} - Container ${name} ${what}`,
    severity,
    acknowledgedAt: ackMin !== null ? ago(now, ackMin) : null,
    acknowledgedBy: ackMin !== null ? DEMO_USER_EMAIL : null,
    resolvedAt: resMin !== null ? ago(now, resMin) : null,
    hostId: DEMO_HOST_LOCAL,
    createdAt: ago(now, min),
  });
  const alerts: DemoAlert[] = [
    al(3, 1, "monitoring-prometheus-1", "unhealthy is unhealthy (threshold: == unhealthy)", "warning", 2, null, null),
    al(2, 2, "shop-api-1", `log pattern "payment provider timeout" found 3 times`, "warning", 96, 92, null),
    al(1, 3, "shop-worker-1", "cpu_percent is 94.2% (threshold: > 90)", "critical", 1570, 1560, 1541),
  ];

  const au = (
    id: number,
    min: number,
    action: string,
    target: string | null,
    hostId: string | null = null,
  ): DemoAudit => ({
    id,
    createdAt: ago(now, min),
    userId: "u1",
    userEmail: DEMO_USER_EMAIL,
    action,
    outcome: "success",
    hostId,
    target,
    detail: null,
    ip: "192.0.2.10",
  });
  const audit: DemoAudit[] = [
    au(5, 3, "auth.login", DEMO_USER_EMAIL),
    au(4, 92, "alert.rule.update", "Payment errors"),
    au(3, 132, "container.restart", "shop-worker-1", DEMO_HOST_LOCAL),
    au(2, 132.4, "container.start", "shop-migrate-1", DEMO_HOST_LOCAL),
    au(1, 1560, "alert.rule.create", "Restart loop"),
  ];

  const savedSearches: DemoSavedSearch[] = [
    {
      id: 1,
      userId: "u1",
      name: "Payment errors",
      description: "timeouts on the api",
      query: "payment provider timeout",
      createdAt: ago(now, 8000),
    },
  ];
  const users: DemoUser[] = [
    {
      id: "u1",
      email: DEMO_USER_EMAIL,
      role: "ADMIN",
      authMethod: "password",
      createdAt: ago(now, 40000),
      updatedAt: ago(now, 40000),
    },
    {
      id: "u2",
      email: "viewer@example.com",
      role: "VIEWER",
      authMethod: "password",
      createdAt: ago(now, 39000),
      updatedAt: ago(now, 38000),
    },
  ];

  const world: DemoWorld = {
    seed,
    bootedAt: now,
    hosts,
    containers,
    nas,
    events,
    eventSeq: 8,
    rules,
    ruleSeq: 5,
    channels,
    channelSeq: 2,
    alerts,
    alertSeq: 3,
    ruleState: {
      [`1:${byName("monitoring-prometheus-1").id}`]: {
        firedAlertId: 3,
        holdingSinceMs: null,
        checkedAtMs: null,
        logCursor: 0,
        logRun: null,
      },
      // The payment errors go on in the log of shop-api-1, so this alert is still open.
      [`2:${byName("shop-api-1").id}`]: {
        firedAlertId: 2,
        holdingSinceMs: null,
        checkedAtMs: now,
        logCursor: lineCount(byName("shop-api-1"), now),
        logRun: byName("shop-api-1").runStartedAt,
      },
    },
    audit,
    auditSeq: 5,
    bookmarks: [],
    bookmarkSeq: 1,
    savedSearches,
    savedSearchSeq: 1,
    users,
    restarts: [
      { containerId: byName("shop-worker-1").id, at: ago(now, 8) },
      { containerId: byName("shop-worker-1").id, at: ago(now, 3) },
    ],
    removedImageIds: [],
  };
  const timeout = paymentTimeoutBefore(world, now, 6);
  const bookmark: DemoBookmark = {
    id: 1,
    userId: "u1",
    containerId: byName("shop-api-1").id,
    timestamp: timeout,
    note: "payment timeout during deploy",
    filters: null,
    createdAt: ago(now, 5),
  };
  world.bookmarks.push(bookmark);
  return world;
}
