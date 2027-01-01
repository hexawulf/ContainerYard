/** Findings of the audit of 2027-01-01 in the alerts, the audit log and the shutdown. */
import "./_testEnv";
import { after, before, mock, test } from "node:test";
import assert from "node:assert/strict";
import { alertRuleProblem } from "@shared/schema";
import { getHost } from "../../src/config/hosts";
import { prisma } from "../../src/db/client";
import { saveBeforeExit } from "../../src/lib/shutdown";
import { pruneMonitoring } from "../../src/services/retention";
import { container, remoteHost, rule, setup } from "./_alertWorker";
import { startFakeDockerEngine } from "./_fakeDockerEngine";
import { appAs, listen, until, withPatched } from "./_http";

before(() => {
  mock.method(console, "log", () => {});
  mock.method(console, "error", () => {});
});
after(() => mock.restoreAll());

const logRule = (over = {}) =>
  rule({ conditionType: "log_pattern", operator: "contains", threshold: "ERROR", ...over });

test("LOGIC-001: a log alert that could not be stored comes with the next check, once", async () => {
  const { w, check } = setup();
  w.rules = [logRule()];
  w.logs = `${new Date(w.now - 5000).toISOString()} ERROR disk full\n`;
  w.createFails = true;
  await check();
  assert.equal(w.rows.length, 0);
  w.createFails = false;
  await check(3);
  assert.equal(w.rows.length, 1);
  assert.deepEqual(
    w.sent.map((m) => m.split(":")[0]),
    ["Alert", "Resolved"],
  );
});

test("LOGIC-001: of two rules, the one that was stored is not sent again", async () => {
  const { w, check } = setup();
  w.rules = [logRule(), logRule({ id: 2, name: "r2" })];
  w.logs = `${new Date(w.now - 5000).toISOString()} ERROR disk full\n`;
  const rows = w.rows;
  // Only the second write fails.
  const push = rows.push.bind(rows);
  let writes = 0;
  rows.push = (...items) => {
    if (++writes === 2) throw new Error("database is locked");
    return push(...items);
  };
  await check(4);
  assert.deepEqual(rows.map((r) => r.ruleId).sort(), [1, 2]);
  assert.equal(w.sent.filter((m) => m.startsWith("Alert")).length, 2);
});

test("LOGIC-002: invented containers of one host write a limited number of alerts, and others are not affected", async () => {
  const { w, check } = setup({ hosts: [remoteHost, { ...remoteHost, id: "other", name: "Other" }] });
  w.rules = [rule({ operator: "==", threshold: "running" })];
  const crowd = (n: number) =>
    Array.from({ length: 1000 }, (_, i) =>
      container({ id: `${n}-${i}`, name: `x${n}-${i}`, hostId: "edge", provider: "CADVISOR_ONLY" }),
    );
  w.containers.other = [container({ id: "o", hostId: "other", provider: "CADVISOR_ONLY" })];
  for (let n = 0; n < 4; n++) {
    w.containers.edge = crowd(n);
    await check();
  }
  assert.equal(w.rows.filter((r) => r.hostId === "edge").length, 500);
  assert.equal(w.rows.filter((r) => r.hostId === "other").length, 1);
  assert.equal(w.sent.filter((m) => m.includes("more than 500 new alerts")).length, 1);
  // What still holds fires in the next hour.
  w.now += 3_600_000;
  await check();
  assert.equal(w.rows.filter((r) => r.hostId === "edge").length, 1000);
});

test("LOGIC-002: the history keeps a limited number of closed alerts per host", async () => {
  const deleted: unknown[] = [];
  await withPatched(prisma!.containerMetricsHourly, { deleteMany: async () => ({ count: 0 }) }, () =>
    withPatched(
      prisma!.alertHistory,
      {
        groupBy: async () => [{ hostId: "edge" }, { hostId: "small" }],
        findMany: async ({ where, skip }: { where: { hostId: string }; skip: number }) => (
          assert.equal(skip, 50_000),
          where.hostId === "edge" ? [{ id: 77 }] : []
        ),
        deleteMany: async ({ where }: { where: unknown }) => (deleted.push(where), { count: 3 }),
      },
      async () => {
        assert.deepEqual(await pruneMonitoring({}), { metrics: 0, alertHistory: 3 });
      },
    ),
  );
  assert.deepEqual(
    deleted,
    [{ hostId: "edge", OR: [{ resolvedAt: { not: null } }, { hostId: null }], id: { lte: 77 } }],
    "an open alert is never deleted",
  );
});

test(
  "LOGIC-003: waiting alerts go before the metrics, and neither can hold up the end",
  { timeout: 2000 },
  async () => {
    const order: string[] = [];
    const never = new Promise<void>(() => {});
    await saveBeforeExit(
      {
        alerts: async (ms) => void order.push(`alerts ${ms}`),
        metrics: () => (order.push("metrics"), never),
      },
      { alertsMs: 30, metricsMs: 50 },
    );
    await saveBeforeExit({
      alerts: async () => Promise.reject(new Error("x")),
      metrics: async () => void order.push("metrics after an error"),
    });
    assert.deepEqual(order, ["alerts 30", "metrics", "metrics after an error"]);
  },
);

test("LOGIC-004: a rule that can never fire is refused", () => {
  const problem = (conditionType: string, operator: string, threshold: string) =>
    alertRuleProblem({ conditionType, operator, threshold });
  for (const bad of [
    ["cpu_percent", ">", "high"],
    ["cpu_percent", ">", "80%"],
    ["memory_percent", ">", " "],
    ["restart_count", "contains", "3"],
    ["container_status", "==", "stopped"],
    ["unhealthy", "==", "sick"],
    ["container_status", "~", "exited"],
    ["log_pattern", "", "x"],
  ] as [string, string, string][])
    assert.ok(problem(...bad), bad.join(" "));
  for (const good of [
    ["cpu_percent", ">", "80"],
    ["memory_percent", ">=", "90.5"],
    ["restart_count", "==", "0"],
    ["container_status", "==", "exited"],
    ["container_status", "contains", "exit"],
    ["unhealthy", "!=", "healthy"],
    ["log_pattern", "contains", "any text"],
    ["log_pattern", "==", "x"],
  ] as [string, string, string][])
    assert.equal(problem(...good), null, good.join(" "));
});

test("LOGIC-004, LOGGING-003: rule and channel changes are checked as a whole and say what changed", async () => {
  const { alertsRouter } = await import("../../src/routes/alerts");
  const rows: Array<{ action: string; outcome: string; detail: string }> = [];
  const stored = rule({ id: 3, name: 'disk "full"', conditionType: "cpu_percent", operator: ">", threshold: "high" });
  const channel = {
    id: 7,
    name: "phone",
    type: "webhook",
    config: '{"url":"https://hooks.example.com/T0PSECRET"}',
    enabled: "true",
  };
  const app = appAs({ id: "admin", role: "ADMIN" });
  app.use("/", alertsRouter);
  const url = await listen(app);
  const call = async (method: string, path: string, body?: unknown) => {
    const before = rows.length;
    const res = await fetch(url + path, {
      method,
      headers: { "content-type": "application/json" },
      body: body ? JSON.stringify(body) : undefined,
    });
    await res.text();
    await until(() => rows.length > before, "an audit row");
    return [res.status, rows[rows.length - 1].detail];
  };
  const model = (item: object) => ({
    findUnique: async () => item,
    findMany: async () => [],
    create: async () => item,
    update: async () => item,
    deleteMany: async () => ({ count: 1 }),
  });
  await withPatched(prisma!.user, { findUnique: async () => ({ id: "admin", role: "ADMIN", sessionVersion: 0 }) }, () =>
    withPatched(
      prisma!.auditLog,
      { create: async ({ data }: { data: (typeof rows)[0] }) => (rows.push(data), { id: 1 }) },
      () =>
        withPatched(prisma!.alertRule, model(stored), () =>
          withPatched(prisma!.notificationChannel, model(channel), async () => {
            const name = '"disk \\"full\\"" (id 3)';
            assert.deepEqual(await call("PATCH", "/rules/3", { enabled: "false" }), [
              200,
              `status 200; ${name}; changed: enabled=false`,
            ]);
            assert.deepEqual(
              await call("PATCH", "/rules/3", { enabled: "true" }),
              [400, "status 400"],
              "the stored rule is broken",
            );
            assert.deepEqual(await call("PATCH", "/rules/3", { threshold: "80", name: "x" }), [
              200,
              `status 200; ${name}; changed: name, threshold`,
            ]);
            assert.deepEqual(await call("PATCH", "/rules/3", { conditionType: "container_status" }), [
              400,
              "status 400",
            ]);
            assert.deepEqual(await call("DELETE", "/rules/3"), [200, `status 200; ${name}`]);
            const valid = { name: "n", conditionType: "cpu_percent", operator: ">", threshold: "80", channelId: 7 };
            assert.deepEqual(await call("POST", "/rules", { ...valid, threshold: "high" }), [400, "status 400"]);
            assert.deepEqual(await call("POST", "/rules", valid), [201, `status 201; ${name}`]);
            assert.deepEqual(await call("PATCH", "/channels/7", { config: channel.config }), [
              200,
              'status 200; "phone" (id 7); changed: config',
            ]);
            assert.deepEqual(await call("DELETE", "/channels/7"), [200, 'status 200; "phone" (id 7)']);
          }),
        ),
    ),
  );
  assert.doesNotMatch(JSON.stringify(rows), /T0PSECRET/);
});

test("LOGGING-002: each image is on record before it is removed", async (t) => {
  const images = ["a", "b", "c"].map((c) => ({ id: `sha256:${c.repeat(64)}` }));
  const engine = await startFakeDockerEngine([], images);
  t.after(() => engine.close());
  const rows: Array<Record<string, unknown>> = [];
  let isStuck = false;
  const [normal] = engine.server.listeners("request") as Array<(...args: unknown[]) => void>;
  engine.server.removeAllListeners("request");
  engine.server.on("request", (req, res) => {
    // The second removal never ends, as when the app is stopped there.
    if (req.method === "DELETE" && req.url?.includes("bbbb")) isStuck = true;
    else normal(req, res);
  });
  const { diskRouter } = await import("../../src/routes/disk");
  const app = appAs({ id: "admin", role: "ADMIN" });
  app.use("/", diskRouter);
  const url = await listen(app);
  const request = new AbortController();
  await withPatched(getHost("local"), { provider: "DOCKER", docker: { socketPath: engine.socketPath } }, () =>
    withPatched(prisma!.user, { findUnique: async () => ({ id: "admin", role: "ADMIN", sessionVersion: 0 }) }, () =>
      withPatched(
        prisma!.auditLog,
        {
          create: async ({ data }: { data: object }) => (rows.push({ ...data }), { id: rows.length }),
          update: async ({ where, data }: { where: { id: number }; data: object }) =>
            Object.assign(rows[where.id - 1], data),
        },
        async () => {
          void fetch(`${url}/local/images/cleanup`, {
            method: "POST",
            signal: request.signal,
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ ids: images.map((i) => i.id) }),
          }).catch(() => undefined);
          await until(() => isStuck);
          assert.deepEqual(
            rows.map((r) => [r.target, r.outcome]),
            [
              [images[0].id, "success"],
              [images[1].id, "started"],
            ],
          );
        },
      ),
    ),
  );
  request.abort();
});
