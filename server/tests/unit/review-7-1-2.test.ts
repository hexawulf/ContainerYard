/** Faults that the review of 7.1.2 found. */
import "./_testEnv";
import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import express from "express";
import session from "express-session";
import { prisma } from "../../src/db/client";
import { HoldTimer } from "../../src/lib/alertEval";
import { logReadSlot } from "../../src/lib/readSlots";
import { parseCadvisorContainer, effectiveMemoryLimit } from "../../src/lib/cadvisorData";
import { requireAuth } from "../../src/middleware/auth";
import { getCadvisorService } from "../../src/services/cadvisor";
import type { ContainerStats } from "../../src/models/containers";
import * as docker from "../../src/services/docker";
import { container, remoteHost, rule, setup } from "./_alertWorker";
import { listen, until, withPatched } from "./_http";

const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));
const PATH = `/docker/${"a".repeat(64)}`;

test("a log request that is cancelled during the session check keeps no slot", async () => {
  const app = express();
  let arrived = 0;
  let checked = 0;
  app.use((_req, _res, next) => (arrived++, next()));
  app.use((req, _res, next) => (Object.assign(req, { session: { user: { id: "u1" } } }), next()));
  app.get(
    "/logs",
    (_req, _res, next) => void setTimeout(() => (checked++, next()), 30),
    logReadSlot(async (_req, res) => {
      await pause(5); // reads the log
      if (!res.destroyed) res.end("log");
    }),
  );
  const url = new URL(await listen(app));
  for (let i = 1; i <= 6; i++) {
    const socket = net.connect(Number(url.port), url.hostname, () =>
      socket.write("GET /logs HTTP/1.1\r\nHost: x\r\n\r\n"),
    );
    await until(() => arrived === i); // on a busy machine, 10 ms were not enough
    socket.destroy();
    await until(() => checked === i);
  }
  assert.equal((await fetch(new URL("/logs", url))).status, 200);
});

test("a cAdvisor host whose machine address fails keeps its memory, so alerts stay as they are", async (t) => {
  let machine: "ok" | "error" | "silent" = "ok";
  const limits: number[] = [];
  const entry = {
    name: PATH,
    aliases: ["web"],
    spec: { memory: { limit: 0 } },
    stats: [{ timestamp: "2026-12-24T00:00:05Z", memory: { working_set: 950 } }],
  };
  const base = await listen((req, res) => {
    if (!req.url?.endsWith("/machine")) return void res.end(JSON.stringify([entry]));
    if (machine === "ok") res.end('{"memory_capacity":1000}');
    if (machine === "error") res.writeHead(503).end();
  });
  const host = { ...remoteHost, cadvisorUrl: base };
  const { w, check } = setup({ hosts: [host] });
  w.containers.edge = [container({ id: PATH, hostId: "edge", provider: "CADVISOR_ONLY" })];
  w.rules = [rule({ conditionType: "memory_percent", operator: ">", threshold: "90" })];
  w.stats = async () => {
    const { stats } = (await getCadvisorService(host)!.listContainerStats(host))[0];
    limits.push(stats.memoryLimit);
    return stats;
  };
  await check();
  const realNow = Date.now;
  let shift = 0;
  t.mock.method(Date, "now", () => realNow() + shift);
  for (const state of ["error", "ok", "silent"] as const) {
    machine = state;
    shift += 61 * 60_000;
    const before = performance.now();
    await check(2);
    assert.ok(performance.now() - before < 2000, `the check does not wait when the address is ${state}`);
  }
  assert.equal(w.sent.length, 1, w.sent.join("\n"));
  assert.deepEqual(new Set(limits), new Set([1000]), "the known value is used all the time");
});

test("the first question for the memory of a cAdvisor host holds up an answer for a few seconds only", async () => {
  const entry = {
    name: PATH,
    aliases: ["web"],
    spec: { memory: { limit: 0 } },
    stats: [{ timestamp: "2026-12-24T00:00:05Z", memory: { working_set: 950 } }],
  };
  const base = await listen((req, res) => void (req.url?.endsWith("/machine") || res.end(JSON.stringify([entry]))));
  const host = { ...remoteHost, id: "slow", cadvisorUrl: base };
  const before = performance.now();
  const [{ stats }] = await getCadvisorService(host)!.listContainerStats(host);
  assert.ok(performance.now() - before < 6000);
  assert.deepEqual([stats.memoryLimit, stats.memoryUsage], [0, 950]);
});

test("a memory rule says nothing about a container without a known limit", async () => {
  const { w, check } = setup();
  w.rules = [rule({ conditionType: "memory_percent", operator: "<", threshold: "5" })];
  w.stats = async () =>
    ({ cpuPercent: 0, memoryPercent: 0, memoryUsage: 900, memoryLimit: 0 }) as Awaited<
      ReturnType<typeof docker.getContainerStats>
    >;
  await check(3);
  assert.equal(w.rows.length, 0);
});

test("a Docker answer that begins and never ends fails, also when Docker cuts the connection", async (t) => {
  const socketPath = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "cy-review-")), "d.sock");
  let cut = false;
  const server = http.createServer((_req, res) => {
    res.writeHead(200, { "Content-Type": "application/json" });
    res.write("[");
    if (cut) setTimeout(() => res.destroy(), 20);
  });
  await new Promise<void>((r) => server.listen(socketPath, r));
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  const host = { ...remoteHost, id: "stall", provider: "DOCKER" as const, docker: { socketPath } };
  await withPatched(docker.DOCKER_TIMEOUT_MS, { call: 150 }, async () => {
    for (cut of [false, true]) {
      const call = docker.listContainers(host).then(
        () => "answer",
        () => "failed",
      );
      assert.equal(await Promise.race([call, pause(2000).then(() => "still waiting")]), "failed", `cut: ${cut}`);
    }
  });
});

test("a session from before the update stays signed out when its stream ends after the sign-out", async () => {
  const user = { id: "u1", email: "a@example.invalid", role: "VIEWER", sessionVersion: 0 };
  await withPatched(prisma!, { user: { findUnique: async () => user } }, async () => {
    const app = express();
    app.use(session({ secret: "x", resave: false, saveUninitialized: false, cookie: { maxAge: 1e9 } }));
    let end = () => {};
    app.get("/old", (req, res) => (Object.assign(req.session, { user }), void res.end()));
    app.get("/stream", requireAuth, (_req, res) => {
      res.write("hi");
      end = () => res.end();
    });
    app.post("/logout", requireAuth, (req, res) => void req.session.destroy(() => res.end()));
    app.get("/me", requireAuth, (_req, res) => void res.end());
    const base = await listen(app);
    const cookie = (await fetch(`${base}/old`)).headers.get("set-cookie")!.split(";")[0];
    const headers = { cookie };
    const stream = await fetch(`${base}/stream`, { headers });
    await fetch(`${base}/logout`, { method: "POST", headers });
    end();
    await stream.text();
    await pause(50);
    assert.equal((await fetch(`${base}/me`, { headers })).status, 401);
  });
});

test("extreme numbers and wrong times from cAdvisor are no values", () => {
  assert.equal(effectiveMemoryLimit(1e-300, undefined), 0);
  const parsed = parseCadvisorContainer({
    name: PATH,
    spec: { creation_time: "yesterday (soon)", memory: { limit: 1e300 } },
    stats: [{ timestamp: "<b>now</b>", memory: { usage: 1e308 }, network: { interfaces: [{ rx_bytes: 1e308 }] } }],
  })!;
  assert.equal(parsed.spec?.creation_time, undefined);
  assert.equal(parsed.spec?.memory?.limit, undefined);
  assert.equal(parsed.stats[0].timestamp, "");
  assert.equal(parsed.stats[0].memory?.usage, undefined);
  assert.equal(parsed.stats[0].network?.interfaces?.[0].rx_bytes, undefined);
});

test("a check without time to read a container does not end its streak, for ten minutes at most", () => {
  const minute = 60_000;
  const holds = new HoldTimer(1.5 * minute);
  assert.equal(holds.held("a", true, 0, 5 * minute), false);
  for (let m = 1; m < 5; m++) holds.skipped("a", m * minute);
  assert.equal(holds.held("a", true, 5 * minute, 5 * minute), true);
  for (let m = 6; m < 20; m++) holds.skipped("a", m * minute);
  assert.equal(holds.held("a", true, 20 * minute, 5 * minute), false, "nobody looked for 15 minutes");
});

test("before the end, the worker waits for a delivery that is under way", async () => {
  const { w, worker } = setup();
  w.containers.local = [
    container({ id: "a", name: "a", state: "exited" }),
    container({ id: "b", name: "b", state: "exited" }),
  ];
  w.send = async (_channel, message) => {
    await pause(100);
    w.sent.push(message);
  };
  void worker.checkAlerts();
  await pause(30);
  worker.stop();
  await worker.flush(3000);
  assert.equal(w.sent.length, 2);
});

test("log lines that were left out by size are reported", async (t) => {
  const lines: string[] = [];
  t.mock.method(console, "warn", (...a: unknown[]) => lines.push(a.join(" ")));
  t.mock.method(console, "log", (...a: unknown[]) => lines.push(a.join(" ")));
  const { w, check } = setup();
  w.rules = [rule({ conditionType: "log_pattern", threshold: "nothing" })];
  w.logs = `${new Date(w.now + 1000).toISOString()} one\n`;
  await check();
  assert.ok(!lines.some((l) => l.includes("4 MB")));
  w.logs = `${new Date(w.now + 60_000).toISOString()} two\n`;
  w.logsTruncated = true;
  await check();
  assert.ok(lines.some((l) => l.includes("4 MB")));
});

/** One check lasts 0.3 s here and not 30 s, and a value takes 0.05 s: about 30 containers per check. */
function busyHost(t: TestContext, count: number, durationMinutes: number) {
  const real = globalThis.setTimeout;
  t.mock.method(globalThis, "setTimeout", (fn: () => void, ms = 0, ...rest: unknown[]) => real(fn, ms / 100, ...rest));
  const world = setup();
  const { w } = world;
  // The clock moves during a check, as fast as the timers.
  let base = w.now - performance.now() * 100;
  Object.defineProperty(w, "now", {
    get: () => base + performance.now() * 100,
    set: (value: number) => {
      base = value - performance.now() * 100;
    },
  });
  w.containers.local = Array.from({ length: count }, (_, i) => container({ id: `c${i}`, name: `n${i}` }));
  w.rules = [rule({ conditionType: "cpu_percent", operator: ">", threshold: "80", durationMinutes })];
  const answer = { cpuPercent: 99, memoryPercent: 0, memoryUsage: 0, memoryLimit: 0 } as ContainerStats;
  /** Containers in `stuck` answer long after the check is over. */
  const answersAfter = (stuck: (id: string) => boolean, usual = 50) => {
    w.stats = async (_host, id) => {
      await new Promise((r) => real(r, stuck(id) ? 600 : usual));
      return answer;
    };
  };
  answersAfter(() => false);
  /** Checks a minute apart, until so many alerts fired or `max` checks are over. */
  const checkUntil = async (alerts: number, max: number) => {
    for (let i = 0; i < max && w.rows.length < alerts; i++) {
      await world.worker.checkAlerts();
      w.now += 60_000;
    }
    return w.rows.length;
  };
  return { answersAfter, checkUntil };
}

test("on a host with more containers than one check can read, every container gets its turn", async (t) => {
  assert.equal(await busyHost(t, 100, 0).checkUntil(100, 9), 100);
});

test("rules with a duration also fire there", async (t) => {
  assert.equal(await busyHost(t, 60, 5).checkUntil(60, 18), 60);
});

test("containers that never answer in time do not keep the others from their turn", async (t) => {
  const { answersAfter, checkUntil } = busyHost(t, 25, 0);
  answersAfter((id) => ["c0", "c1", "c2", "c3", "c4"].includes(id));
  assert.equal(await checkUntil(20, 6), 20);
});

test("containers that the end of a check cuts off are first in the next one", async (t) => {
  const { answersAfter, checkUntil } = busyHost(t, 25, 0);
  answersAfter(() => false, 125); // ten are read, five are cut off, ten wait: always the same five
  assert.equal(await checkUntil(25, 6), 25);
});
