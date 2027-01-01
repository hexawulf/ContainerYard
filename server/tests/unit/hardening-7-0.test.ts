/** Regression tests for the robustness fixes that went into 7.0.0. */
import "./_testEnv";
import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import express, { type Request, type Response } from "express";
import type { HostConfig } from "../../src/config/hosts";
import type { FollowContext } from "../../src/routes/hostLogShared";

const closers: Array<() => void> = [];
after(() => closers.forEach((close) => close()));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "cy-hardening-"));
closers.push(() => fs.rmSync(tmp, { recursive: true, force: true }));

async function listen(handler: http.RequestListener): Promise<string> {
  const server = http.createServer(handler);
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  closers.push(() => {
    server.closeAllConnections();
    server.close();
  });
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

const until = async (done: () => boolean) => {
  for (let i = 0; i < 1000 && !done(); i++) await new Promise((r) => setTimeout(r, 5));
  assert.ok(done(), "condition was not met in time");
};

/** An app with a signed-in user, as the routers expect it. */
function appAs(role: string, id = "u1") {
  const app = express();
  app.use(express.json({ limit: "1mb" }));
  app.use((req, _res, next) => {
    Object.assign(req, {
      session: { user: { id: String(req.headers["x-user"] ?? id), email: "u@example.invalid", role } },
    });
    next();
  });
  return app;
}

async function db() {
  const { prisma } = await import("../../src/db/client");
  assert.ok(prisma);
  return prisma;
}

describe("webhook deadline", () => {
  test("a receiver that trickles its answer does not hold the sender", async () => {
    const { postWebhook } = await import("../../src/lib/safeWebhook");
    const policy = { allowPrivate: true, allowedHosts: new Set<string>() };
    const url = await listen((req, res) => {
      req.resume();
      if (req.url === "/body") res.writeHead(200);
      // "/head" sends bytes of the header section and never finishes it.
      const raw = req.url === "/head" ? res.socket! : res;
      if (req.url === "/head") raw.write("HTTP/1.1 200 OK\r\nX-A: ");
      const timer = setInterval(() => raw.write("x"), 20);
      res.on("close", () => clearInterval(timer));
    });
    const started = Date.now();
    assert.deepEqual(await postWebhook(`${url}/body`, {}, {}, { timeoutMs: 300, policy }), { status: 200 });
    await assert.rejects(postWebhook(`${url}/head`, {}, {}, { timeoutMs: 300, policy }), /timed out after 300 ms/);
    assert.ok(Date.now() - started < 3000);
  });
});

describe("live streams", () => {
  test("a client that left before the stream opened holds no slot and starts no tail", async () => {
    const { followLocalFile } = await import("../../src/routes/hostLogFollowLocal");
    const { getActiveSseStreamCount } = await import("../../src/lib/sseGuard");
    const file = path.join(tmp, "a.log");
    fs.writeFileSync(file, "line\n");
    let opened = false;
    const url = await listen(
      appAs("ADMIN", "gone").use(async (req: Request, res: Response) => {
        await until(() => res.destroyed);
        await followLocalFile(
          {
            req,
            res,
            hostId: "local",
            name: "a",
            options: { tail: 5 },
            keep: () => true,
            heartbeatMs: 60_000,
            checkSseSession: async () => true,
          } as unknown as FollowContext,
          file,
        );
        opened = true;
      }),
    );
    const request = http.get(url);
    request.on("error", () => undefined);
    setTimeout(() => request.destroy(), 20);
    await until(() => opened);
    assert.equal(getActiveSseStreamCount("gone"), 0);
  });

  test("a client that stops reading is cut off", async () => {
    const { MAX_SSE_BACKLOG_BYTES, writeSse } = await import("../../src/lib/sseGuard");
    let worst = 0;
    let closed = false;
    const url = await listen((_req, res) => {
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      const timer = setInterval(() => {
        writeSse(res as Response, `data: ${"x".repeat(1024 * 1024)}\n\n`);
        worst = Math.max(worst, res.writableLength);
      }, 1);
      res.on("close", () => {
        clearInterval(timer);
        closed = true;
      });
    });
    http
      .get(url, (res) => {
        res.on("error", () => undefined);
        res.pause();
      })
      .on("error", () => undefined);
    await until(() => closed);
    assert.ok(worst <= MAX_SSE_BACKLOG_BYTES + 2 * 1024 * 1024, `backlog ${worst}`);
  });
});

describe("metrics export", () => {
  const HOUR = 60 * 60 * 1000;
  const top = Math.floor(Date.now() / HOUR) * HOUR;
  const rows = Array.from({ length: 24 * 8 }, (_, i) => ({
    id: i + 1,
    hostId: "local",
    containerId: "c1",
    containerName: i % 2 ? "=cmd" : "web",
    aggregatedAt: new Date(top - (24 * 8 - 1 - i) * HOUR),
    avgCpuPercent: "1.00",
    maxCpuPercent: "2.00",
    avgMemoryPercent: "3.00",
    maxMemoryPercent: "4.00",
    avgMemoryBytes: "5",
    maxMemoryBytes: "6",
    totalNetworkRx: null,
    totalNetworkTx: "7",
    totalBlockRead: null,
    totalBlockWrite: null,
    sampleCount: 60,
    createdAt: new Date(top),
  }));
  let url = "";
  let largest = 0;
  let broken = false;

  before(async () => {
    const prisma = await db();
    Object.assign(prisma.containerMetricsHourly, {
      findMany: async ({ where }: { where: { aggregatedAt: { gte: Date; lt?: Date } } }) => {
        if (broken) throw new Error("database is gone");
        const { gte, lt } = where.aggregatedAt;
        const found = rows.filter((r) => r.aggregatedAt >= gte && (!lt || r.aggregatedAt < lt));
        largest = Math.max(largest, found.length);
        return found;
      },
    });
    const { metricsRouter } = await import("../../src/routes/metrics");
    url = await listen(appAs("VIEWER").use("/api/hosts", metricsRouter));
  });

  test("returns every row once and in order, reading one day at a time", async () => {
    const json = await fetch(`${url}/api/hosts/local/metrics/export/csv?days=90&format=json`);
    assert.match(json.headers.get("content-disposition") ?? "", /^attachment; filename="metrics-local-\d+\.json"$/);
    assert.deepEqual(await json.json(), JSON.parse(JSON.stringify(rows)));
    assert.ok(largest <= 25, `${largest} rows in one step`);

    const csv = (await (await fetch(`${url}/api/hosts/local/metrics/export/csv?days=90`)).text()).split("\n");
    assert.equal(csv.length, rows.length + 1);
    assert.equal(csv[0].split(",").length, 14);
    assert.equal(csv[2], `c1,'=cmd,${rows[1].aggregatedAt.toISOString()},1.00,2.00,3.00,4.00,5,6,,7,,,60`);

    const one = (await (await fetch(`${url}/api/hosts/local/containers/c1/metrics/export/csv?days=90`)).text()).split(
      "\n",
    );
    assert.equal(one[0].split(",").length, 12);
    assert.equal(one.length, rows.length + 1);
  });

  test("no rows give an empty list and a bare CSV header", async () => {
    const kept = rows.splice(0);
    assert.equal(await (await fetch(`${url}/api/hosts/local/metrics/export/csv?format=json`)).text(), "[]");
    assert.equal((await (await fetch(`${url}/api/hosts/local/metrics/export/csv`)).text()).split("\n").length, 1);
    rows.push(...kept);
  });

  test("a database error is an error answer, and the number of exports is limited", async () => {
    broken = true;
    assert.equal((await fetch(`${url}/api/hosts/local/metrics/export/csv`)).status, 500);
    broken = false;
    const codes: number[] = [];
    for (let i = 0; i < 25; i++) {
      const r = await fetch(`${url}/api/hosts/local/metrics/export/csv`);
      await r.arrayBuffer();
      codes.push(r.status);
    }
    assert.equal(codes.at(-1), 429);
  });
});

test("the audit log stores bounded texts, also for refused requests", async () => {
  const prisma = await db();
  const stored: Array<Record<string, string | null>> = [];
  Object.assign(prisma.auditLog, {
    create: async ({ data }: { data: Record<string, string | null> }) => stored.push(data),
  });
  const { actionsRouter } = await import("../../src/routes/actions");
  const url = await listen(appAs("VIEWER").use("/api/hosts", actionsRouter));
  const r = await fetch(`${url}/api/hosts/${"h".repeat(3000)}/containers/${"c".repeat(3000)}/actions`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ action: "A".repeat(500_000) }),
  });
  assert.equal(r.status, 403);
  await until(() => stored.length === 1);
  const lengths = Object.values(stored[0]).map((v) => v?.length ?? 0);
  assert.ok(Math.max(...lengths) <= 255, `longest value ${Math.max(...lengths)}`);
  assert.match(String(stored[0].action), /^container\.A+$/);
});

for (const method of ["PATCH", "DELETE"]) {
  test(`two admins who remove each other at once (${method}) leave one admin`, async () => {
    const users = new Map(
      ["a", "b"].map((id) => [id, { id, email: `${id}@example.invalid`, role: "ADMIN", sessionVersion: 0 }]),
    );
    const slow = () => new Promise((r) => setTimeout(r, 10));
    const prisma = await db();
    Object.assign(prisma.auditLog, { create: async () => ({}) });
    Object.assign(prisma.logBookmark, { deleteMany: () => undefined });
    Object.assign(prisma.savedSearch, { deleteMany: () => undefined });
    Object.assign(prisma.user, {
      findUnique: async ({ where }: { where: { id: string } }) => (await slow(), users.get(where.id) ?? null),
      count: async () => {
        const n = Array.from(users.values()).filter((u) => u.role === "ADMIN").length;
        await slow();
        return n;
      },
      update: async ({ where, data }: { where: { id: string }; data: { role: string } }) => {
        await slow();
        return Object.assign(users.get(where.id)!, { role: data.role });
      },
      delete:
        ({ where }: { where: { id: string } }) =>
        () =>
          users.delete(where.id),
    });
    Object.assign(prisma, {
      $transaction: async (steps: Array<(() => void) | undefined>) => {
        await slow();
        steps.forEach((step) => step?.());
      },
    });
    const { usersRouter } = await import("../../src/routes/users");
    const url = await listen(appAs("ADMIN").use("/api/users", usersRouter));
    const remove = (actor: string, target: string) =>
      fetch(`${url}/api/users/${target}`, {
        method,
        headers: { "Content-Type": "application/json", "x-user": actor },
        body: method === "PATCH" ? JSON.stringify({ role: "VIEWER" }) : undefined,
      });
    const answers = await Promise.all([remove("a", "b"), remove("b", "a")]);
    assert.deepEqual(answers.map((r) => r.status).sort(), [200, 409]);
    assert.equal(Array.from(users.values()).filter((u) => u.role === "ADMIN").length, 1);
  });
}

test("viewers see an alert rule's filter without label values", async () => {
  const { alertRuleForRole, HIDDEN_VALUE } = await import("../../src/lib/redact");
  const rule = {
    containerFilter: JSON.stringify({
      names: ["web"],
      labels: { "traefik.auth": "x:y", "com.docker.compose.project": "shop" },
    }),
  };
  assert.equal(alertRuleForRole(rule, "ADMIN"), rule);
  assert.deepEqual(JSON.parse(alertRuleForRole(rule, "VIEWER").containerFilter), {
    names: ["web"],
    labels: { "traefik.auth": HIDDEN_VALUE, "com.docker.compose.project": "shop" },
  });
  assert.equal(alertRuleForRole({ containerFilter: null }, "VIEWER").containerFilter, null);
  assert.equal(alertRuleForRole({ containerFilter: "not json" }, "VIEWER").containerFilter, "{}");
});

test("cAdvisor: redirects are not followed and errors do not carry the URL or upstream text", async () => {
  let landed = 0;
  let asked = 0;
  const target = await listen((_req, res) => {
    landed += 1;
    res.end("[]");
  });
  const upstream = await listen((req, res) => {
    asked += 1;
    if (req.url!.includes("bad")) {
      res.writeHead(400, "upstream-phrase");
      return res.end();
    }
    res.writeHead(302, { Location: target });
    res.end();
  });
  const { getCadvisorService } = await import("../../src/services/cadvisor");
  const list = async (baseUrl: string) => {
    const host: HostConfig = {
      id: "r",
      name: "r",
      provider: "CADVISOR_ONLY",
      nodeLabel: "r",
      cadvisorUrl: baseUrl,
      cadvisor: { baseUrl },
    };
    return getCadvisorService(host)!.listContainers(host);
  };
  await assert.rejects(list(upstream));
  assert.equal(landed, 0);
  assert.ok(asked > 0, "the configured address was asked");
  await assert.rejects(list(`${upstream}/bad`), (e: Error) => !e.message.includes("upstream-phrase"));
});

test("PM2 logs: a link in the log directory is ignored", async () => {
  const { newestPm2Log, newestPm2LogAsync } = await import("../../src/services/hostLogs/localProvider");
  const dir = fs.mkdtempSync(path.join(tmp, "pm2-"));
  fs.writeFileSync(path.join(dir, "app-out-0.log"), "real\n");
  fs.utimesSync(path.join(dir, "app-out-0.log"), 1, 1);
  fs.writeFileSync(path.join(tmp, "other.txt"), "other\n");
  fs.symlinkSync(path.join(tmp, "other.txt"), path.join(dir, "app-out.log"));
  assert.equal(newestPm2Log("out", dir, "app"), path.join(dir, "app-out-0.log"));
  assert.equal(await newestPm2LogAsync("out", dir, "app"), path.join(dir, "app-out-0.log"));
});

test("Docker events: an endless line is dropped and stored attributes are bounded", async () => {
  const { EventEmitter } = await import("node:events");
  const { DockerEventsHub } = await import("../../src/services/dockerEvents");
  const stream = new EventEmitter();
  const saved: Array<{ containerId: string; attributes: string | null }> = [];
  const hub = new DockerEventsHub({
    getHost: () => ({ id: "local", docker: { socketPath: "/x" } }) as never,
    openStream: async () => stream,
    saveEvent: async (row) => saved.push(row),
    recordRestart: async () => undefined,
  });
  hub.start("local");
  await until(() => stream.listenerCount("data") > 0);
  const event = (id: string, label: string) =>
    `${JSON.stringify({ Type: "container", Action: "die", Actor: { ID: id, Attributes: { name: "web", label } } })}\n`;
  for (let i = 0; i < 10; i++) stream.emit("data", "x".repeat(100_000));
  stream.emit("data", `tail of the long line\n${event("ok", "y".repeat(50_000))}`);
  stream.emit("data", event("too-long", "z".repeat(400_000)));
  stream.emit("data", event("last", "v"));
  await until(() => saved.length >= 2);
  assert.deepEqual(
    saved.map((r) => r.containerId),
    ["ok", "last"],
  );
  assert.ok(saved[0].attributes!.length < 1200);
  hub.stop();
});

describe("docker-deploy.sh", () => {
  /** Runs the script in an empty project with stand-ins for docker, gh and curl. */
  function deploy(tag: string, opts: { running: string; image?: string; env?: string; db?: (file: string) => void }) {
    const dir = fs.mkdtempSync(path.join(tmp, "deploy-"));
    const bin = path.join(dir, "bin");
    fs.mkdirSync(bin);
    // The script works in the folder above its own, so it gets a copy of its own.
    const script = path.join(dir, "scripts", "docker-deploy.sh");
    fs.mkdirSync(path.dirname(script));
    fs.copyFileSync(path.resolve("scripts/docker-deploy.sh"), script);
    fs.copyFileSync(path.resolve("scripts/sqlite-backup.mjs"), path.join(dir, "scripts", "sqlite-backup.mjs"));
    fs.mkdirSync(path.join(dir, "data"));
    const live = path.join(dir, "data", "app.db");
    if (opts.db) opts.db(live);
    else new DatabaseSync(live).exec('create table "User" (id); create table t (x); insert into t values (1)');
    fs.writeFileSync(path.join(dir, ".env"), opts.env ?? "");
    const docker = `#!/usr/bin/env bash
echo "$*" >> "${dir}/calls"
case "$*" in
  # the backup step runs for real, with the volume as a folder
  "run "*)
    while [ "$1" != --entrypoint ]; do shift; done
    cmd="$2"; shift 3
    args=("\${@//\\/data\\//${dir}/data/}"); args=("\${args[@]//\\/tmp\\/cy-backup/${dir}/cy-backup}")
    exec "$cmd" "\${args[@]}" ;;
  *" config") sed 's/^/      /; s/=/: /' "${dir}/.env" ;;
  *" ps "*) echo cid ;;
  "inspect -f {{.Image}}"* | "image inspect -f {{.Id}}"*) echo image-1 ;;
  "inspect -f {{.State"*) echo healthy ;;
  "inspect -f "*) echo "${opts.running}" ;;
  *RepoDigests}}*) echo "0xwulf/containeryard@sha256:abc" ;;
  *image.version*) echo "${opts.image ?? tag}" ;;
esac
`;
    fs.writeFileSync(path.join(bin, "docker"), docker, { mode: 0o755 });
    for (const name of ["gh", "curl"]) fs.writeFileSync(path.join(bin, name), "#!/bin/sh\necho ok\n", { mode: 0o755 });
    const r = spawnSync("bash", [script, tag], {
      cwd: dir,
      encoding: "utf8",
      env: { PATH: `${bin}:${process.env.PATH}`, HOME: dir },
    });
    const calls = fs.existsSync(path.join(dir, "calls")) ? fs.readFileSync(path.join(dir, "calls"), "utf8") : "";
    const backupDir = path.join(dir, "backups", "containeryard");
    const backups = fs.existsSync(backupDir) ? fs.readdirSync(backupDir).map((f) => path.join(backupDir, f)) : [];
    return {
      status: r.status,
      out: r.stdout + r.stderr,
      started: calls.includes(" up -d"),
      pulled: calls.includes("pull "),
      backups,
    };
  }

  test("the backup holds everything that is committed, also what a plain file copy misses", () => {
    let open: DatabaseSync | undefined;
    const r = deploy("7.1.0", {
      running: "7.0.1",
      db: (file) => {
        // the app has the database open and its last write is still in the side file
        open = new DatabaseSync(file);
        open.exec(
          'pragma journal_mode=wal; create table "User" (id); create table t (x); insert into t values (1), (2), (3)',
        );
      },
    });
    open!.close();
    assert.equal(r.status, 0, r.out);
    assert.equal(r.started, true);
    assert.equal(r.backups.length, 1);
    assert.equal(fs.statSync(r.backups[0]).mode & 0o777, 0o600, "holds password hashes: owner only");
    assert.deepEqual(
      { ...new DatabaseSync(r.backups[0], { readOnly: true }).prepare("select count(*) as n from t").get() },
      { n: 3 },
    );
  });

  test("no good backup, no deploy: a damaged or missing database stops it before the container changes", () => {
    const damaged = (file: string) => {
      const db = new DatabaseSync(file);
      db.exec("create table t (x); create index i on t (x)");
      const add = db.prepare("insert into t values (?)");
      for (let i = 0; i < 3000; i++) add.run(`row ${i}`);
      db.close();
      fs.truncateSync(file, fs.statSync(file).size - 4096 * 3);
    };
    for (const db of [damaged, () => {}]) {
      const r = deploy("7.1.0", { running: "7.0.1", db });
      assert.equal(r.status, 1);
      assert.match(r.out, /backup failed.*was not changed/i);
      assert.equal(r.started, false);
      assert.deepEqual(r.backups, [], "no unusable file is left behind");
    }
  });

  test("a rollback to an older minor line needs CY_SKIP_DB_PUSH=1 in the env file", () => {
    const refused = deploy("6.2.5", { running: "7.0.0" });
    assert.equal(refused.status, 1);
    assert.match(refused.out, /set CY_SKIP_DB_PUSH=1/);
    assert.deepEqual([refused.pulled, refused.started], [false, false]);
    const allowed = deploy("6.2.5", { running: "7.0.0", env: 'CY_SKIP_DB_PUSH="1"\n' });
    assert.equal(allowed.status, 0, allowed.out);
    assert.equal(allowed.started, true);
  });

  test("an upgrade with the flag still set is refused; patch releases and upgrades go through", () => {
    const refused = deploy("7.0.0", { running: "6.2.5", env: "CY_SKIP_DB_PUSH=1\n" });
    assert.equal(refused.status, 1);
    assert.equal(refused.started, false);
    for (const [from, to] of [
      ["6.2.5", "7.0.0"],
      ["7.0.1", "7.0.0"],
      ["6.9.0", "6.10.0"],
      ["", "7.0.0"],
    ]) {
      const r = deploy(to, { running: from });
      assert.equal(r.status, 0, `${from} -> ${to}: ${r.out}`);
      assert.equal(r.started, true);
    }
  });

  test("an image that says it is another version is refused", () => {
    const r = deploy("7.0.0", { running: "6.2.5", image: "6.2.5" });
    assert.equal(r.status, 1);
    assert.match(r.out, /says it is version '6\.2\.5'/);
    assert.equal(r.started, false);
  });
});
