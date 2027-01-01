// The demo over time: log timestamps belong to the container's own run, the
// live tail starts at the end of the log, alert rules are sampled like the
// worker does, and the numbers on the system page are counts, not bytes.
import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { createWorld, DEMO_SEED } from "../../src/demo/fleet";
import { answer } from "../../src/demo/endpoints";
import { openLogStream } from "../../src/demo/streams";

// January: a hard-coded month in the access log would show.
const NOW = Date.parse("2027-01-05T12:00:00.000Z");
const world = () => createWorld(DEMO_SEED, NOW);
type World = ReturnType<typeof world>;

const container = (w: World, name: string) => w.containers.find((c) => c.name === name)!;
const act = (w: World, now: number, name: string, action: string) =>
  answer(w, now, "POST", `/api/hosts/local/containers/${container(w, name).id}/actions`, { action });
function logs(w: World, now: number, name: string, query = "tail=10000"): string[] {
  const r = answer(w, now, "GET", `/api/hosts/local/containers/${container(w, name).id}/logs?${query}`);
  return (r.json as { content: string }).content.split("\n").filter(Boolean);
}
const at = (line: string) => Date.parse(line.slice(0, 23) + "Z");

/** Lines a stream sends while the mocked clock runs for `ms`. */
function follow(t: TestContext, w: World, path: string) {
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval", "Date"], now: NOW });
  const es = openLogStream({ world: w, now: () => Date.now() }, path);
  t.after(() => es.close());
  const lines: string[] = [];
  const errors: string[] = [];
  es.addEventListener("line", (e) => lines.push((e as MessageEvent<string>).data));
  es.addEventListener("error", (e) => errors.push(String((e as MessageEvent<string>).data)));
  const run = (ms: number) => {
    for (let i = 0; i < ms; i += 100) t.mock.timers.tick(100);
  };
  return { es, lines, errors, run };
}
const streamPath = (w: World, name: string, query = "stdout=true&stderr=true") =>
  `/api/hosts/local/containers/${container(w, name).id}/logs/stream?${query}`;

test("no log line comes from the future, in any container", () => {
  const w = world();
  for (const c of w.containers) {
    if (c.kind === "web") continue; // nginx format, checked below
    const last = logs(w, NOW, c.name).at(-1)!;
    assert.ok(at(last) <= NOW, `${c.name}: last line ${last.slice(0, 27)}`);
  }
  const migrate = logs(w, NOW, "shop-migrate-1");
  assert.equal(migrate.length, 42);
  assert.ok(
    at(migrate.at(-1)!) <= Date.parse(container(w, "shop-migrate-1").exitedAt!),
    "a finished job logged nothing after its end",
  );
});

test("a stop ends the log where it was; a start begins a new one", () => {
  const w = world();
  const before = logs(w, NOW, "shop-api-1", "tail=5");
  act(w, NOW + 100, "shop-api-1", "stop");
  assert.deepEqual(logs(w, NOW + 60_000, "shop-api-1", "tail=5"), before, "the last lines stay the last lines");
  act(w, NOW + 60_000, "shop-api-1", "start");
  const fresh = logs(w, NOW + 70_000, "shop-api-1");
  assert.ok(fresh.length > 0 && fresh.length < 60, `a new run starts with a short log (${fresh.length} lines)`);
  assert.ok(at(fresh[0]) >= NOW + 60_000);
});

test("a paused container is silent and its counters stand still; unpause goes on", () => {
  const w = world();
  act(w, NOW, "shop-db-1", "pause");
  const before = logs(w, NOW, "shop-db-1", "tail=5");
  const net = (now: number) =>
    (
      answer(w, now, "GET", `/api/hosts/local/containers/${container(w, "shop-db-1").id}/stats`).json as {
        netRx: number;
      }
    ).netRx;
  const rx = net(NOW);
  assert.deepEqual(logs(w, NOW + 300_000, "shop-db-1", "tail=5"), before);
  assert.equal(net(NOW + 300_000), rx);
  act(w, NOW + 300_000, "shop-db-1", "unpause");
  const after = logs(w, NOW + 310_000, "shop-db-1", "tail=3");
  assert.ok(at(after.at(-1)!) > NOW + 300_000, "new lines after the pause");
  assert.ok(net(NOW + 310_000) > rx);
});

test("'since' is read like the server reads it (docker.ts parseSince)", () => {
  const w = world();
  const hour = logs(w, NOW, "shop-api-1", "tail=10000&since=900s");
  assert.ok(hour.length > 600 && hour.length < 720, `15 minutes at 1.3 s per line, got ${hour.length}`);
  assert.ok(at(hour[0]) >= NOW - 900_000);
  assert.equal(logs(w, NOW, "shop-api-1", "tail=10000&since=900").length, hour.length);
  assert.equal(logs(w, NOW, "shop-api-1", "tail=10000&since=15m").length, hour.length);
});

test("the stdout and stderr switches filter", () => {
  const w = world();
  const all = logs(w, NOW, "shop-api-1", "tail=200");
  const out = logs(w, NOW, "shop-api-1", "tail=200&stderr=false");
  const err = logs(w, NOW, "shop-api-1", "tail=200&stdout=false");
  assert.ok(err.length > 0 && err.every((l) => l.includes("ERROR")));
  assert.ok(out.length > 0 && out.every((l) => !l.includes("ERROR")));
  assert.equal(all.length, 200);
  assert.equal(logs(w, NOW, "shop-api-1", "tail=200&stdout=false&stderr=false").length, 0);
});

test("the live tail starts with the last 100 lines and goes on without gaps or doubles", (t) => {
  const w = world();
  const snapshot = logs(w, NOW, "shop-api-1", "tail=100");
  const { lines, run } = follow(t, w, streamPath(w, "shop-api-1"));
  run(1000);
  assert.deepEqual(lines.slice(0, 100), snapshot);
  run(20_000);
  assert.ok(lines.length >= 113 && lines.length <= 118, `natural pace, got ${lines.length - 100} new lines in 21 s`);
  assert.equal(new Set(lines).size, lines.length, "no doubled lines");
  const all = logs(w, Date.now(), "shop-api-1", "tail=200");
  const start = all.indexOf(lines[0]);
  assert.ok(start >= 0);
  assert.deepEqual(lines, all.slice(start, start + lines.length), "the same lines as the snapshot, in order");
});

test("a live tail goes quiet on stop and shows the new run after a start", (t) => {
  const w = world();
  const { lines, run } = follow(t, w, streamPath(w, "shop-api-1"));
  run(2000);
  act(w, Date.now(), "shop-api-1", "stop");
  run(2000);
  const stopped = lines.length;
  run(30_000);
  assert.equal(lines.length, stopped, "no line while stopped");
  act(w, Date.now(), "shop-api-1", "start");
  const startedAt = Date.now();
  run(10_000);
  assert.ok(lines.length > stopped);
  assert.ok(at(lines[stopped]) >= startedAt, "the first new line belongs to the new run");
  assert.equal(new Set(lines).size, lines.length, "no doubled lines");
});

test("a host log can be followed", (t) => {
  const w = world();
  const { lines, errors, run } = follow(t, w, "/api/hosts/local/logs/nginx_access?follow=1&tail=100");
  run(10_000);
  assert.deepEqual(errors, []);
  assert.ok(lines.length >= 103 && lines.length <= 107, `100 old lines and one per 2.1 s, got ${lines.length}`);
  assert.equal(new Set(lines).size, lines.length);
});

test("host logs carry the real month, and the app log survives the removal of its container", () => {
  const w = world();
  const line = answer(w, NOW, "GET", "/api/hosts/local/logs/nginx_access?tail=1").text!;
  assert.match(line, /\[05\/Jan\/2027:12:00:00 \+0000\]/);
  act(w, NOW, "shop-api-1", "remove");
  const r = answer(w, NOW, "GET", "/api/hosts/local/logs/app?tail=5");
  assert.equal((r.json as { reason: string }).reason, "container_missing");
});

test("alert rules are sampled every 30 s like the worker: an hour of polling does not flood the history", () => {
  const w = world();
  const history = (now: number) =>
    answer(w, now, "GET", "/api/alerts/history?limit=500").json as Array<{ ruleId: number; resolvedAt: string | null }>;
  const before = history(NOW).length;
  for (let s = 0; s <= 3600; s += 3) history(NOW + s * 1000);
  const after = history(NOW + 3_600_000);
  assert.ok(after.length - before <= 2, `${after.length - before} new alerts in an hour`);
  assert.equal(
    after.filter((a) => a.ruleId === 2 && a.resolvedAt === null).length,
    1,
    "the errors go on, so the alert stays open",
  );
});

test("a rule that no longer covers a container closes its alert (worker closeUnchecked)", () => {
  const w = world();
  answer(w, NOW, "PATCH", "/api/alerts/rules/1", { containerFilter: JSON.stringify({ names: ["shop-web-1"] }) });
  const open = (
    answer(w, NOW, "GET", "/api/alerts/history").json as Array<{ ruleId: number; resolvedAt: string | null }>
  ).filter((a) => a.ruleId === 1 && a.resolvedAt === null);
  assert.equal(open.length, 0);
});

test("a container without a healthcheck has no health after a restart by hand", () => {
  const w = world();
  act(w, NOW, "shop-worker-1", "stop");
  act(w, NOW, "shop-worker-1", "start");
  assert.equal(container(w, "shop-worker-1").health, null);
  act(w, NOW, "shop-web-1", "stop");
  act(w, NOW, "shop-web-1", "start");
  assert.equal(container(w, "shop-web-1").health, "healthy");
});

test("errors keep their status: unknown stack 404, NAS without Docker 501", () => {
  const w = world();
  assert.equal(answer(w, NOW, "POST", "/api/hosts/local/stacks/nope/action", { action: "stop" }).status, 404);
  assert.equal(answer(w, NOW, "POST", "/api/hosts/nas/images/cleanup", { ids: ["sha256:x"] }).status, 501);
  assert.equal(answer(w, NOW, "GET", "/api/hosts/nas/disk").status, 501);
});

test("disk usage counts things, and a clean-up removes exactly the images it was given", () => {
  const w = world();
  type Entry = { total: number; active: number | null; size: number; reclaimable: number };
  const disk = () =>
    answer(w, NOW, "GET", "/api/hosts/local/disk").json as Record<
      "images" | "containers" | "volumes" | "buildCache",
      Entry
    >;
  const before = disk();
  assert.deepEqual([before.containers.total, before.containers.active], [8, 7]);
  for (const e of Object.values(before)) assert.ok(e.total < 1000, `a count, not bytes: ${e.total}`);
  const dangling = answer(w, NOW, "GET", "/api/hosts/local/images/dangling").json as {
    total: number;
    images: Array<{ id: string; uniqueSize: number }>;
  };
  assert.equal(dangling.images.length, dangling.total);
  const ids = dangling.images.slice(0, 3).map((i) => i.id);
  const r = answer(w, NOW, "POST", "/api/hosts/local/images/cleanup", { ids }).json as {
    results: Array<{ id: string; outcome: string }>;
  };
  assert.deepEqual(
    r.results.map((x) => x.id),
    ids,
  );
  assert.equal(disk().images.total, before.images.total - 3);
  assert.ok(disk().images.size < before.images.size);
  const audit = answer(w, NOW, "GET", "/api/audit?action=image.remove").json as { entries: unknown[] };
  assert.equal(audit.entries.length, 3, "one audit row per image, like routes/disk.ts");
});

test("the seeded bookmark points at the log line its note talks about", () => {
  const w = world();
  const [b] = w.bookmarks;
  const [line] = logs(w, NOW, "shop-api-1", `tail=500&since=${b.timestamp}`);
  assert.match(line, /payment provider timeout/);
});
