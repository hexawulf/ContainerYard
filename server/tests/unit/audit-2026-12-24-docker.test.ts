/** Findings of the audit of 2026-12-24 in the Docker service and the log routes. */
import "./_testEnv";
import { after, afterEach, before, beforeEach, describe, test, mock } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import os from "node:os";
import type { HostConfig } from "../../src/config/hosts";
import { createExpressErrorHandler } from "../../src/lib/httpError";
import { LineSplitter } from "../../src/lib/lineSplitter";
import * as docker from "../../src/services/docker";
import { logFrame, startFakeDockerEngine, type FakeContainer, type FakeEngine } from "./_fakeDockerEngine";
import { appAs, listen, until, withPatched, type TestUser } from "./_http";

const id = (c: string) => c.repeat(64);
const WEB = id("a");
const DB = id("b");
const OWN = `0123456789ab${"c".repeat(52)}`;
const REDIS = id("d");
const compose = (project: string, service: string) => ({
  "com.docker.compose.project": project,
  "com.docker.compose.service": service,
});

const containers = (): FakeContainer[] => [
  { id: WEB, name: "web", image: "web", state: "running", labels: compose("shop", "web") },
  { id: DB, name: "db", image: "db", state: "running", labels: compose("shop", "db") },
  { id: OWN, name: "containeryard", image: "cy", state: "running", labels: compose("cy", "app") },
  { id: REDIS, name: "cy-redis", image: "redis", state: "running", labels: compose("cy", "redis") },
];

let engine: FakeEngine;
let host: HostConfig;

before(() => {
  mock.method(console, "log", () => {});
  mock.method(console, "error", () => {});
});
beforeEach(async () => {
  engine = await startFakeDockerEngine(containers());
  host = {
    id: "local",
    name: "local",
    provider: "DOCKER",
    nodeLabel: "local",
    docker: { socketPath: engine.socketPath },
  };
});
afterEach(() => engine.close());
after(() => mock.restoreAll());

/** The engine answers these requests in its own way; everything else goes on as before. */
function intercept(answer: (req: http.IncomingMessage, res: http.ServerResponse) => boolean) {
  const server = engine.server;
  const [normal] = server.listeners("request") as http.RequestListener[];
  server.removeAllListeners("request");
  server.on("request", (req, res) => {
    if (!answer(req, res)) normal(req, res);
  });
}

async function appFor(user: TestUser) {
  const { hostsRouter } = await import("../../src/routes/hosts");
  const { stacksRouter } = await import("../../src/routes/stacks");
  const { actionsRouter } = await import("../../src/routes/actions");
  const app = appAs(user);
  app.use("/api/hosts", hostsRouter, stacksRouter, actionsRouter);
  app.use(createExpressErrorHandler());
  return `${await listen(app)}/api/hosts/local`;
}

/** Runs with the fake engine as the configured host "local" and an audit log in memory. */
async function withLocalHost(fn: (audit: Array<Record<string, unknown>>) => Promise<void>) {
  const { getHost } = await import("../../src/config/hosts");
  const { prisma } = await import("../../src/db/client");
  assert.ok(prisma);
  const rows: Array<Record<string, unknown>> = [];
  const user = { sessionVersion: 0, role: "ADMIN" };
  await withPatched(
    prisma.auditLog,
    {
      create: async ({ data }: { data: Record<string, unknown> }) => (rows.push(data), { ...data, id: rows.length }),
      update: async ({ where, data }: { where: { id: number }; data: object }) =>
        Object.assign(rows[where.id - 1], data),
    },
    () =>
      withPatched(prisma.user, { findUnique: async () => user }, () =>
        withPatched(getHost("local"), { provider: "DOCKER", docker: { socketPath: engine.socketPath } }, () =>
          fn(rows),
        ),
      ),
  );
}

const post = (url: string, action: string) =>
  fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ action }) });

describe("container logs", () => {
  test("API-002: a log answer is limited in bytes and keeps the newest lines", async () => {
    engine.containers.get(WEB)!.logs = Array.from({ length: 700 }, (_, i) => [1, `${i} ${"x".repeat(16_000)}\n`]);
    const { content, truncated } = await docker.readContainerLogs(host, WEB, { tail: 5000 });
    assert.ok(content.length <= 4 * 1024 * 1024, `${content.length} characters`);
    assert.equal(truncated, true);
    assert.match(content, /^\d+ x/, "starts with a whole line");
    assert.match(content, /\n699 x+\n$/);
  });

  test("API-002: one user holds at most four log answers at a time", async () => {
    let waiting = 0;
    let release = () => {};
    const gate = new Promise<void>((r) => (release = r));
    intercept((req, res) => {
      if (!req.url?.includes("/logs")) return false;
      waiting++;
      void gate.then(() => res.writeHead(200).end(logFrame(1, "line\n")));
      return true;
    });
    await withLocalHost(async () => {
      const url = await appFor({ id: "many", role: "VIEWER" });
      const answers = Array.from({ length: 6 }, () => fetch(`${url}/containers/${WEB}/logs`).then((r) => r.status));
      const first = await Promise.race([...answers, new Promise((r) => setTimeout(() => r("none refused"), 1000))]);
      await until(() => waiting >= 4, "four reads at the engine").finally(release);
      assert.equal(waiting, 4);
      assert.equal(first, 429);
      assert.deepEqual((await Promise.all(answers)).sort(), [200, 200, 200, 200, 429, 429]);
      assert.equal((await fetch(`${url}/containers/${WEB}/logs`)).status, 200, "the slots are free again");
    });
  });

  test("API-003: LineSplitter slices oversized chunks to MAX_LIVE_LINE without stranding a remainder", () => {
    const splitter = new LineSplitter();
    const first = splitter.push("x".repeat(112 * 1024));
    const second = splitter.push("x".repeat(16 * 1024));
    const all = [...first, ...second];
    assert.deepEqual(
      all.map((p) => p.length),
      [64 * 1024, 64 * 1024],
    );
    assert.deepEqual(splitter.end(), []);
  });

  test("API-003: a live log hands on output without a newline in pieces", async () => {
    const got: string[] = [];
    const stop = await docker.streamContainerLogs(
      host,
      WEB,
      {},
      (l) => got.push(l),
      () => {},
      () => {},
    );
    await until(() => engine.followers.size === 1);
    const [res] = Array.from(engine.followers);
    for (let i = 0; i < 64; i++) res.write(logFrame(1, "x".repeat(16 * 1024)));
    await until(() => got.join("").length === 1024 * 1024, "all of the megabyte arrived");
    assert.ok(got.every((l) => l.length <= 128 * 1024));
    stop();
  });

  test("API-007: a live log ends when Docker ends it, with the last partial line", async () => {
    const got: string[] = [];
    let ended = 0;
    await docker.streamContainerLogs(
      host,
      WEB,
      {},
      (l) => got.push(l),
      () => {},
      () => ended++,
    );
    await until(() => engine.followers.size === 1);
    Array.from(engine.followers)[0].end(logFrame(1, "last words"));
    await until(() => ended > 0, "the end is reported");
    await new Promise((r) => setTimeout(r, 20));
    assert.deepEqual([got, ended], [["last words"], 1]);
  });

  test("API-011: a long search text does not block the server", async () => {
    engine.containers.get(WEB)!.logs = Array.from({ length: 200 }, () => [1, `${"-".repeat(16_000)}\n`]);
    await withLocalHost(async () => {
      const url = await appFor({ id: "grep", role: "VIEWER" });
      const started = performance.now();
      const res = await fetch(`${url}/containers/${WEB}/logs?tail=5000&grep=${"-".repeat(7000)}x`);
      const { content } = (await res.json()) as { content: string };
      assert.ok(performance.now() - started < 1500, "answers quickly");
      assert.ok(content.length > 0, "the text is cut at 200 characters");
    });
  });

  test("API-012: Docker's own error text does not reach the browser", async () => {
    intercept((req, res) => {
      if (!req.url?.includes("/logs")) return false;
      res.writeHead(500, { "content-type": "application/json" });
      res.end(JSON.stringify({ message: "open /var/lib/docker/secret-path: permission denied" }));
      return true;
    });
    await withLocalHost(async () => {
      const url = await appFor({ id: "err", role: "VIEWER" });
      for (const path of ["stacks/shop/logs", `containers/${WEB}/logs/stream`]) {
        const text = await (await fetch(`${url}/${path}`)).text();
        assert.match(text, /Logs are not available for this container/, path);
        assert.doesNotMatch(text, /secret-path/, path);
      }
    });
  });
});

describe("Docker calls", () => {
  test("LOGIC-001: a call that Docker never answers fails, also inside the metrics round", async () => {
    intercept((req) => req.url?.includes(`/containers/${WEB}/stats`) ?? false);
    await withPatched(docker.DOCKER_TIMEOUT_MS ?? {}, { call: 100 }, async () => {
      const call = docker.getContainerStats(host, WEB).then(
        () => "answer",
        () => "failed",
      );
      assert.equal(
        await Promise.race([call, new Promise((r) => setTimeout(() => r("still waiting"), 2000))]),
        "failed",
      );
    });
  });

  test("API-007: a quiet live log has no time limit", async () => {
    await withPatched(docker.DOCKER_TIMEOUT_MS ?? {}, { call: 50 }, async () => {
      let ended = 0;
      const stop = await docker.streamContainerLogs(
        host,
        WEB,
        {},
        () => {},
        () => ended++,
        () => ended++,
      );
      await new Promise((r) => setTimeout(r, 200));
      assert.equal(ended, 0);
      stop();
    });
  });
});

describe("container actions", () => {
  test("LOGIC-013: ContainerYard and its Redis cannot be stopped from the page", async (t) => {
    t.mock.method(os, "hostname", () => OWN.slice(0, 12));
    const redisUrl = process.env.REDIS_URL;
    process.env.REDIS_URL = "redis://:pw@redis:6379/0";
    t.after(() => (process.env.REDIS_URL = redisUrl));
    for (const [ref, action] of [
      [OWN, "stop"],
      ["containeryard", "remove"],
      [REDIS, "stop"],
      [REDIS, "pause"],
    ] as const) {
      await assert.rejects(docker.performAction(host, ref, action), { status: 409 }, `${action} ${ref}`);
    }
    assert.deepEqual(
      engine.requests.filter((r) => r.method !== "GET"),
      [],
    );
    engine.containers.get(REDIS)!.labels = compose("shop", "redis");
    await docker.performAction(host, REDIS, "stop"); // the Redis of another project
    await docker.performAction(host, OWN, "restart");
  });

  test("LOGIC-014: a stack action tells which containers changed", async () => {
    intercept((req, res) => {
      if (!req.url?.includes(`/containers/${DB}/stop`)) return false;
      res.writeHead(500, { "content-type": "application/json" });
      res.end(JSON.stringify({ message: "secret detail" }));
      return true;
    });
    await withLocalHost(async (audit) => {
      const res = await post(`${await appFor({ id: "ops", role: "ADMIN" })}/stacks/shop/action`, "stop");
      assert.equal(res.status, 207);
      const body = (await res.json()) as { success: boolean; results: Array<{ name: string; outcome: string }> };
      assert.equal(body.success, false);
      assert.deepEqual(
        body.results.map((r) => [r.name, r.outcome]),
        [
          ["web", "success"],
          ["db", "failed"],
        ],
      );
      assert.doesNotMatch(JSON.stringify(body), /secret detail/);
      assert.equal(audit.length, 1);
      assert.equal(audit[0].outcome, "failure");
      assert.match(String(audit[0].detail), /1 of 2 containers: web; db failed/);
    });
  });

  test("LOGIC-017: an action hits the container that was looked up, also when its name moves", async () => {
    intercept((req) => {
      if (req.method === "POST") return false;
      const [web, db] = [engine.containers.get(WEB)!, engine.containers.get(DB)!];
      if (req.url?.endsWith("/containers/web/json")) setImmediate(() => ([web.name, db.name] = ["web-old", "web"]));
      return false;
    });
    const result = await docker.performAction(host, "web", "stop");
    assert.equal(result.id, WEB);
    assert.deepEqual([engine.containers.get(WEB)!.state, engine.containers.get(DB)!.state], ["exited", "running"]);
  });

  test("LOGGING-001: an action is in the audit log before it runs", async () => {
    await withLocalHost(async (audit) => {
      const url = await appFor({ id: "ops2", role: "ADMIN" });
      let seen: unknown;
      intercept((req) => {
        if (req.url?.includes("/stop")) seen = audit[0]?.outcome;
        return false;
      });
      assert.equal((await post(`${url}/containers/${WEB}/actions`, "stop")).status, 200);
      assert.equal(seen, "started");
      assert.deepEqual(
        audit.map((r) => [r.outcome, r.target, r.detail]),
        [["success", "web", "state: exited"]],
      );
    });
  });
});
