/** Findings of the audit of 2027-01-01 in the routes that read much: logs, stats and metrics. */
import "./_testEnv";
import { after, afterEach, before, beforeEach, test, mock } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import os from "node:os";
import { getHost, type HostConfig } from "../../src/config/hosts";
import { prisma } from "../../src/db/client";
import { createExpressErrorHandler } from "../../src/lib/httpError";
import { statsCache } from "../../src/lib/ttlCache";
import * as docker from "../../src/services/docker";
import { logFrame, startFakeDockerEngine, type FakeEngine } from "./_fakeDockerEngine";
import { appAs, listen, until, withPatched, type TestUser } from "./_http";

const WEB = "a".repeat(64);
const OWN = `0123456789ab${"c".repeat(52)}`;
const labels = { "com.docker.compose.project": "cy" };
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

let engine: FakeEngine;
let host: HostConfig;
before(() => {
  mock.method(console, "log", () => {});
  mock.method(console, "error", () => {});
});
beforeEach(async () => {
  engine = await startFakeDockerEngine([
    { id: WEB, name: "web", image: "web", state: "running", labels, logs: [[1, "2027-01-01T00:00:00.1Z from web\n"]] },
    {
      id: OWN,
      name: "containeryard",
      image: "cy",
      state: "running",
      labels,
      logs: [[1, "2027-01-01T00:00:00.2Z secret path\n"]],
    },
  ]);
  host = Object.assign(getHost("local"), { provider: "DOCKER", docker: { socketPath: engine.socketPath } });
  statsCache.invalidate();
});
afterEach(() => engine.close());
after(() => mock.restoreAll());

async function urlFor(user: TestUser): Promise<string> {
  const { hostsRouter } = await import("../../src/routes/hosts");
  const { stacksRouter } = await import("../../src/routes/stacks");
  const { metricsRouter } = await import("../../src/routes/metrics");
  const { logDownloadRouter } = await import("../../src/routes/logDownload");
  const app = appAs(user);
  app.use("/api/hosts", hostsRouter, stacksRouter, metricsRouter);
  app.use("/api/logs/download", logDownloadRouter);
  app.use(createExpressErrorHandler());
  return listen(app);
}

for (const path of [
  `/api/hosts/local/containers/${WEB}/logs`,
  "/api/hosts/local/stacks/cy/logs",
  `/api/logs/download?scope=container&hostId=local&containerId=${WEB}`,
]) {
  test(`API-001: clients that leave do not open more log reads than allowed (${path.split("?")[0].replace(WEB, "…")})`, async () => {
    // Two containers in the stack: four answers are at most eight reads.
    const limit = path.includes("stacks") ? 8 : 4;
    let open = 0;
    let most = 0;
    let begun = 0;
    const [normal] = engine.server.listeners("request") as http.RequestListener[];
    engine.server.removeAllListeners("request");
    engine.server.on("request", (req, res) => {
      if (!req.url?.includes("/logs")) return normal(req, res);
      begun++;
      most = Math.max(most, ++open);
      res.writeHead(200).write(logFrame(1, "a line of a log that never ends\n"));
      res.on("close", () => open--);
    });
    const url = await urlFor({ id: `leaver ${path}`, role: "ADMIN" });
    // At least 20 clients. On a busy machine some leave before their read begins: then more come.
    for (let i = 0; i < 20 || (begun < 4 && i < 400); i++) {
      const request = new AbortController();
      const answer = fetch(url + path, { signal: request.signal }).catch(() => undefined);
      await pause(15);
      request.abort();
      await answer;
    }
    assert.ok(begun >= 4, `${begun} reads began`);
    assert.ok(most <= limit, `${most} reads at once`);
    await until(() => open === 0, "the reads end when the client leaves", 10_000);
  });
}

test("API-001: a read that goes on after the client left keeps its slot", async () => {
  const { readSlots } = await import("../../src/lib/readSlots");
  let end = () => {};
  const work = new Promise<void>((r) => (end = r));
  const app = appAs({ id: "slow", role: "VIEWER" });
  let calls = 0;
  app.get(
    "/",
    readSlots({ perUser: 1, total: 1, message: "busy" })(async (_req, res) => {
      if (calls++ === 0) await work;
      res.end("done");
    }),
  );
  const url = await listen(app);
  const request = new AbortController();
  const first = fetch(url, { signal: request.signal }).catch(() => undefined);
  await until(() => calls === 1);
  request.abort();
  await first;
  await pause(20);
  assert.equal((await fetch(url)).status, 429, "the work is still going on");
  end();
  await pause(20);
  assert.equal((await fetch(url)).status, 200);
});

test("API-004: one user has at most two metrics reads at a time, and the slots come back", async () => {
  let end = () => {};
  const database = new Promise<void>((r) => (end = r));
  let waiting = 0;
  await withPatched(
    prisma!.containerMetricsHourly,
    { findMany: async () => (waiting++, await database, []) },
    async () => {
      const url = await urlFor({ id: "metrics", role: "VIEWER" });
      const paths = [
        `containers/${WEB}/metrics/history?days=1`,
        "metrics/export/csv?days=1",
        `containers/${WEB}/metrics/export/csv?days=1`,
      ];
      let refused = 0;
      const answers = Array.from({ length: 9 }, (_, i) =>
        fetch(`${url}/api/hosts/local/${paths[i % 3]}`).then((r) => {
          void r.arrayBuffer();
          if (r.status === 429) refused++;
          return r.status;
        }),
      );
      await until(() => waiting >= 2 && refused === 7);
      await pause(50);
      assert.equal(waiting, 2);
      end();
      assert.deepEqual((await Promise.all(answers)).sort(), [200, 200, ...Array.from({ length: 7 }, () => 429)]);
      await pause(20);
      assert.equal((await fetch(`${url}/api/hosts/local/${paths[0]}`)).status, 200);
    },
  );
});

test("API-005: each way to write a container shares one stats call", async () => {
  const refs = [WEB, "web", ...Array.from({ length: 38 }, (_, i) => WEB.slice(0, 12 + i))];
  const answers = await Promise.all(refs.map((ref) => docker.getContainerStats(host, ref)));
  assert.equal(engine.requests.filter((r) => r.path.endsWith("/stats")).length, 1);
  assert.ok(answers.every((a) => a.id === WEB));
  await assert.rejects(docker.getContainerStats(host, "gone"), { status: 404 });
});

test("LOGGING-001: the app's own log is for administrators, whatever the container is called", async (t) => {
  t.mock.method(os, "hostname", () => OWN.slice(0, 12));
  const viewer = await urlFor({ id: "viewer", role: "VIEWER" });
  const admin = await urlFor({ id: "admin", role: "ADMIN" });
  for (const ref of [OWN, OWN.slice(0, 12), OWN.slice(0, 5), "containeryard"]) {
    for (const path of ["logs", "logs/stream"]) {
      const url = `/api/hosts/local/containers/${ref}/${path}`;
      const refused = await fetch(viewer + url);
      assert.equal(refused.status, 403, `${ref} ${path}`);
      assert.doesNotMatch(await refused.text(), /secret/);
    }
    assert.match(await (await fetch(`${admin}/api/hosts/local/containers/${ref}/logs`)).text(), /secret path/);
  }
  assert.match(await (await fetch(`${viewer}/api/hosts/local/containers/web/logs`)).text(), /from web/);
  const stack = await (await fetch(`${viewer}/api/hosts/local/stacks/cy/logs`)).text();
  assert.match(stack, /from web/);
  assert.match(stack, /\[containeryard\] The log of ContainerYard itself is for administrators/);
  assert.doesNotMatch(stack, /secret/);
  assert.match(await (await fetch(`${admin}/api/hosts/local/stacks/cy/logs`)).text(), /secret path/);
});
