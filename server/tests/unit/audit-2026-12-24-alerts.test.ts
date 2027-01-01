/** Findings of the audit of 2026-12-24 in the alert worker and in webhooks. */
import "./_testEnv";
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import net, { type AddressInfo } from "node:net";
import type { ContainerStats } from "../../src/models/containers";
import { container, dockerHost, remoteHost, rule, setup } from "./_alertWorker";
import { appAs, listen, until, withPatched } from "./_http";

const busy = { cpuPercent: 99, memoryPercent: 0 } as ContainerStats;
const cpuRule = (over = {}) => rule({ conditionType: "cpu_percent", operator: ">", threshold: "80", ...over });
const hosts = [dockerHost, remoteHost];

/** The lines written to the console while `fn` runs. */
async function consoleText(fn: () => Promise<unknown>): Promise<string> {
  const lines: string[] = [];
  const write = (...args: unknown[]) => lines.push(args.map(String).join(" "));
  await withPatched(console, { log: write, warn: write, error: write }, async () => void (await fn()));
  return lines.join("\n");
}

describe("webhooks", () => {
  test("WEB-001: a receiver that answers 101 ends the delivery", async () => {
    const { postWebhook } = await import("../../src/lib/safeWebhook");
    const server = net.createServer((socket) => {
      socket.on("error", () => undefined);
      socket.once("data", () =>
        socket.write("HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n"),
      );
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
    let result = "nothing";
    postWebhook(url, {}, {}, { timeoutMs: 1000, policy: { allowPrivate: true, allowedHosts: new Set() } }).then(
      () => (result = "delivered"),
      () => (result = "failed"),
    );
    await until(() => result !== "nothing", "an end of the delivery", 3000).finally(() => server.close());
    assert.equal(result, "failed");
  });

  test("WEB-006: the address check covers the remaining ranges", async () => {
    const { blockedReason } = await import("../../src/lib/safeWebhook");
    const policy = { allowPrivate: true, allowedHosts: new Set<string>() };
    for (const ip of [
      "::ffff:0:a9fe:a9fe",
      "2001:0:a9fe:a9fe::",
      "fec0::1",
      "192.0.0.192",
      "100.100.100.200",
      "fd20:ce::254",
    ]) {
      assert.ok(blockedReason(ip, policy), ip);
    }
    for (const ip of ["100.100.100.201", "2001:db8::1", "fd20:ce::253", "10.0.0.1"])
      assert.equal(blockedReason(ip, policy), null, ip);
  });
});

describe("alert checks", () => {
  test("LOGIC-002: a slow host neither delays the others nor keeps a rule for minutes from firing", async () => {
    const { w, worker } = setup();
    w.rules = [cpuRule({ durationMinutes: 5 }), cpuRule({ id: 2, name: "r2", durationMinutes: 5 })];
    w.containers.local = Array.from({ length: 30 }, (_, i) => container({ id: `c${i}`, name: `c${i}` }));
    let reads = 0;
    let running = 0;
    // Each read takes two seconds; the ones that run at the same time share them.
    w.stats = async () => {
      reads++;
      if (++running === 1) w.now += 2000;
      await new Promise((r) => setImmediate(r));
      running--;
      return busy;
    };
    const start = w.now;
    while (w.now - start < 11 * 60_000) {
      const before = w.now;
      await worker.checkAlerts();
      w.now = Math.max(w.now, before + 30_000);
    }
    assert.equal(w.sent.length, 60);
    assert.ok(reads <= 30 * 25, `${reads} reads: one per container and check, not one per rule`);
  });

  test("LOGIC-002: the local host is checked while another one hangs", async () => {
    const { w, worker } = setup({ hosts: [remoteHost, dockerHost] });
    w.rules = [cpuRule()];
    w.containers.edge = Array.from({ length: 12 }, (_, i) =>
      container({ id: `e${i}`, name: `e${i}`, hostId: "edge", provider: "CADVISOR_ONLY" }),
    );
    const read: string[] = [];
    let release = () => {};
    const gate = new Promise<void>((r) => (release = r));
    w.stats = async (host) => {
      if (host.id === "edge") await gate;
      read.push(host.id);
      return busy;
    };
    const check = worker.checkAlerts();
    await until(() => read.includes("local"), "a read of the local host", 2000).finally(release);
    await check;
  });

  test("LOGIC-003: a filter that cannot be compared does not stop the other rules", async () => {
    const { w, check } = setup();
    w.rules = [
      rule({ id: 1, name: "broken", threshold: "exited", containerFilter: '{"images":["nginx"]}' }),
      rule({ id: 2, name: "good", threshold: "exited" }),
    ];
    w.containers.local = [container({ state: "exited", image: 7 as unknown as string })];
    await check();
    assert.equal(w.sent.length, 1);
    assert.match(w.sent[0], /good/);
  });

  test("VERIFY-001: a log rule sees a line that 300 others follow", async () => {
    const { w, check } = setup();
    w.rules = [rule({ conditionType: "log_pattern", threshold: "PANIC", operator: "contains" })];
    const at = (i: number) => new Date(w.now + i).toISOString();
    w.logs = [`${at(0)} PANIC now`, ...Array.from({ length: 300 }, (_, i) => `${at(i + 1)} request ${i}`)].join("\n");
    await check();
    assert.equal(w.sent.length, 1);
  });
});

describe("alert delivery", () => {
  test("LOGIC-004: a noisy host does not push out the alert of another one", async () => {
    const { w, check } = setup({ hosts });
    w.rules = [cpuRule()];
    w.containers.edge = Array.from({ length: 300 }, (_, i) =>
      container({ id: `e${i}`, name: `e${i}`, hostId: "edge", provider: "CADVISOR_ONLY" }),
    );
    w.containers.local = [container({ name: "db" })];
    w.stats = async () => busy;
    const text = await consoleText(() => check());
    assert.ok(
      w.sent.some((m) => m.includes("Container db")),
      "the alert of the local host",
    );
    assert.match(w.sent.at(-1) ?? "", /^101 more alert messages were left out/);
    assert.equal(w.sent.length, 201);
    assert.match(text, /messages of host edge are left out/);
  });

  test("LOGIC-005: a slow receiver does not hold up a later alert of another channel", async () => {
    const { w, check } = setup();
    w.rules = [rule({ id: 1, channelId: 1 }), rule({ id: 2, name: "fast", channelId: 2, threshold: "paused" })];
    let release = () => {};
    const gate = new Promise<void>((r) => (release = r));
    const got: number[] = [];
    w.send = async (channel) => {
      if (channel === 1) await gate;
      got.push(channel);
    };
    w.containers.local = [container({ state: "exited" })];
    const first = check();
    await until(() => w.rows.length === 1, "the first alert");
    await new Promise((r) => setTimeout(r, 20));
    w.containers.local = [container({ state: "paused" })];
    const second = check();
    await until(() => got.includes(2), "the alert of the second channel", 2000).finally(release);
    await Promise.all([first, second]);
  });

  test("LOGIC-006: what still waits is sent before the process ends", async () => {
    const { w, check, worker } = setup();
    w.containers.local = [container({ state: "exited" })];
    w.sendFails = true;
    await check();
    w.sendFails = false;
    worker.stop();
    await worker.flush(1000);
    assert.equal(w.sent.length, 1);
  });

  test("LOGIC-006: a receiver that hangs does not hold up the shutdown", async () => {
    const { w, check, worker } = setup();
    w.containers.local = [container({ state: "exited" })];
    w.sendFails = true;
    await check();
    w.send = () => new Promise(() => undefined);
    const started = Date.now();
    await worker.flush(100);
    assert.ok(Date.now() - started < 2000);
  });

  test("LOGIC-007: an alert for a channel that is gone leaves a log line", async () => {
    const { w, check } = setup();
    w.channelExists = false;
    w.containers.local = [container({ state: "exited" })];
    const text = await consoleText(() => check());
    assert.match(text, /channel 7 does not exist; firing notification \(history 1\) is not sent/);
  });

  test("LOGIC-007: a rule needs an existing channel, and a channel in use cannot be deleted", async () => {
    const { prisma } = await import("../../src/db/client");
    assert.ok(prisma);
    const { alertRulesRouter: rules } = await import("../../src/routes/alertRules");
    const { alertChannelsRouter: channels } = await import("../../src/routes/alertChannels");
    const app = appAs({ id: "admin", role: "ADMIN" });
    app.use(rules, channels);
    const url = await listen(app);
    const send = (method: string, path: string, body?: unknown) =>
      fetch(url + path, {
        method,
        body: body === undefined ? undefined : JSON.stringify(body),
        headers: { "content-type": "application/json" },
      });
    let written = 0;
    const write = async () => ({ id: ++written });
    await withPatched(prisma.notificationChannel, { findUnique: async () => null, deleteMany: write }, () =>
      withPatched(
        prisma.alertRule,
        { create: write, update: write, findMany: async () => [{ name: "disk" }] },
        async () => {
          const body = {
            name: "r",
            conditionType: "container_status",
            operator: "==",
            threshold: "exited",
            channelId: 99,
          };
          const created = await send("POST", "/rules", body);
          assert.equal(created.status, 400);
          assert.match(await created.text(), /channel does not exist/);
          assert.equal((await send("PATCH", "/rules/1", { channelId: 99 })).status, 400);
          const deleted = await send("DELETE", "/channels/7");
          assert.equal(deleted.status, 409);
          assert.match(await deleted.text(), /disk/);
          assert.equal(written, 0);
        },
      ),
    );
  });
});

describe("alerts after a restart of the app", () => {
  test("LOGIC-008: a stopped container on a cAdvisor host is still reported as down", async () => {
    const { w, check, newWorker } = setup({ hosts: [remoteHost] });
    w.rules = [rule({ operator: "!=", threshold: "running", containerFilter: '{"names":["web"],"images":["nginx"]}' })];
    const web = container({ hostId: "edge", provider: "CADVISOR_ONLY" });
    w.containers.edge = [web];
    await check();
    w.containers.edge = [];
    await check();
    assert.equal(w.sent.length, 1);
    const worker = newWorker();
    await worker.checkAlerts();
    await worker.checkAlerts();
    assert.equal(w.sent.length, 1, w.sent.join(" | "));
    w.containers.edge = [web];
    await worker.checkAlerts();
    assert.match(w.sent[1], /^Resolved/);
  });

  test("LOGIC-009: a log line that was reported before is not reported again", async () => {
    const { w, check, newWorker } = setup();
    w.rules = [rule({ conditionType: "log_pattern", threshold: "PANIC", operator: "contains" })];
    w.logs = `${new Date(w.now - 5000).toISOString()} PANIC now`;
    await check(2);
    assert.equal(w.sent.length, 2);
    const worker = newWorker();
    await worker.checkAlerts();
    assert.equal(w.sent.length, 2);
    w.logs += `\n${new Date(w.now + 5000).toISOString()} PANIC again`;
    await worker.checkAlerts();
    assert.equal(w.sent.length, 3);
  });

  test("LOGIC-009: nothing is checked until the open alerts are loaded", async () => {
    const { w, check, newWorker } = setup();
    w.containers.local = [container({ state: "exited" })];
    await check();
    w.unresolvedFails = 1;
    const worker = newWorker();
    await worker.checkAlerts();
    await worker.checkAlerts();
    assert.equal(w.sent.length, 1);
    assert.equal(w.rows.length, 1);
  });

  test("LOGIC-010: a failed restart count is an error, not zero", async () => {
    const { prisma } = await import("../../src/db/client");
    assert.ok(prisma);
    const { restartTracker } = await import("../../src/services/restartTracker");
    const count = async () => {
      throw new Error("database is locked");
    };
    await withPatched(prisma.containerRestart, { count }, () =>
      assert.rejects(restartTracker.getRestartCount("local", "c1", 60), /locked/),
    );
  });
});
