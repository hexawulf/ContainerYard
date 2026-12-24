/** Findings of the audit of 2026-12-24 in the Docker service and the log routes. */
import "./_testEnv";
import { after, afterEach, before, beforeEach, describe, test, mock } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import os from "node:os";
import type { HostConfig } from "../../src/config/hosts";
import { createExpressErrorHandler } from "../../src/lib/httpError";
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
  host = { id: "local", name: "local", provider: "DOCKER", nodeLabel: "local", docker: { socketPath: engine.socketPath } };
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
  await withPatched(prisma.auditLog, {
    create: async ({ data }: { data: Record<string, unknown> }) => (rows.push(data), { ...data, id: rows.length }),
    update: async ({ where, data }: { where: { id: number }; data: object }) => Object.assign(rows[where.id - 1], data),
  }, () => withPatched(prisma.user, { findUnique: async () => user }, () =>
    withPatched(getHost("local"), { provider: "DOCKER", docker: { socketPath: engine.socketPath } }, () => fn(rows))));
}

const post = (url: string, action: string) =>
  fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ action }) });

describe("Docker calls", () => {
  test("LOGIC-001: a call that Docker never answers fails, also inside the metrics round", async () => {
    intercept((req) => req.url?.includes(`/containers/${WEB}/stats`) ?? false);
    await withPatched(docker.DOCKER_TIMEOUT_MS ?? {}, { call: 100 }, async () => {
      const call = docker.getContainerStats(host, WEB).then(() => "answer", () => "failed");
      assert.equal(await Promise.race([call, new Promise((r) => setTimeout(() => r("still waiting"), 2000))]), "failed");
    });
  });

});

