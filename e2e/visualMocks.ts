import type { Page } from "@playwright/test";

/**
 * Fixed API answers for the visual reference tests (B8). Every /api/**
 * request is answered here with synthetic data: no data of the machine the
 * tests run on ever reaches a screenshot. Timestamps are relative to the
 * fixed clock (2026-01-15T12:00:00Z) the spec installs, so relative labels
 * ("2 minutes ago") are stable. Names, images, ids and addresses are
 * synthetic (RFC 5735 addresses, example.invalid hostnames).
 */

const FIXED_NOW = "2026-01-15T12:00:00.000Z";
const minutesAgo = (m: number) => new Date(new Date(FIXED_NOW).getTime() - m * 60_000).toISOString();
const hoursAgo = (h: number) => minutesAgo(h * 60);
const daysAgo = (d: number) => hoursAgo(d * 24);
const hex = (c: string) => c.repeat(64);

export const HOST_ID = "local";

const CONTAINERS = [
  {
    key: "a",
    name: "web-frontend",
    image: "example/web:2.4.1",
    state: "running",
    health: "healthy",
    cpu: 4.2,
    mem: 128,
    port: 8080,
  },
  {
    key: "b",
    name: "api-gateway",
    image: "example/api:1.9.0",
    state: "running",
    health: "healthy",
    cpu: 12.7,
    mem: 256,
    port: 3000,
  },
  {
    key: "c",
    name: "worker-queue",
    image: "example/worker:3.1.2",
    state: "running",
    health: null,
    cpu: 31.4,
    mem: 512,
    port: null,
  },
  {
    key: "d",
    name: "redis-cache",
    image: "example/redis:7.2",
    state: "running",
    health: "healthy",
    cpu: 1.1,
    mem: 64,
    port: 6379,
  },
  {
    key: "e",
    name: "postgres-db",
    image: "example/postgres:16.1",
    state: "running",
    health: "healthy",
    cpu: 6.8,
    mem: 768,
    port: 5432,
  },
  {
    key: "f",
    name: "nginx-proxy",
    image: "example/nginx:1.25",
    state: "running",
    health: null,
    cpu: 0.6,
    mem: 32,
    port: 443,
  },
  {
    key: "g",
    name: "metrics-agent",
    image: "example/agent:0.8.3",
    state: "running",
    health: null,
    cpu: 2.3,
    mem: 96,
    port: null,
  },
  {
    key: "h",
    name: "log-shipper",
    image: "example/shipper:1.2.0",
    state: "running",
    health: null,
    cpu: 3.9,
    mem: 48,
    port: null,
  },
  {
    key: "i",
    name: "backup-job",
    image: "example/backup:2.0.1",
    state: "exited",
    health: null,
    cpu: 0,
    mem: 0,
    port: null,
  },
  {
    key: "j",
    name: "cache-warmer",
    image: "example/warmer:1.0.0",
    state: "paused",
    health: null,
    cpu: 0,
    mem: 16,
    port: null,
  },
  {
    key: "k",
    name: "ml-trainer",
    image: "example/trainer:0.4.2",
    state: "restarting",
    health: "starting",
    cpu: 88.1,
    mem: 1024,
    port: null,
  },
  {
    key: "l",
    name: "old-batch",
    image: "example/batch:0.9.9",
    state: "exited",
    health: null,
    cpu: 0,
    mem: 0,
    port: null,
  },
];
/** Only used when a test asks for more containers than the reference images show. */
const EXTRA = {
  key: "0",
  name: "search-index",
  image: `example/search@sha256:${hex("9")}`,
  state: "running",
  health: null,
  cpu: 5.5,
  mem: 384,
  port: 9200,
};

type MockContainer = Omit<(typeof CONTAINERS)[number], "health" | "port"> & {
  health: string | null;
  port: number | null;
};

export interface MockEvent {
  id: number;
  containerId: string;
  containerName: string;
  action: string;
  attributes: Record<string, string>;
  createdAt: string;
}

export interface VisualMockOptions {
  signedOut?: boolean;
  /** CADVISOR_ONLY: everything runs, and there are no networks, ports or health states. */
  provider?: "DOCKER" | "CADVISOR_ONLY";
  /** Number of containers on the host, up to 13. */
  count?: number;
  events?: MockEvent[];
  /** The host refuses to send events. */
  noEvents?: boolean;
  /** Every answer for stats is five seconds newer than the one before, up to this number of samples. */
  samples?: number;
}

/** Docker ids are hexadecimal, so each key gets its own digit. */
export const containerId = (key: string) => hex("abcdefghijkl0".indexOf(key).toString(16));

function containerSummary(c: MockContainer, index: number, provider: "DOCKER" | "CADVISOR_ONLY") {
  if (provider === "CADVISOR_ONLY") {
    return {
      ...containerSummary({ ...c, state: "running" }, index, "DOCKER"),
      provider,
      status: "running",
      startedAt: null,
      networks: [],
      ports: [],
      health: null,
    };
  }
  const running = c.state === "running";
  return {
    id: containerId(c.key),
    hostId: HOST_ID,
    provider: provider as string,
    name: c.name,
    image: c.image,
    state: c.state,
    status: running
      ? `Up ${index + 2} hours`
      : c.state === "paused"
        ? "Up 3 hours (Paused)"
        : `Exited (0) ${daysAgo(1).slice(0, 10)}`,
    node: HOST_ID,
    createdAt: daysAgo(3 + index),
    startedAt: running ? hoursAgo(index + 2) : daysAgo(1),
    labels: { "com.example.role": c.name },
    networks: running
      ? [
          {
            name: "app-net",
            ipAddress: `192.0.2.${10 + index}`,
            gateway: "192.0.2.1",
            macAddress: `02:42:c0:00:02:${String(10 + index).padStart(2, "0")}`,
          },
        ]
      : [],
    ports: c.port ? [{ ip: "0.0.0.0", privatePort: c.port, publicPort: c.port + 10000, protocol: "tcp" }] : [],
    composeProject: "shop",
    health: c.health,
  };
}

const DEFAULT_EVENTS: MockEvent[] = [
  {
    id: 3,
    containerId: containerId("k"),
    containerName: "ml-trainer",
    action: "restart",
    attributes: {},
    createdAt: minutesAgo(4),
  },
  {
    id: 2,
    containerId: containerId("b"),
    containerName: "api-gateway",
    action: "health_status: healthy",
    attributes: {},
    createdAt: minutesAgo(9),
  },
  {
    id: 1,
    containerId: containerId("a"),
    containerName: "web-frontend",
    action: "start",
    attributes: {},
    createdAt: hoursAgo(2),
  },
];

const LOG_LINES = [
  "2026-01-15T11:59:58.104Z [info] server listening on :8080",
  "2026-01-15T11:59:58.418Z [info] connected to postgres-db:5432",
  "2026-01-15T11:59:59.009Z [warn] cache miss ratio above 0.8 (0.83)",
  "2026-01-15T11:59:59.512Z [info] GET /api/products 200 12ms",
  "2026-01-15T12:00:00.110Z [error] upstream timeout calling inventory-svc, retry 1/3",
  "2026-01-15T12:00:00.640Z [debug] health probe ok (12ms)",
].join("\n");

/** Installs fixed answers for every API the screens use. */
export async function installVisualMocks(page: Page, opts: VisualMockOptions = {}) {
  const provider = opts.provider ?? "DOCKER";
  const fleet: MockContainer[] = [...CONTAINERS, EXTRA].slice(0, opts.count ?? CONTAINERS.length);
  const containers = fleet.map((c, i) => containerSummary(c, i, provider));
  const byContainer = Object.fromEntries(
    fleet.map((c) => [
      containerId(c.key),
      {
        cpuPct: c.cpu,
        memPct: c.mem / 10.24,
        memBytes: c.mem * 1024 * 1024,
        memLimitBytes: 1024 * 1024 * 1024,
      },
    ]),
  );
  const asked = new Map<string, number>();
  const json = (body: unknown, status = 200) => ({
    status,
    contentType: "application/json",
    body: JSON.stringify(body),
  });

  await page.route("**/api/**", async (route) => {
    const url = new URL(route.request().url());
    const p = url.pathname;

    // Streams stay open forever: with the fixed clock no reconnect timer ever
    // fires, so the stream state in the screenshot is stable.
    if (opts.noEvents && p.startsWith(`/api/hosts/${HOST_ID}/events`)) {
      return route.fulfill(json({ error: `Host "${HOST_ID}" does not report container events` }, 400));
    }
    if (p.endsWith("/events/stream") || p.endsWith("/logs/stream")) {
      await new Promise(() => {});
      return;
    }

    if (p === "/api/runtime-config") {
      return route.fulfill(
        json({
          apiBase: "",
          database: { type: "sqlite", isSQLite: true },
          features: {
            logs: true,
            multiHost: true,
            alerts: true,
            savedSearches: true,
            logBookmarks: true,
            historicalMetrics: true,
            restartTracking: true,
            googleSignIn: false,
          },
        }),
      );
    }
    if (p === "/api/health" || p === "/health") {
      return route.fulfill(json({ ok: true, uptime: 3600, ts: FIXED_NOW }));
    }
    if (p === "/api/auth/csrf") return route.fulfill(json({ csrfToken: "visual-fixed" }));
    if (p === "/api/auth/config") return route.fulfill(json({ firebase: { enabled: false } }));
    if (p === "/api/auth/me") {
      return opts.signedOut
        ? route.fulfill(json({ message: "Not authenticated" }, 401))
        : route.fulfill(
            json({
              user: { id: "visual-admin", email: "admin@example.invalid", role: "ADMIN", authMethod: "password" },
            }),
          );
    }
    if (p === "/api/hosts") {
      return route.fulfill(
        json([{ id: HOST_ID, name: "Local Docker", provider, nodeLabel: "local", dozzleUrl: null }]),
      );
    }
    if (p === `/api/hosts/${HOST_ID}/containers`) return route.fulfill(json(containers));
    if (p === `/api/hosts/${HOST_ID}/summary`) {
      return route.fulfill(
        json({
          totalCpu: 52.1,
          memUsed: 2936 * 1024 * 1024,
          topCpu: [
            {
              name: "ml-trainer",
              id: containerId("k"),
              state: "restarting",
              cpuPct: 88.1,
              memBytes: 1024 * 1024 * 1024,
              memLimit: 1024 * 1024 * 1024,
            },
            {
              name: "worker-queue",
              id: containerId("c"),
              state: "running",
              cpuPct: 31.4,
              memBytes: 512 * 1024 * 1024,
              memLimit: 1024 * 1024 * 1024,
            },
          ],
          topMem: [
            {
              name: "ml-trainer",
              id: containerId("k"),
              state: "restarting",
              cpuPct: 88.1,
              memBytes: 1024 * 1024 * 1024,
              memLimit: 1024 * 1024 * 1024,
            },
            {
              name: "postgres-db",
              id: containerId("e"),
              state: "running",
              cpuPct: 6.8,
              memBytes: 768 * 1024 * 1024,
              memLimit: 1024 * 1024 * 1024,
            },
          ],
          // Like the server: nothing about containers that do not run.
          byContainer: Object.fromEntries(
            Object.entries(byContainer).filter(([id]) =>
              containers.some((c) => c.id === id && !["exited", "created"].includes(c.state)),
            ),
          ),
          containers: containers.length,
        }),
      );
    }
    if (p === `/api/hosts/${HOST_ID}/stacks`) {
      const inState = (state: string) => containers.filter((c) => c.state === state).length;
      return route.fulfill(
        json({
          stacks: [
            {
              name: "shop",
              containers,
              containerCount: containers.length,
              runningCount: inState("running"),
              stoppedCount: inState("exited"),
              restartingCount: inState("restarting"),
              pausedCount: inState("paused"),
              healthStatus: "partial",
            },
          ],
          standaloneContainers: [],
        }),
      );
    }
    // Container-scoped answers work for every container id, not just the
    // first row: the dashboard sorts rows, so "first" is not predictable.
    const containerMatch = p.match(new RegExp(`^/api/hosts/${HOST_ID}/containers/([0-9a-f]{64})(/(stats|logs))?$`));
    if (containerMatch) {
      const [, id, , sub] = containerMatch;
      const summary = containers.find((c) => c.id === id);
      if (!summary) return route.fulfill(json({ message: "Not found" }, 404));
      if (sub === "stats") {
        const stat = byContainer[id];
        const n = Math.min(asked.get(id) ?? 0, (opts.samples ?? 1) - 1);
        asked.set(id, n + 1);
        const wave = 1 + 0.2 * Math.sin(n * 1.7);
        return route.fulfill(
          json({
            cpuPct: stat.cpuPct * wave,
            memPct: stat.memPct,
            memBytes: stat.memBytes,
            memLimitBytes: stat.memLimitBytes,
            blkRead: 1048576,
            blkWrite: 2097152 + n * 40960,
            netRx: 5242880 + n * 61440 * wave,
            netTx: 1048576 + n * 20480,
            ts: new Date(Date.parse(FIXED_NOW) + n * 5000).toISOString(),
            stopped: summary.state === "exited",
          }),
        );
      }
      if (sub === "logs") {
        return route.fulfill(json({ mode: "docker", content: LOG_LINES }));
      }
      return route.fulfill(
        json({
          ...summary,
          status: "running",
          command: "node server.js",
          env: [{ name: "NODE_ENV", value: "production" }],
          mounts: [{ source: "/srv/app/data", destination: "/data", mode: "rw" }],
        }),
      );
    }
    if (p === `/api/hosts/${HOST_ID}/events`) {
      // cAdvisor knows neither health nor restarts.
      const events = opts.events ?? DEFAULT_EVENTS.filter((e) => provider === "DOCKER" || e.action === "start");
      return route.fulfill(
        json(events.slice(0, Number(url.searchParams.get("limit") ?? 50)).map((e) => ({ ...e, hostId: HOST_ID }))),
      );
    }
    if (p === `/api/hosts/${HOST_ID}/logs`) {
      return route.fulfill(
        json({
          logs: [
            {
              name: "nginx_access",
              title: "Nginx Access Log",
              kind: "file",
              path: "/var/log/nginx/access.log",
              exists: true,
              size: 48211,
              mtime: minutesAgo(2),
            },
            {
              name: "nginx_error",
              title: "Nginx Error Log",
              kind: "file",
              path: "/var/log/nginx/error.log",
              exists: true,
              size: 1204,
              mtime: hoursAgo(1),
            },
            { name: "app_stdout", title: "App Output", kind: "docker", exists: true, mtime: minutesAgo(1) },
            {
              name: "old_agent",
              title: "Old Agent",
              kind: "file",
              path: "/var/log/old-agent.log",
              exists: false,
              hint: "File not found.",
            },
          ],
        }),
      );
    }
    if (p === "/api/alerts/channels") {
      return route.fulfill(
        json([
          {
            id: 1,
            name: "Ops webhook",
            type: "webhook",
            config: JSON.stringify({ url: "https://hooks.example.invalid/ops" }),
            enabled: "true",
            createdAt: daysAgo(2),
            updatedAt: daysAgo(2),
          },
        ]),
      );
    }
    if (p === "/api/alerts/rules") {
      return route.fulfill(
        json([
          {
            id: 1,
            name: "API gateway down",
            description: null,
            conditionType: "container_status",
            operator: "==",
            threshold: "exited",
            durationMinutes: 0,
            containerFilter: "api-gateway",
            channelId: 1,
            enabled: "true",
            createdAt: daysAgo(2),
          },
          {
            id: 2,
            name: "Trainer CPU high",
            description: null,
            conditionType: "cpu_percent",
            operator: ">",
            threshold: "90",
            durationMinutes: 5,
            containerFilter: null,
            channelId: 1,
            enabled: "false",
            createdAt: daysAgo(1),
          },
        ]),
      );
    }
    if (p === "/api/alerts/history") {
      return route.fulfill(
        json([
          {
            id: 2,
            ruleId: 2,
            containerId: containerId("k"),
            containerName: "ml-trainer",
            message: "Alert: Trainer CPU high - Container ml-trainer cpu_percent is 94.2 (threshold: > 90)",
            severity: "warning",
            acknowledgedAt: null,
            acknowledgedBy: null,
            resolvedAt: null,
            hostId: HOST_ID,
            createdAt: minutesAgo(6),
          },
          {
            id: 1,
            ruleId: 1,
            containerId: containerId("i"),
            containerName: "backup-job",
            message: "Alert: API gateway down - Container backup-job container_status is exited (threshold: == exited)",
            severity: "critical",
            acknowledgedAt: minutesAgo(30),
            acknowledgedBy: "admin@example.invalid",
            resolvedAt: minutesAgo(25),
            hostId: HOST_ID,
            createdAt: hoursAgo(1),
          },
        ]),
      );
    }
    if (p === `/api/hosts/${HOST_ID}/disk`) {
      return route.fulfill(
        json({
          images: { total: 14, active: 9, size: 8_254_000_000, reclaimable: 3_120_000_000 },
          containers: { total: 12, active: 10, size: 245_000_000, reclaimable: 61_000_000 },
          volumes: { total: 6, active: 4, size: 1_932_000_000, reclaimable: 402_000_000 },
          buildCache: { total: 88, active: null, size: 4_410_000_000, reclaimable: 2_980_000_000 },
        }),
      );
    }
    if (p === `/api/hosts/${HOST_ID}/images/dangling`) {
      return route.fulfill(
        json({
          total: 2,
          images: [
            { id: `sha256:${hex("d")}`, createdAt: daysAgo(12), size: 640_000_000, uniqueSize: 310_000_000 },
            { id: `sha256:${hex("e")}`, createdAt: daysAgo(3), size: 120_000_000, uniqueSize: 20_000_000 },
          ],
        }),
      );
    }
    if (p === "/api/audit") {
      return route.fulfill(
        json({
          entries: [
            {
              id: 3,
              createdAt: minutesAgo(2),
              userId: "visual-admin",
              userEmail: "admin@example.invalid",
              action: "container.restart",
              outcome: "success",
              hostId: HOST_ID,
              target: "api-gateway",
              detail: null,
              ip: "192.0.2.10",
            },
            {
              id: 2,
              createdAt: minutesAgo(14),
              userId: "visual-admin",
              userEmail: "admin@example.invalid",
              action: "alert.rule.update",
              outcome: "success",
              hostId: null,
              target: "Trainer CPU high",
              detail: null,
              ip: "192.0.2.10",
            },
            {
              id: 1,
              createdAt: hoursAgo(1),
              userId: "visual-admin",
              userEmail: "admin@example.invalid",
              action: "auth.login",
              outcome: "success",
              hostId: null,
              target: "admin@example.invalid",
              detail: null,
              ip: "192.0.2.10",
            },
          ],
          nextBefore: null,
        }),
      );
    }
    if (p.endsWith("/metrics/history/first")) {
      return route.fulfill(json({ firstAggregatedAt: hoursAgo(30) }));
    }
    if (p.includes("/metrics/history")) {
      // 24 fixed hourly rows ending at the fixed now.
      const rows = Array.from({ length: 24 }, (_, i) => {
        const t = new Date(new Date(FIXED_NOW).getTime() - (23 - i) * 3_600_000);
        const cpu = (5 + ((i * 7) % 23)).toFixed(2);
        const mem = (30 + ((i * 5) % 41)).toFixed(2);
        return {
          aggregatedAt: t.toISOString(),
          avgCpuPercent: cpu,
          maxCpuPercent: (Number(cpu) + 4).toFixed(2),
          avgMemoryPercent: mem,
          maxMemoryPercent: (Number(mem) + 6).toFixed(2),
          avgMemoryBytes: String(300_000_000 + i * 1_000_000),
          maxMemoryBytes: String(420_000_000 + i * 1_000_000),
          totalNetworkRx: String(10_000_000 + i * 500_000),
          totalNetworkTx: String(4_000_000 + i * 200_000),
          totalBlockRead: String(1_000_000 + i * 10_000),
          totalBlockWrite: String(2_000_000 + i * 20_000),
        };
      });
      return route.fulfill(json(rows));
    }
    // Anything else (bookmarks, saved searches, users, ...): an empty
    // collection keeps every screen renderable with fixed data.
    return route.fulfill(json([]));
  });
}

/** Fixed clock + no animations + fixed theme, installed before navigation. */
export async function installVisualEnvironment(page: Page, theme: "light" | "dark") {
  // The clock starts at FIXED_NOW and then ticks in real time: pausing it
  // (pauseAt) freezes every setTimeout in the app and the boot sequence
  // never completes. All mock timestamps are minutes/hours away from
  // FIXED_NOW, so the few seconds a page load takes never change a label.
  await page.clock.install({ time: new Date(FIXED_NOW) });
  await page.addInitScript((t) => localStorage.setItem("containeryard-theme", t), theme);
  await page.emulateMedia({ reducedMotion: "reduce" });
}

export const NO_ANIMATION_CSS =
  "*, *::before, *::after { animation: none !important; transition: none !important; caret-color: transparent !important; }";
