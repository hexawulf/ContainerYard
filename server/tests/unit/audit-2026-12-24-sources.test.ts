/** Findings of the audit of 2026-12-24 in the data that comes from cAdvisor hosts and Docker events. */
import "./_testEnv";
import { before, describe, test } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import http from "node:http";
import zlib from "node:zlib";
import type { HostConfig } from "../../src/config/hosts";
import type { ContainerEventRow, EventStreamLike } from "../../src/services/dockerEvents";
import type { HourlyMetricsRow, MetricsAggregatorDeps } from "../../src/services/metricsAggregator";
import { appAs, listen, until, withPatched } from "./_http";

const cid = (i: number) => i.toString(16).padStart(64, "0");
const entry = (i: number, over: Record<string, unknown> = {}) => ({
  name: `/docker/${cid(i)}`,
  aliases: [`web-${i}`],
  spec: { image: "nginx:1", creation_time: "2026-12-01T00:00:00Z", memory: { limit: 1000 } },
  stats: [
    { timestamp: "2026-12-24T00:00:00Z", cpu: { usage: { total: 0 } }, memory: { usage: 100, working_set: 100 } },
    { timestamp: "2026-12-24T00:00:10Z", cpu: { usage: { total: 5e9 } }, memory: { usage: 200, working_set: 200 } },
  ],
  ...over,
});

let hosts = 0;
/** A cAdvisor host that gives `answer` to every request. */
async function cadvisorHost(answer: (res: http.ServerResponse) => void): Promise<HostConfig> {
  const url = await listen((_req, res) => answer(res));
  return { id: `edge-${++hosts}`, name: "Edge", provider: "CADVISOR_ONLY", nodeLabel: "edge", cadvisorUrl: url };
}
const json = (data: unknown) => (res: http.ServerResponse) =>
  void res.setHeader("content-type", "application/json").end(JSON.stringify(data));

async function serviceFor(host: HostConfig) {
  const { getCadvisorService } = await import("../../src/services/cadvisor");
  const service = getCadvisorService(host);
  assert.ok(service);
  return service;
}

async function consoleText(fn: () => Promise<unknown>): Promise<string> {
  const lines: string[] = [];
  const write = (...args: unknown[]) => lines.push(args.map(String).join(" "));
  await withPatched(console, { log: write, warn: write, error: write }, async () => void (await fn()));
  return lines.join("\n");
}

// The configured hosts are read once, when the first module needs them.
let inspectAnswer = json(null);
before(async () => {
  const cadvisorUrl = await listen((_req, res) => inspectAnswer(res));
  process.env.CY_REMOTE_HOSTS = JSON.stringify([{ id: "edge-inspect", name: "Edge", cadvisorUrl }]);
});

describe("cAdvisor answers", () => {
  test("INJECTION-001: a small compressed answer that unpacks to 200 MB is cut off", async () => {
    const chunk = Buffer.alloc(1024 * 1024, " ");
    const body = zlib.gzipSync(
      Buffer.concat([Buffer.from("["), ...Array.from({ length: 200 }, () => chunk), Buffer.from("]")]),
    );
    assert.ok(body.length < 1024 * 1024);
    const host = await cadvisorHost((res) => void res.setHeader("content-encoding", "gzip").end(body));
    await assert.rejects((await serviceFor(host)).listContainerStats(host), /too much data/);
  });

  test("INJECTION-001: an answer of many tiny values is refused before it is parsed", async () => {
    const body = `[${"[],".repeat(2_000_000)}0]`;
    const host = await cadvisorHost((res) => void res.end(body));
    await assert.rejects((await serviceFor(host)).listContainerStats(host), /too much data/);
  });

  test("INJECTION-001: the inspect route has the same limit", async () => {
    const { default: inspect } = await import("../../src/routes/inspect");
    const app = appAs({ id: "admin", role: "ADMIN" });
    app.use(inspect);
    const url = await listen(app);
    inspectAnswer = json(entry(1));
    assert.equal(
      (await fetch(`${url}/api/hosts/edge-inspect/containers/${encodeURIComponent(`/docker/${cid(1)}`)}/inspect`))
        .status,
      200,
    );
    inspectAnswer = (res) => void res.end(JSON.stringify(entry(1)) + " ".repeat(33 * 1024 * 1024));
    assert.notEqual(
      (await fetch(`${url}/api/hosts/edge-inspect/containers/${encodeURIComponent(`/docker/${cid(1)}`)}/inspect`))
        .status,
      200,
    );
  });

  test("INJECTION-005: at most 1,000 containers of one host are read, with one log line", async () => {
    const host = await cadvisorHost(json(Array.from({ length: 1500 }, (_, i) => entry(i))));
    const service = await serviceFor(host);
    const text = await consoleText(async () => {
      assert.equal((await service.listContainerStats(host)).length, 1000);
      assert.equal((await service.listContainerStats(host)).length, 1000);
    });
    assert.equal(text.match(/more than 1000 containers/g)?.length, 1);
  });

  test("LOGIC-003: one container with wrong values hides no other one", async () => {
    const wrong = [
      null,
      7,
      { name: null },
      entry(2, { aliases: "x", spec: { image: 7, labels: "no", creation_time: 5 } }),
      entry(3, { stats: "none", spec: null }),
      entry(4, {
        stats: [
          { timestamp: 9, cpu: { usage: { total: "many" } }, memory: { usage: null }, network: { interfaces: 5 } },
          3,
        ],
      }),
    ];
    const host = await cadvisorHost(json([...wrong, entry(1)]));
    const service = await serviceFor(host);
    const list = await service.listContainers(host);
    assert.deepEqual(
      list.map((c) => c.id),
      [2, 3, 4, 1].map((i) => `/docker/${cid(i)}`),
    );
    for (const c of list) assert.equal(typeof c.image, "string");
    const stats = await service.listContainerStats(host);
    assert.equal(stats.length, 4);
    for (const { container, stats: s } of stats) {
      for (const [key, value] of Object.entries(s))
        if (typeof value === "number") assert.ok(Number.isFinite(value), `${container.id} ${key}`);
    }
    assert.equal(stats[3].stats.cpuPercent, 50);
  });

  test("INJECTION-007: a container name cannot hold line breaks or control characters", async () => {
    const { cadvisorDisplayName } = await import("../../src/services/cadvisor");
    assert.equal(cadvisorDisplayName(["web\n12:00 [info] all is well\x1b[2J"], ""), "web_12_00__info__all_is_well__2J");
    assert.equal(cadvisorDisplayName(["/docker/stack_web-1.2"], ""), "stack_web-1.2");
    assert.equal(cadvisorDisplayName(["n".repeat(5000)], "").length, 255);
  });

  test("AUTHZ-005: log lines name the host, not its address", async () => {
    const host = await cadvisorHost(json([entry(1)]));
    const broken = await cadvisorHost((res) => void res.writeHead(500).end());
    const text = await consoleText(async () => {
      await (await serviceFor(host)).listContainers(host);
      await (await serviceFor(broken)).listContainers(broken).catch(() => undefined);
    });
    assert.match(text, new RegExp(`for host ${host.id}`));
    assert.doesNotMatch(text, /127\.0\.0\.1/);
  });

  test("INJECTION-005: a host that invents new ids gets at most 2,000 metric rows per hour", async () => {
    const { MetricsAggregatorService } = await import("../../src/services/metricsAggregator");
    const rows: HourlyMetricsRow[] = [];
    let id = 0;
    const edge: HostConfig = {
      id: "edge",
      name: "Edge",
      provider: "CADVISOR_ONLY",
      nodeLabel: "edge",
      cadvisorUrl: "http://127.0.0.1:1/",
    };
    const stats = {
      cpuPercent: 1,
      memoryPercent: 1,
      memoryUsage: 1,
      networkRx: 0,
      networkTx: 0,
      blockRead: 0,
      blockWrite: 0,
    };
    const listContainerStats = async () =>
      Array.from({ length: 1000 }, () => ({
        container: { id: cid(++id), hostId: "edge", name: `c${id}`, state: "running" },
        stats,
      }));
    const deps = {
      listHosts: () => [edge],
      getHost: () => edge,
      getCadvisorService: () => ({ listContainerStats }),
      saveHourlyRow: async (row: HourlyMetricsRow) => void rows.push(row),
    } as unknown as MetricsAggregatorDeps;
    const service = new MetricsAggregatorService(deps, { now: () => new Date("2026-12-24T10:20:00Z") });
    for (let i = 0; i < 5; i++) await service.collectMetrics();
    await service.flush();
    assert.equal(rows.length, 2000);
  });
});

describe("Docker events", () => {
  async function hub(events: Array<Record<string, unknown>>) {
    const { DockerEventsHub } = await import("../../src/services/dockerEvents");
    const stream = new EventEmitter();
    const saved: ContainerEventRow[] = [];
    const seen: string[] = [];
    const service = new DockerEventsHub({
      getHost: () => ({
        id: "local",
        name: "Local",
        provider: "DOCKER",
        nodeLabel: "local",
        docker: { socketPath: "/x.sock" },
      }),
      openStream: async () => stream as unknown as EventStreamLike,
      saveEvent: async (row) => saved.push(row),
      recordRestart: async () => undefined,
      now: () => new Date("2026-12-24T10:20:00Z"),
    });
    await service.subscribe("local", (notice) => {
      if (notice.type === "event") seen.push(notice.event.action);
    });
    await until(() => stream.listenerCount("data") > 0, "the open stream");
    for (const e of events) stream.emit("data", `${JSON.stringify({ Type: "container", id: "c1", ...e })}\n`);
    await until(() => seen.length === events.length, "all events");
    service.stop();
    return saved;
  }

  test("INJECTION-004: labels are not stored with every event", async () => {
    const labels = Object.fromEntries(Array.from({ length: 100 }, (_, i) => [`x${i}`, "v".repeat(1000)]));
    const [row] = await hub([
      {
        Action: "die",
        Actor: {
          ID: "c1",
          Attributes: {
            ...labels,
            name: "web",
            image: "nginx:1",
            exitCode: "137",
            "com.docker.compose.project": "shop",
            "com.docker.compose.project.working_dir": "/srv/secret",
          },
        },
      },
    ]);
    assert.deepEqual(JSON.parse(row.attributes ?? ""), {
      name: "web",
      image: "nginx:1",
      exitCode: "137",
      "com.docker.compose.project": "shop",
    });
  });

  test("INJECTION-010: the name is found behind 200 labels", async () => {
    const labels = Object.fromEntries(Array.from({ length: 200 }, (_, i) => [`a${i}`, "v"]));
    const [row] = await hub([{ Action: "start", Actor: { ID: "c1", Attributes: { ...labels, name: "web" } } }]);
    assert.equal(row.containerName, "web");
  });

  test("INJECTION-004: a flapping health check is shown live but stored at most 5,000 times per hour", async () => {
    const flap = { Action: "health_status: unhealthy", Actor: { ID: "c1", Attributes: { name: "web" } } };
    assert.equal((await hub(Array.from({ length: 6000 }, () => flap))).length, 5000);
  });

  test("INJECTION-004: only the newest 50,000 events of a host are kept", async () => {
    const { prisma } = await import("../../src/db/client");
    assert.ok(prisma);
    const { DockerEventsHub } = await import("../../src/services/dockerEvents");
    const deleted: unknown[] = [];
    await withPatched(
      prisma.containerEvent,
      {
        deleteMany: async (args: { where: unknown }) => void deleted.push(args.where),
        groupBy: async () => [{ hostId: "local" }, { hostId: "nas" }],
        findMany: async (args: { where: { hostId: string }; skip: number }) =>
          args.where.hostId === "local" && args.skip === 50_000 ? [{ id: 123 }] : [],
      },
      () => new DockerEventsHub().pruneOldEvents(),
    );
    assert.deepEqual(deleted.slice(1), [{ hostId: "local", id: { lte: 123 } }]);
  });
});
