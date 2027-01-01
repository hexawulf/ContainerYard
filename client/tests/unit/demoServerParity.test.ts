// The demo must answer like the real server: same statuses, messages and
// audit rows for container/stack actions, alert rules and channels. Each test
// names the server code it mirrors.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createWorld, DEMO_SEED, DEMO_HOST_LOCAL } from "../../src/demo/fleet";
import { answer } from "../../src/demo/endpoints";

const NOW = Date.parse("2026-12-19T12:00:00.000Z");
const world = () => createWorld(DEMO_SEED, NOW);
const containers = (w: ReturnType<typeof world>) =>
  answer(w, NOW, "GET", "/api/hosts/local/containers").json as Array<{ id: string; name: string; state: string }>;
const idOf = (w: ReturnType<typeof world>, name: string) => containers(w).find((c) => c.name === name)!.id;
const act = (w: ReturnType<typeof world>, id: string, action: string) =>
  answer(w, NOW, "POST", `/api/hosts/local/containers/${id}/actions`, { action });
const audit = (w: ReturnType<typeof world>) =>
  (answer(w, NOW, "GET", "/api/audit?limit=100").json as { entries: Array<{ action: string; outcome: string }> })
    .entries;
const alerts = (w: ReturnType<typeof world>) =>
  answer(w, NOW, "GET", "/api/alerts/history?limit=100").json as Array<{
    id: number;
    ruleId: number;
    message: string;
    resolvedAt: string | null;
    severity: string;
  }>;

test("stack action route exists and stops every member (server routes/stacks.ts:89-131)", () => {
  const w = world();
  const r = answer(w, NOW, "POST", "/api/hosts/local/stacks/shop/action", { action: "stop" });
  assert.equal(r.status, 200, "the demo must answer the stack action route");
  const body = r.json as { message: string; affectedContainers: number };
  assert.equal(body.message, "Successfully performed stop on 6 containers");
  assert.equal(body.affectedContainers, 6);
  const shop = containers(w).filter((c) => c.name.startsWith("shop-"));
  assert.ok(
    shop.every((c) => c.state === "exited"),
    "every member stopped",
  );
  const rows = audit(w);
  assert.equal(rows.filter((e) => e.action === "stack.stop").length, 1, "one stack.* audit row");
  assert.equal(
    rows.filter((e) => e.action === "container.stop").length,
    0,
    "no per-container audit rows for a stack action",
  );
});

test("stack remove force-removes running members too (docker.ts remove({force:true}))", () => {
  const w = world();
  const r = answer(w, NOW, "POST", "/api/hosts/local/stacks/shop/action", { action: "remove" });
  assert.equal(r.status, 200);
  assert.match((r.json as { message: string }).message, /on 6 containers/);
  assert.equal(containers(w).filter((c) => c.name.startsWith("shop-")).length, 0, "all members gone");
});

test("remove on a running container answers 200 and destroys it (server force-removes)", () => {
  const w = world();
  const id = idOf(w, "monitoring-grafana-1");
  const r = act(w, id, "remove");
  assert.equal(r.status, 200, `server answers 200 (force), demo answered ${r.status}`);
  assert.equal(
    containers(w).some((c) => c.id === id),
    false,
  );
  const ev = (answer(w, NOW, "GET", "/api/hosts/local/events?limit=5").json as Array<{ action: string }>)[0];
  assert.equal(ev.action, "destroy");
});

test("pause on a stopped container and unpause on a running one answer 409 (docker.ts 409 path)", () => {
  const w = world();
  const stopped = idOf(w, "shop-migrate-1");
  const r1 = act(w, stopped, "pause");
  assert.equal(r1.status, 409, `server answers 409 "Cannot pause ...", demo answered ${r1.status}`);
  assert.match((r1.json as { error: string }).error, /Cannot pause shop-migrate-1/);
  const running = idOf(w, "shop-web-1");
  const r2 = act(w, running, "unpause");
  assert.equal(r2.status, 409, `server answers 409 "Cannot unpause ...", demo answered ${r2.status}`);
  assert.match((r2.json as { error: string }).error, /Cannot unpause shop-web-1/);
  // the states did not change
  assert.equal(containers(w).find((c) => c.id === stopped)!.state, "exited");
  assert.equal(containers(w).find((c) => c.id === running)!.state, "running");
});

test("a failed action is audited with outcome failure (server routes/actions.ts catch)", () => {
  const w = world();
  const before = audit(w).length;
  const r = act(w, "0".repeat(64), "stop");
  assert.equal(r.status, 404);
  const rows = audit(w);
  assert.equal(rows.length, before + 1);
  assert.equal(rows[0].action, "container.stop");
  assert.equal(rows[0].outcome, "failure");
});

test("a start of a container that ran before counts as a restart (restartTracker)", () => {
  const w = world();
  const id = idOf(w, "shop-worker-1"); // seeded restart count 2
  act(w, id, "stop");
  act(w, id, "start");
  answer(w, NOW, "GET", "/api/alerts/history?limit=100"); // tick
  const loop = alerts(w).filter((a) => a.ruleId === 4 && !a.resolvedAt);
  assert.equal(
    loop.length,
    1,
    "restart-loop rule (>= 3 in 10 min) fires after stop->start of a twice-restarted container",
  );
  assert.match(loop[0].message, /restart_count is 3 restarts/);
});

test("a second acknowledge answers 409 (server routes/alertHistory.ts:47-49)", () => {
  const w = world();
  answer(w, NOW, "GET", "/api/alerts/history?limit=100");
  const open = alerts(w).find((a) => !a.resolvedAt)!;
  const r1 = answer(w, NOW, "POST", `/api/alerts/history/${open.id}/acknowledge`);
  const r2 = answer(w, NOW, "POST", `/api/alerts/history/${open.id}/acknowledge`);
  assert.equal(r1.status, 200);
  assert.equal(r2.status, 409);
  assert.match((r2.json as { error: string }).error, /already acknowledged/i);
});

test("deleting an unknown rule or channel answers 200 (server deleteMany)", () => {
  const w = world();
  const r = answer(w, NOW, "DELETE", "/api/alerts/rules/9999");
  const c = answer(w, NOW, "DELETE", "/api/alerts/channels/9999");
  assert.equal(r.status, 200);
  assert.deepEqual(r.json, { success: true });
  assert.equal(c.status, 200);
});

test("rule create validates conditionType and name length (insertAlertRuleSchema + alertRules.ts:51)", () => {
  const w = world();
  const bogus = answer(w, NOW, "POST", "/api/alerts/rules", {
    name: "x",
    conditionType: "bogus",
    operator: ">",
    threshold: "1",
    durationMinutes: 0,
    channelId: 1,
  });
  assert.equal(bogus.status, 400);
  assert.match((bogus.json as { error: string }).error, /Unknown condition type: bogus/);
  const long = answer(w, NOW, "POST", "/api/alerts/rules", {
    name: "R".repeat(300),
    conditionType: "cpu_percent",
    operator: ">",
    threshold: "1",
    durationMinutes: 0,
    channelId: 1,
  });
  assert.equal(long.status, 400, "name max 255 on the server");
});

test("channel test: unknown id 404, disabled channel 400 (alertChannels.ts:150-160)", () => {
  const w = world();
  const unknown = answer(w, NOW, "POST", "/api/alerts/channels/9999/test");
  assert.equal(unknown.status, 404);
  assert.match((unknown.json as { error: string }).error, /Channel not found/);
  answer(w, NOW, "PATCH", "/api/alerts/channels/1", { enabled: "false" });
  const disabled = answer(w, NOW, "POST", "/api/alerts/channels/1/test");
  assert.equal(disabled.status, 400);
  assert.match((disabled.json as { error: string }).error, /disabled/i);
});

test("the demo comparison is numeric, like alertCompare.ts: restart_count > 10 at count 2 never fires", () => {
  const w = world();
  const r = answer(w, NOW, "POST", "/api/alerts/rules", {
    name: "restarts over 10",
    conditionType: "restart_count",
    operator: ">",
    threshold: "10",
    durationMinutes: 60,
    containerFilter: JSON.stringify({ names: ["shop-worker-1"] }),
    channelId: 1,
  });
  answer(w, NOW, "GET", "/api/alerts/history?limit=100");
  answer(w, NOW, "GET", "/api/alerts/history?limit=100");
  const fired = alerts(w).filter((a) => a.ruleId === (r.json as { id: number }).id && !a.resolvedAt);
  assert.equal(
    fired.length,
    0,
    `"2 > 10" as text is true; numerically false — the server does not fire (alertCompare.ts)`,
  );
});

test("a new log_pattern rule fires on the first check over recent history (LogReadCursor)", () => {
  const w = world();
  const r = answer(w, NOW, "POST", "/api/alerts/rules", {
    name: "payment errors now",
    conditionType: "log_pattern",
    operator: "contains",
    threshold: "payment provider timeout",
    durationMinutes: 0,
    containerFilter: JSON.stringify({ names: ["shop-api-1"] }),
    channelId: 2,
  });
  answer(w, NOW, "GET", "/api/alerts/history?limit=100"); // a later tick may resolve it again (no new matches)
  const fired = alerts(w).filter((a) => a.ruleId === (r.json as { id: number }).id);
  assert.equal(fired.length, 1, "the worker counts the last 200 lines / 10 min on the first read and fires once");
  assert.match(fired[0].message, /found [1-9]\d* times/, "the recent history really contains the pattern");
});

test("an open alert of a removed container resolves (worker closeUnchecked)", () => {
  const w = world();
  const id = idOf(w, "monitoring-prometheus-1");
  answer(w, NOW, "GET", "/api/alerts/history?limit=100"); // fire rule 1
  assert.equal(alerts(w).filter((a) => a.ruleId === 1 && !a.resolvedAt).length, 1);
  act(w, id, "remove"); // force-remove while the alert is open and the container running
  answer(w, NOW, "GET", "/api/alerts/history?limit=100");
  assert.equal(
    alerts(w).filter((a) => a.ruleId === 1 && !a.resolvedAt).length,
    0,
    "the worker resolves alerts of containers that no longer exist",
  );
});

test("seeded alert severities equal the worker's determineSeverity", () => {
  const w = world();
  const h = alerts(w);
  const unf = h.find((a) => /unhealthy is unhealthy/.test(a.message))!;
  assert.equal(unf.severity, "warning", "alertWorker.determineSeverity returns 'warning' for unhealthy");
  const cpu = h.find((a) => /cpu_percent is 94\.2/.test(a.message))!;
  assert.equal(cpu.severity, "critical", "cpu >= 90 is 'critical' in the worker");
});
