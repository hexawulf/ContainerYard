import { test } from "node:test";
import assert from "node:assert/strict";
import { createWorld, DEMO_SEED, DEMO_HOST_LOCAL } from "../../src/demo/fleet";
import { answer } from "../../src/demo/endpoints";
import {
  containerDetail,
  findContainer,
  historyFor,
  listContainers,
  statsFor,
  summaryFor,
} from "../../src/demo/derive";
import { applyContainerAction, applyRuleCreate } from "../../src/demo/actions";
import { openEventStream, openLogStream } from "../../src/demo/streams";
import { json, stubFetch } from "./_fetchStub";

const NOW = Date.parse("2026-12-19T12:00:00.000Z");
const fixedNow = () => NOW;

function world() {
  return createWorld(DEMO_SEED, NOW);
}

test("same seed and time give the same answer (fixed clock)", () => {
  const a = answer(world(), NOW, "GET", "/api/hosts/local/containers");
  const b = answer(world(), NOW, "GET", "/api/hosts/local/containers");
  assert.deepEqual(a, b);
  const s1 = answer(world(), NOW, "GET", "/api/hosts/local/summary");
  const s2 = answer(world(), NOW, "GET", "/api/hosts/local/summary");
  assert.deepEqual(s1, s2);
});

test("an unknown address gives a 404 and a console.error, never a request", async (t) => {
  const calls = stubFetch(t, () => json(200, { real: true }));
  const errors: string[] = [];
  const orig = console.error;
  console.error = (...args: unknown[]) => {
    errors.push(String(args[0]));
  };
  try {
    const r = answer(world(), NOW, "GET", "/api/definitely-not-a-route");
    assert.equal(r.status, 404);
    assert.match((r.json as { error: string }).error, /not found/i);
    assert.equal(errors.length, 1);
    assert.match(errors[0], /demo/);
  } finally {
    console.error = orig;
  }
  assert.deepEqual(calls, [], "no request may be made for an unknown address");
});

test("the fleet of the runbook is there: shop, monitoring, and a cAdvisor-only NAS", () => {
  const w = world();
  const names = listContainers(w, NOW, DEMO_HOST_LOCAL).map((c) => c.name);
  for (const n of [
    "shop-web-1",
    "shop-api-1",
    "shop-worker-1",
    "shop-db-1",
    "shop-cache-1",
    "shop-migrate-1",
    "monitoring-grafana-1",
    "monitoring-prometheus-1",
  ]) {
    assert.ok(names.includes(n), n);
  }
  const hosts = answer(w, NOW, "GET", "/api/hosts").json as Array<{ id: string; provider: string }>;
  assert.deepEqual(
    hosts.map((h) => [h.id, h.provider]),
    [
      ["local", "DOCKER"],
      ["nas", "CADVISOR_ONLY"],
    ],
  );
  const nas = answer(w, NOW, "GET", "/api/hosts/nas/containers").json as Array<{ id: string; name: string }>;
  assert.equal(nas.length, 4);
  // The NAS has what cAdvisor sees, and no actions.
  const eventsOf = (host: string) =>
    answer(w, NOW, "GET", `/api/hosts/${host}/events?limit=50`).json as Array<{
      hostId: string;
      action: string;
      containerId: string;
    }>;
  assert.deepEqual(
    eventsOf("nas").map((e) => [e.hostId, e.action]),
    [
      ["nas", "start"],
      ["nas", "stop"],
    ],
  );
  assert.ok(eventsOf("nas").every((e) => nas.some((c) => c.id === e.containerId)));
  assert.ok(eventsOf("local").length > 0 && eventsOf("local").every((e) => e.hostId === "local"));
  assert.equal(
    answer(w, NOW, "POST", "/api/hosts/nas/containers/" + encodeURIComponent(nas[0].id) + "/actions", {
      action: "stop",
    }).status,
    501,
  );
});

test("numbers agree: the cards are the sum of the rows, the detail equals the row, the chart ends at the current value", () => {
  const w = world();
  const list = listContainers(w, NOW, DEMO_HOST_LOCAL);
  const summary = summaryFor(w, NOW, DEMO_HOST_LOCAL) as ReturnType<typeof summaryFor> & {
    totalCpu: number;
    memUsed: number;
  };
  const running = list.filter((c) => c.state === "running");
  const rows = running.map((c) => statsFor(w, NOW, findContainer(w, DEMO_HOST_LOCAL, c.id)!));
  assert.ok(
    Math.abs(summary.totalCpu - rows.reduce((a, r) => a + r.cpuPct, 0) / rows.length) < 0.05,
    "totalCpu = average of rows",
  );
  assert.equal(
    summary.memUsed,
    rows.reduce((a, r) => a + r.memBytes, 0),
    "memUsed = sum of rows",
  );
  for (const c of running) {
    const s = statsFor(w, NOW, findContainer(w, DEMO_HOST_LOCAL, c.id)!);
    assert.deepEqual(summary.byContainer[c.id], {
      cpuPct: s.cpuPct,
      memPct: s.memPct,
      memBytes: s.memBytes,
      memLimitBytes: s.memLimitBytes ?? 0,
    });
    const detail = containerDetail(w, NOW, DEMO_HOST_LOCAL, c.id)!;
    assert.equal(detail.id, c.id);
    assert.equal(detail.name, c.name);
    assert.equal(detail.state, c.state);
  }
  const apiId = list.find((c) => c.name === "shop-api-1")!.id;
  const hist = historyFor(w, NOW, apiId, 7);
  const live = statsFor(w, NOW, findContainer(w, DEMO_HOST_LOCAL, apiId)!);
  assert.equal(hist[hist.length - 1].avgCpuPercent, live.cpuPct.toFixed(2), "chart ends at the current value");
  assert.equal(hist.length, 7 * 24, "seven days of hourly history");
  assert.equal(historyFor(w, NOW, list[0].id, 90).length, 90 * 24);
});

test("container ids never change, so a copied log link still opens after a reload", () => {
  const a = listContainers(world(), NOW, DEMO_HOST_LOCAL).map((c) => c.id);
  const b = listContainers(createWorld(DEMO_SEED, NOW + 3600000), NOW + 3600000, DEMO_HOST_LOCAL).map((c) => c.id);
  assert.deepEqual(a, b);
});

test("a stop changes state, adds an event and an audit line; a reload brings the container back", () => {
  const w = world();
  const db = findContainer(
    w,
    DEMO_HOST_LOCAL,
    listContainers(w, NOW, DEMO_HOST_LOCAL).find((c) => c.name === "shop-db-1")!.id,
  )!;
  const r = applyContainerAction(w, NOW, DEMO_HOST_LOCAL, db.id, "stop");
  assert.equal(r.status, 200);
  assert.equal((r.json as { state: string }).state, "exited");
  assert.equal(w.events[0].action, "die");
  assert.equal(w.events[0].containerName, "shop-db-1");
  assert.ok(w.audit[0].action === "container.stop");
  const fresh = world();
  assert.equal(findContainer(fresh, DEMO_HOST_LOCAL, db.id)!.state, "running", "reload resets everything");
});

test("restart raises the restart count and the restart-loop rule sees it, with the worker's texts", () => {
  const w = world();
  const worker = findContainer(
    w,
    DEMO_HOST_LOCAL,
    listContainers(w, NOW, DEMO_HOST_LOCAL).find((c) => c.name === "shop-worker-1")!.id,
  )!;
  const before = w.alerts.length;
  applyContainerAction(w, NOW, DEMO_HOST_LOCAL, worker.id, "restart");
  assert.equal(findContainer(w, DEMO_HOST_LOCAL, worker.id)!.restartCount, 3);
  const alert = w.alerts[0];
  assert.ok(w.alerts.length > before);
  assert.match(
    alert.message,
    /^Alert: Restart loop - Container shop-worker-1 restart_count is 3 restarts \(threshold: >= 3\)$/,
  );
});

test("a new rule 'CPU over 10% for 0 minutes' on shop-worker-1 really fires, once", () => {
  const w = world();
  const worker = findContainer(
    w,
    DEMO_HOST_LOCAL,
    listContainers(w, NOW, DEMO_HOST_LOCAL).find((c) => c.name === "shop-worker-1")!.id,
  )!;
  const r = applyRuleCreate(w, NOW, {
    name: "Worker CPU over 10",
    conditionType: "cpu_percent",
    operator: ">",
    threshold: "10",
    durationMinutes: 0,
    containerFilter: JSON.stringify({ names: ["shop-worker-1"] }),
    channelId: 1,
  });
  assert.equal(r.status, 201);
  const count = w.alerts.length;
  // Ticking again with the same time must not fire a second alert.
  answer(w, NOW, "GET", "/api/alerts/history");
  answer(w, NOW, "GET", "/api/alerts/history");
  assert.equal(w.alerts.length, count, "fires once");
  const live = statsFor(w, NOW, worker);
  const alert = w.alerts[0];
  assert.match(
    alert.message,
    new RegExp(
      `^Alert: Worker CPU over 10 - Container shop-worker-1 cpu_percent is ${live.cpuPct}% \\(threshold: > 10\\)$`,
    ),
  );
  assert.ok(["info", "warning", "critical"].includes(alert.severity));
});

test("the seeded unhealthy rule fires for monitoring-prometheus-1 with the worker's severity", () => {
  const w = world();
  answer(w, NOW, "GET", "/api/alerts/history");
  const firing = w.alerts.filter((a) => a.ruleId === 1 && !a.resolvedAt);
  assert.equal(firing.length, 1, "fires once, stays open");
  assert.equal(firing[0].severity, "warning", "the worker's determineSeverity returns 'warning' for unhealthy");
  assert.match(
    firing[0].message,
    /^Alert: Prometheus unhealthy - Container monitoring-prometheus-1 unhealthy is unhealthy \(threshold: == unhealthy\)$/,
  );
});

test("log stream: the last 100 lines, then only what was printed since, and close() clears the timers", async () => {
  const w = world();
  let now = NOW;
  const env = { world: w, now: () => now };
  const c = findContainer(
    w,
    DEMO_HOST_LOCAL,
    listContainers(w, NOW, DEMO_HOST_LOCAL).find((x) => x.name === "shop-api-1")!.id,
  )!;
  const es = openLogStream(
    env,
    `/api/hosts/local/containers/${encodeURIComponent(c.id)}/logs/stream?stdout=true&stderr=true`,
  );
  const lines: string[] = [];
  es.addEventListener("line", (e) => lines.push((e as MessageEvent<string>).data));
  await new Promise((r) => setTimeout(r, 1600));
  now = NOW + 60000; // time passes: more lines exist
  await new Promise((r) => setTimeout(r, 1600));
  es.close();
  const atClose = lines.length;
  assert.ok(atClose > 0, "lines arrived");
  // 100 lines of history plus one per 1.3 s of the minute that passed.
  assert.ok(atClose >= 145 && atClose <= 148, `got ${atClose} lines`);
  now = NOW + 600000;
  await new Promise((r) => setTimeout(r, 1600));
  assert.equal(lines.length, atClose, "no lines after close");
});

test("event stream: a container action is delivered as an event frame", async () => {
  const w = world();
  const env = { world: w, now: fixedNow };
  const es = openEventStream(env, "/api/hosts/local/events/stream");
  const events: string[] = [];
  let connected: boolean | null = null;
  es.addEventListener("connection", (e) => {
    connected = (JSON.parse((e as MessageEvent<string>).data) as { connected: boolean }).connected;
  });
  es.addEventListener("event", (e) => events.push((e as MessageEvent<string>).data));
  await new Promise((r) => setTimeout(r, 100));
  assert.equal(connected, true);
  const db = findContainer(
    w,
    DEMO_HOST_LOCAL,
    listContainers(w, NOW, DEMO_HOST_LOCAL).find((c) => c.name === "shop-db-1")!.id,
  )!;
  applyContainerAction(w, NOW, DEMO_HOST_LOCAL, db.id, "stop");
  await new Promise((r) => setTimeout(r, 900));
  es.close();
  const parsed = events.map((d) => JSON.parse(d) as { action: string; containerName: string });
  assert.ok(parsed.some((e) => e.action === "die" && e.containerName === "shop-db-1"));
});

test("logs contain ANSI colours, JSON lines, warnings and errors", () => {
  const w = world();
  const api = findContainer(
    w,
    DEMO_HOST_LOCAL,
    listContainers(w, NOW, DEMO_HOST_LOCAL).find((c) => c.name === "shop-api-1")!.id,
  )!;
  const r = answer(w, NOW, "GET", `/api/hosts/local/containers/${encodeURIComponent(api.id)}/logs?tail=400`);
  const content = (r.json as { content: string }).content;
  assert.ok(content.includes("\u001b[31m"), "ANSI red (error) present");
  assert.ok(content.includes("\u001b[33m"), "ANSI yellow (warning) present");
  assert.match(content, /\{"level":"info"/);
});

test("the demo transport plug: fetch answers from the world and never calls the network", async (t) => {
  const { createDemoTransport } = await import("../../src/demo/transport");
  const calls = stubFetch(t, () => json(200, { real: true }));
  const w = world();
  const transport = createDemoTransport({ world: w, now: fixedNow });
  const res = await transport.fetch("/api/hosts", { method: "GET" });
  assert.equal(res.status, 200);
  const hosts = (await res.json()) as Array<{ id: string }>;
  assert.deepEqual(
    hosts.map((h) => h.id),
    ["local", "nas"],
  );
  assert.deepEqual(calls, [], "global fetch must not be called");
  const mut = await transport.fetch(
    "/api/hosts/local/containers/" +
      encodeURIComponent(listContainers(w, NOW, DEMO_HOST_LOCAL).find((c) => c.name === "shop-db-1")!.id) +
      "/actions",
    { method: "POST", body: JSON.stringify({ action: "stop" }) },
  );
  assert.equal(mut.status, 200);
  assert.equal(((await mut.json()) as { state: string }).state, "exited");
  assert.deepEqual(calls, []);
  const stream = transport.openStream("/api/hosts/local/events/stream", { withCredentials: true });
  assert.equal(typeof stream.addEventListener, "function");
  stream.close();
});

test("the demo says which containers are stopped, as the server does", () => {
  const w = world();
  const api = listContainers(w, NOW, DEMO_HOST_LOCAL).find((c) => c.name === "shop-api-1")!;
  applyContainerAction(w, NOW, DEMO_HOST_LOCAL, api.id, "pause");
  assert.equal(findContainer(w, DEMO_HOST_LOCAL, api.id)!.state, "paused");
  for (const c of listContainers(w, NOW, DEMO_HOST_LOCAL)) {
    const s = statsFor(w, NOW, findContainer(w, DEMO_HOST_LOCAL, c.id)!);
    assert.equal(s.stopped, c.state === "exited", c.name);
  }
});
