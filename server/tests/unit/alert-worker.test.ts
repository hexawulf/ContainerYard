import "./_testEnv";
import test from "node:test";
import assert from "node:assert/strict";
import { AlertWorkerService, type AlertStore, type AlertWorkerDeps } from "../../src/services/alertWorker";
import type { AlertRule } from "@shared/schema";
import type { HostConfig } from "../../src/config/hosts";
import type { ContainerStats, ContainerSummary } from "../../src/models/containers";

/** The alert worker as a whole, against an in-memory store, host and receiver. */

const dockerHost: HostConfig = { id: "local", name: "Local", provider: "DOCKER", nodeLabel: "local", docker: { socketPath: "/x.sock" } };
const remoteHost: HostConfig = { id: "edge", name: "Edge", provider: "CADVISOR_ONLY", nodeLabel: "edge", cadvisorUrl: "http://127.0.0.1:1/" };

function container(over: Partial<ContainerSummary> = {}): ContainerSummary {
  return {
    id: "c1", hostId: "local", provider: "DOCKER", name: "web", image: "nginx:1", state: "running", status: "Up",
    node: "local", createdAt: "2026-12-18T00:00:00.000Z", labels: {}, networks: [], ports: [], ...over,
  };
}

function rule(over: Partial<AlertRule> = {}): AlertRule {
  return {
    id: 1, name: "r1", description: null, conditionType: "container_status", operator: "==", threshold: "exited",
    durationMinutes: 0, containerFilter: null, channelId: 7, enabled: "true", createdAt: new Date(0), updatedAt: new Date(0), ...over,
  };
}

interface Row { id: number; ruleId: number; hostId: string | null; containerId: string; containerName: string; resolved: boolean }

function setup(over: { hosts?: HostConfig[]; rows?: Row[] } = {}) {
  const w = {
    rules: [rule()],
    containers: { local: [container()], edge: [] } as Record<string, ContainerSummary[] | Error>,
    cpu: 0 as number | Error,
    logs: "",
    logReads: 0,
    rows: over.rows ?? [],
    sent: [] as string[],
    sendFails: false,
    createFails: false,
    now: 1_000_000_000,
  };
  const store: AlertStore = {
    enabledRules: async () => w.rules,
    channel: async (id) => ({ id, name: "hook", type: "webhook", config: "{}", enabled: "true" }),
    unresolved: async () => w.rows.filter((r) => !r.resolved).sort((a, b) => b.id - a.id),
    createHistory: async (row) => {
      if (w.createFails) throw new Error("database is locked");
      const id = w.rows.length + 1;
      w.rows.push({ id, resolved: false, ruleId: row.ruleId, hostId: row.hostId, containerId: row.containerId, containerName: row.containerName });
      return id;
    },
    resolveHistory: async (ids) => {
      for (const r of w.rows) if (ids.includes(r.id)) r.resolved = true;
    },
  };
  const deps: AlertWorkerDeps = {
    store,
    hosts: () => over.hosts ?? [dockerHost],
    listContainers: async (h) => {
      const list = w.containers[h.id];
      if (list instanceof Error) throw list;
      return list;
    },
    getStats: async () => {
      if (w.cpu instanceof Error) throw w.cpu;
      return { cpuPercent: w.cpu, memoryPercent: 0 } as ContainerStats;
    },
    getLogs: async () => {
      w.logReads += 1;
      return w.logs;
    },
    getRestartCount: async () => 0,
    trackRestarts: async () => undefined,
    send: async (_channel, message) => {
      if (w.sendFails) throw new Error("receiver is down");
      w.sent.push(message);
    },
    now: () => w.now,
  };
  const worker = new AlertWorkerService(deps);
  /** One check, 30 seconds after the last one. */
  const check = async (times = 1) => {
    for (let i = 0; i < times; i++) {
      await worker.checkAlerts();
      w.now += 30_000;
    }
  };
  return { w, check, worker, newWorker: () => new AlertWorkerService(deps) };
}

test("a rule fires once and resolves once", async () => {
  const { w, check } = setup();
  await check();
  assert.equal(w.sent.length, 0);
  w.containers.local = [container({ state: "exited" })];
  await check(30);
  assert.equal(w.sent.length, 1);
  assert.match(w.sent[0], /^Alert: r1 - Container web/);
  w.containers.local = [container()];
  await check(3);
  assert.deepEqual(w.sent.slice(1), ["Resolved: r1 - Container web is back to normal"]);
  assert.deepEqual(w.rows.map((r) => r.resolved), [true]);
});

for (const minutes of [5, 10, 15, 60]) {
  test(`a CPU rule for ${minutes} minutes fires after ${minutes} minutes, not earlier and not never`, async () => {
    const { w, check } = setup();
    w.rules = [rule({ conditionType: "cpu_percent", operator: ">", threshold: "80", durationMinutes: minutes })];
    w.cpu = 99;
    await check(minutes * 2);
    assert.equal(w.sent.length, 0);
    await check();
    assert.equal(w.sent.length, 1);
  });
}

test("one value below the threshold starts the window again, and so does an edit of the rule", async () => {
  const { w, check } = setup();
  w.rules = [rule({ conditionType: "cpu_percent", operator: ">", threshold: "80", durationMinutes: 5 })];
  w.cpu = 99;
  await check(9);
  w.cpu = 10;
  await check();
  w.cpu = 99;
  await check(9);
  assert.equal(w.sent.length, 0);
  w.rules = [{ ...w.rules[0], updatedAt: new Date(1) }];
  await check(10);
  assert.equal(w.sent.length, 0);
  await check();
  assert.equal(w.sent.length, 1);
});

test("a failed stats read neither resolves an alert nor sends it again", async () => {
  const { w, check } = setup();
  w.rules = [rule({ conditionType: "cpu_percent", operator: ">", threshold: "80" })];
  w.cpu = 99;
  await check();
  w.cpu = new Error("socket hang up");
  await check(2);
  w.cpu = 99;
  await check(2);
  assert.equal(w.sent.length, 1);
  assert.deepEqual(w.rows.map((r) => r.resolved), [false]);
});

test("two log rules on one container both see the same new line, read once", async () => {
  const { w, check } = setup();
  w.rules = [
    rule({ id: 1, name: "errors", conditionType: "log_pattern", operator: "contains", threshold: "ERROR" }),
    rule({ id: 2, name: "timeouts", conditionType: "log_pattern", operator: "==", threshold: "timeout" }),
  ];
  w.logs = "2026-12-18T12:00:00.000Z ERROR timeout one\n2026-12-18T12:00:01.000Z ERROR timeout two\n";
  await check();
  assert.equal(w.logReads, 1);
  assert.deepEqual(w.sent.map((m) => m.split(" - ")[0]), ["Alert: errors", "Alert: timeouts"]);
});

test("a container that is removed while its alert fires is resolved", async () => {
  const { w, check } = setup();
  w.containers.local = [container({ state: "exited" })];
  await check();
  w.containers.local = [];
  await check(2);
  assert.deepEqual(w.sent.slice(1), ["Resolved: r1 - Container web no longer exists"]);
  assert.deepEqual(w.rows.map((r) => r.resolved), [true]);
});

test("a host that does not answer resolves nothing", async () => {
  const { w, check } = setup();
  w.containers.local = [container({ state: "exited" })];
  await check();
  w.containers.local = new Error("connect ENOENT");
  await check(3);
  assert.equal(w.sent.length, 1);
  assert.deepEqual(w.rows.map((r) => r.resolved), [false]);
});

test("a deleted or disabled rule closes its alert without a message, and fires again when it is back", async () => {
  const { w, check } = setup();
  w.containers.local = [container({ state: "exited" })];
  await check();
  const rules = w.rules;
  w.rules = [];
  await check();
  assert.equal(w.sent.length, 1);
  assert.deepEqual(w.rows.map((r) => r.resolved), [true]);
  w.rules = rules;
  await check();
  assert.equal(w.sent.length, 2);
});

test("a delivery that fails is tried again, and the order stays", async () => {
  const { w, check } = setup();
  w.sendFails = true;
  w.containers.local = [container({ state: "exited" })];
  await check();
  w.containers.local = [container()];
  await check();
  assert.equal(w.sent.length, 0);
  w.sendFails = false;
  await check(2);
  assert.deepEqual(w.sent.map((m) => m.split(" ")[0]), ["Alert:", "Resolved:"]);
});

test("a delivery is given up after ten attempts", async () => {
  const { w, check } = setup();
  w.sendFails = true;
  w.containers.local = [container({ state: "exited" })];
  await check(10);
  w.sendFails = false;
  await check(2);
  assert.equal(w.sent.length, 0);
});

test("an alert whose history row could not be written fires in the next check", async () => {
  const { w, check } = setup();
  w.createFails = true;
  w.containers.local = [container({ state: "exited" })];
  await check();
  assert.equal(w.sent.length, 0);
  w.createFails = false;
  await check(2);
  assert.equal(w.sent.length, 1);
});

test("after a restart an active alert is not sent again and can still resolve, however old it is", async () => {
  const { w, check, newWorker } = setup();
  w.containers.local = [container({ state: "exited" })];
  await check();
  w.now += 7 * 24 * 60 * 60 * 1000;
  const next = newWorker();
  await next.loadActiveAlerts();
  await next.checkAlerts();
  assert.equal(w.sent.length, 1);
  w.containers.local = [container()];
  await next.checkAlerts();
  assert.deepEqual(w.sent.slice(1), ["Resolved: r1 - Container web is back to normal"]);
});

test("history rows from 6.2 (no host, no resolved state) are closed without a message", async () => {
  const old = (id: number): Row => ({ id, ruleId: 1, hostId: null, containerId: "c1", containerName: "web", resolved: false });
  const { w, worker, check } = setup({ rows: [old(1), old(2)] });
  await worker.loadActiveAlerts();
  await check();
  assert.deepEqual(w.rows.map((r) => r.resolved), [true, true]);
  assert.equal(w.sent.length, 0);
});

test("on a cAdvisor host a stopped container is 'missing'; a replaced one is forgotten", async () => {
  const { w, check } = setup({ hosts: [remoteHost] });
  const web = container({ id: "old", hostId: "edge", provider: "CADVISOR_ONLY" });
  w.rules = [rule({ operator: "!=", threshold: "running" })];
  w.containers.edge = [web];
  await check();
  w.containers.edge = [];
  await check(2);
  assert.equal(w.sent.length, 1);
  assert.match(w.sent[0], /container_status is missing/);
  w.containers.edge = [{ ...web, id: "new" }];
  await check(2);
  assert.equal(w.sent.length, 2);
  assert.match(w.sent[1], /^Resolved: r1/);
});

test("a slow receiver holds up neither the other channels nor the next check", async () => {
  const { w, worker } = setup();
  const sent: string[] = [];
  let release = () => {};
  const blocked = new Promise<void>((r) => (release = r));
  Object.assign((worker as unknown as { deps: AlertWorkerDeps }).deps, {
    send: async (channel: { id: number }, message: string) => {
      if (channel.id === 1) await blocked;
      sent.push(`${channel.id} ${message.split(" - ")[0]}`);
    },
  });
  const store = (worker as unknown as { deps: AlertWorkerDeps }).deps.store!;
  const channel = store.channel.bind(store);
  store.channel = async (id) => ({ ...(await channel(1))!, id });
  w.rules = [rule({ id: 1, name: "r1", channelId: 1 }), rule({ id: 2, name: "r2", channelId: 2 })];
  w.containers.local = [container({ state: "exited" })];
  const first = worker.checkAlerts();
  for (let i = 0; i < 100 && sent.length === 0; i++) await new Promise((r) => setImmediate(r));
  assert.deepEqual(sent, ["2 Alert: r2"]);
  w.containers.local = [container()];
  await worker.checkAlerts(); // returns although channel 1 still waits
  assert.deepEqual(w.rows.map((r) => r.resolved), [true, true]);
  release();
  await first;
  await worker.checkAlerts();
  assert.deepEqual(sent.slice(1).sort(), ["1 Alert: r1", "1 Resolved: r1", "2 Resolved: r2"]);
  assert.ok(sent.indexOf("1 Alert: r1") < sent.indexOf("1 Resolved: r1"));
});

test("a log line that was counted once is not counted again on a host with more than 500 containers", async () => {
  const { w, check } = setup();
  w.rules = [rule({ conditionType: "log_pattern", operator: "contains", threshold: "HIT" })];
  w.containers.local = Array.from({ length: 520 }, (_, i) => container({ id: `c${i}`, name: `c${i}` }));
  w.logs = "2026-12-19T12:00:01.000000000Z HIT once";
  w.now = Date.parse("2026-12-19T12:00:10Z");
  await check();
  assert.equal(w.rows.length, 520);
  await check(2); // the same line again is not news, so every alert clears
  assert.equal(w.rows.length, 520);
  assert.equal(w.rows.filter((r) => !r.resolved).length, 0);
});
