import { test } from "node:test";
import assert from "node:assert/strict";
import { createWorld, DEMO_SEED, DEMO_HOST_LOCAL } from "../../src/demo/fleet";
import { answer } from "../../src/demo/endpoints";
import { findContainer, listContainers } from "../../src/demo/derive";
import { applyContainerAction, applyRulePatch } from "../../src/demo/actions";

const NOW = Date.parse("2026-12-19T12:00:00.000Z");
const LATER = NOW + 60_000;
const world = () => createWorld(DEMO_SEED, NOW);
const idOf = (w: ReturnType<typeof world>, name: string) =>
  listContainers(w, NOW, DEMO_HOST_LOCAL).find((c) => c.name === name)!.id;

test("§5.5 stop shop-db-1: cards, stack, event and audit agree; remove while stopped works; a new world brings it back", () => {
  const w = world();
  const id = idOf(w, "shop-db-1");
  const r = applyContainerAction(w, NOW, DEMO_HOST_LOCAL, id, "stop");
  assert.equal((r.json as { state: string }).state, "exited");
  const summary = answer(w, NOW, "GET", "/api/hosts/local/summary").json as {
    containers: number;
    byContainer: Record<string, unknown>;
  };
  assert.equal(summary.containers, 6, "cards count the running rows");
  assert.equal(summary.byContainer[id], undefined, "a stopped container has no live stats");
  const stacks = answer(w, NOW, "GET", "/api/hosts/local/stacks").json as {
    stacks: Array<{ name: string; runningCount: number; stoppedCount: number }>;
  };
  const shop = stacks.stacks.find((s) => s.name === "shop")!;
  assert.equal(shop.stoppedCount, 2, "migrate + db");
  assert.equal(shop.runningCount, 4);
  assert.equal(w.events[0].action, "die");
  assert.equal(w.events[0].containerName, "shop-db-1");
  assert.ok(w.audit.some((a) => a.action === "container.stop" && a.target === "shop-db-1"));
  // remove while stopped: the row disappears, the event and audit agree
  const rm = applyContainerAction(w, LATER, DEMO_HOST_LOCAL, id, "remove");
  assert.equal(rm.status, 200);
  assert.equal(
    answer(w, LATER, "GET", `/api/hosts/local/containers/${encodeURIComponent(id)}`).status,
    404,
    "no blank detail panel: 404",
  );
  assert.equal(w.events[0].action, "destroy");
  assert.ok(!listContainers(w, LATER, DEMO_HOST_LOCAL).some((c) => c.id === id));
  // a reload is a new world: the container is back
  assert.equal(findContainer(world(), DEMO_HOST_LOCAL, idOf(world(), "shop-db-1"))!.state, "running");
});

test("a stopped container keeps its counters (no negative rate in the tiles)", () => {
  const w = world();
  const id = idOf(w, "shop-db-1");
  const statsOf = (t: number) =>
    answer(w, t, "GET", `/api/hosts/local/containers/${encodeURIComponent(id)}/stats`).json as {
      netRx: number;
      netTx: number;
      blkRead: number;
      blkWrite: number;
    };
  const before = statsOf(NOW);
  applyContainerAction(w, NOW, DEMO_HOST_LOCAL, id, "stop");
  const atStop = statsOf(NOW);
  assert.ok(atStop.netRx >= before.netRx && atStop.netTx >= before.netTx, "counters do not drop at stop");
  const later = statsOf(LATER);
  assert.deepEqual(
    { netRx: later.netRx, netTx: later.netTx, blkRead: later.blkRead, blkWrite: later.blkWrite },
    { netRx: atStop.netRx, netTx: atStop.netTx, blkRead: atStop.blkRead, blkWrite: atStop.blkWrite },
    "counters stay frozen while the container is stopped",
  );
});

test("§5.6 restart: Started shows the new time, the restart count goes up, the restart-loop rule sees it", () => {
  const w = world();
  const id = idOf(w, "shop-worker-1");
  const beforeStartedAt = findContainer(w, DEMO_HOST_LOCAL, id)!.startedAt;
  const beforeRestarts = findContainer(w, DEMO_HOST_LOCAL, id)!.restartCount;
  applyContainerAction(w, LATER, DEMO_HOST_LOCAL, id, "restart");
  const after = findContainer(w, DEMO_HOST_LOCAL, id)!;
  assert.ok(Date.parse(after.startedAt!) > Date.parse(beforeStartedAt!), "new start time");
  assert.equal(after.restartCount, beforeRestarts + 1);
  const restartAlerts = w.alerts.filter((a) => a.ruleId === 4 && !a.resolvedAt);
  assert.equal(restartAlerts.length, 1);
  assert.match(restartAlerts[0].message, /restart_count is 3 restarts \(threshold: >= 3\)/);
});

test("§5.7 prometheus fires: acknowledge, rule off and on, stop the container — like the worker", () => {
  const w = world();
  const id = idOf(w, "monitoring-prometheus-1");
  // it fires on read
  answer(w, NOW, "GET", "/api/alerts/history");
  const open = w.alerts.filter((a) => a.ruleId === 1 && !a.resolvedAt);
  assert.equal(open.length, 1);
  // acknowledge
  const ack = answer(w, LATER, "POST", `/api/alerts/history/${open[0].id}/acknowledge`);
  assert.equal(ack.status, 200);
  assert.ok((ack.json as { acknowledgedAt: string }).acknowledgedAt);
  // rule off: the open alert resolves without a new message
  applyRulePatch(w, LATER, 1, { enabled: "false" });
  const afterOff = w.alerts.filter((a) => a.ruleId === 1);
  assert.equal(afterOff.filter((a) => !a.resolvedAt).length, 0, "resolved when the rule is off");
  assert.equal(afterOff.length, 1, "no new alert was written");
  // rule on again: it fires again (one new row)
  applyRulePatch(w, LATER + 1000, 1, { enabled: "true" });
  const afterOn = w.alerts.filter((a) => a.ruleId === 1);
  assert.equal(afterOn.length, 2);
  assert.equal(afterOn.filter((a) => !a.resolvedAt).length, 1);
  // stop the container: health is gone, the new alert resolves
  applyContainerAction(w, LATER + 2000, DEMO_HOST_LOCAL, id, "stop");
  const final = w.alerts.filter((a) => a.ruleId === 1);
  assert.equal(final.filter((a) => !a.resolvedAt).length, 0, "resolved when the container stops");
  assert.equal(final.length, 2, "still no extra rows");
});

test("§5.8 a new rule fires on shop-worker-1, and the channel Test says nothing is sent", () => {
  const w = world();
  const r = answer(w, NOW, "POST", "/api/alerts/rules", {
    name: "Worker CPU over 10",
    conditionType: "cpu_percent",
    operator: ">",
    threshold: "10",
    durationMinutes: 0,
    containerFilter: JSON.stringify({ names: ["shop-worker-1"] }),
    channelId: 1,
  });
  assert.equal(r.status, 201);
  answer(w, NOW, "GET", "/api/alerts/history");
  assert.ok(w.alerts.some((a) => a.ruleId === (r.json as { id: number }).id && !a.resolvedAt));
  const test = answer(w, NOW, "POST", "/api/alerts/channels/1/test");
  assert.equal(test.status, 200);
  const body = test.json as { success: boolean; message: string };
  assert.equal(body.success, false, "no green 'sent' for something that did not happen");
  assert.match(body.message, /no notification was sent/i);
});

test("what is not available answers with an error text, not a success", () => {
  const w = world();
  const users = answer(w, NOW, "POST", "/api/users", { email: "x@example.com", role: "VIEWER", password: "secret123" });
  assert.equal(users.status, 403);
  assert.match((users.json as { error: string }).error, /not available in the demo/i);
  const pw = answer(w, NOW, "POST", "/auth/change-password", { currentPassword: "a", newPassword: "b" });
  assert.equal(pw.status, 403);
  assert.match((pw.json as { message: string }).message, /no accounts/i);
  // the user list itself is readable, with made-up users
  const list = answer(w, NOW, "GET", "/api/users").json as Array<{ email: string }>;
  assert.ok(list.length >= 2);
  assert.ok(list.every((u) => u.email.endsWith("example.com")));
});

test("bookmarks and saved searches work in the tab and reset on reload", () => {
  const w = world();
  const id = idOf(w, "shop-api-1");
  const bm = answer(w, NOW, "POST", "/api/bookmarks", {
    containerId: id,
    timestamp: new Date(NOW).toISOString(),
    note: "x",
  });
  assert.equal(bm.status, 201);
  assert.equal((answer(w, NOW, "GET", "/api/bookmarks").json as unknown[]).length, 2);
  const del = answer(w, NOW, "DELETE", `/api/bookmarks/${(bm.json as { id: number }).id}`);
  assert.equal((del.json as { success: boolean }).success, true);
  const ss = answer(w, NOW, "POST", "/api/saved-searches", { name: "Errors", query: "ERROR" });
  assert.equal(ss.status, 201);
  answer(w, NOW, "DELETE", `/api/saved-searches/${(ss.json as { id: number }).id}`);
  assert.equal((answer(w, NOW, "GET", "/api/saved-searches").json as unknown[]).length, 1, "back to the seeded one");
});

test("dangling image removal removes them from the list", () => {
  const w = world();
  const before = answer(w, NOW, "GET", "/api/hosts/local/images/dangling").json as {
    total: number;
    images: Array<{ id: string }>;
  };
  assert.ok(before.total > 0);
  // the dialog sends the ids it showed (DiskCard.tsx), and only those go
  const r = answer(w, NOW, "POST", "/api/hosts/local/images/cleanup", { ids: before.images.map((i) => i.id) });
  assert.equal(r.status, 200);
  assert.equal((answer(w, NOW, "GET", "/api/hosts/local/images/dangling").json as { total: number }).total, 0);
  assert.equal(w.audit.filter((a) => a.action === "image.remove").length, before.total);
  assert.equal(answer(w, NOW, "POST", "/api/hosts/local/images/cleanup").status, 400, "no id list, like the server");
});
