/** Container events of hosts without a Docker socket: cAdvisor's own event stream, read by the events hub. */
import "./_testEnv";
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { HostConfig } from "../../src/config/hosts";
import { EventsUnsupported, openCadvisorEvents } from "../../src/services/cadvisorEvents";
import { DockerEventsHub, type ContainerEventRow, type HubNotice } from "../../src/services/dockerEvents";
import { appAs, listen, until, withPatched } from "./_http";

const path = (c: string) => `/system.slice/docker-${c.repeat(64)}.scope`;
const nasPath = (c: string) => `/docker/${c.repeat(64)}`;
const WEB = path("a");
const DB = nasPath("b");

/** One event as cAdvisor v0.55 writes it. */
const event = (event_type: string, container_name: string, event_data: unknown = {}) =>
  JSON.stringify({ container_name, timestamp: "2026-12-20T05:25:00.196165476Z", event_type, event_data });
const created = (name: string) => event("containerCreation", name);
const deleted = (name: string) => event("containerDeletion", name, { container_deletion: { exit_code: -1 } });
const spec = (name: string, alias: string) => ({
  name,
  aliases: [alias],
  spec: { image: `example/${alias}:1` },
  stats: [],
});

/** A cAdvisor with containers that a test can change, and an event stream it can write to. */
async function fakeCadvisor(containers: Array<ReturnType<typeof spec>> = []) {
  const fake = {
    containers,
    streams: [] as ServerResponse[],
    asked: [] as string[],
    /** Answers to the list that fail, and how long each one takes. */
    failLists: 0,
    listMs: 0,
    events: (_req: IncomingMessage, res: ServerResponse) => {
      res.writeHead(200);
      res.flushHeaders();
      fake.streams.push(res);
    },
    send: (...lines: string[]) => fake.streams[fake.streams.length - 1].write(lines.map((l) => `${l}\n`).join("")),
    host: undefined as unknown as HostConfig,
  };
  const url = await listen((req, res) => {
    const at = new URL(req.url ?? "", "http://x");
    fake.asked.push(req.url ?? "");
    const json = (body: unknown) => (
      res.writeHead(200, { "content-type": "application/json" }),
      res.end(JSON.stringify(body))
    );
    if (at.pathname === "/api/v1.3/events") {
      if (at.searchParams.get("stream") === "true") return fake.events(req, res);
      return json([]);
    }
    if (at.pathname === "/api/v1.3/subcontainers" && req.method !== "HEAD") {
      if (fake.failLists-- > 0) return void res.writeHead(500).end();
      const known = fake.containers;
      return void setTimeout(() => json(known), fake.listMs);
    }
    if (at.pathname === "/api/v1.3/subcontainers") return json([]);
    if (at.pathname.startsWith("/api/v1.3/containers/")) {
      const found = fake.containers.find((c) => c.name === at.pathname.slice("/api/v1.3/containers".length));
      if (found) return json(found);
    }
    res.writeHead(500).end();
  });
  fake.host = {
    id: `edge-${Math.random()}`,
    name: "Edge",
    provider: "CADVISOR_ONLY",
    nodeLabel: "edge",
    cadvisorUrl: url,
  };
  return fake;
}

type Line = {
  receivedAt: number;
  Type: string;
  Action: string;
  Actor: { ID: string; Attributes: Record<string, string> };
};
async function read(fake: Awaited<ReturnType<typeof fakeCadvisor>>, timing?: Parameters<typeof openCadvisorEvents>[1]) {
  const stream = await openCadvisorEvents(fake.host, timing);
  const got: Line[] = [];
  let closed = false;
  stream.on("data", (chunk) =>
    String(chunk)
      .split("\n")
      .filter(Boolean)
      .forEach((l) => got.push(JSON.parse(l) as Line)),
  );
  stream.on("close", () => (closed = true));
  return { stream, got, isClosed: () => closed, seen: () => got.map((l) => `${l.Action} ${l.Actor.Attributes.name}`) };
}

describe("cAdvisor event stream", () => {
  test("a container that starts and stops, by name, in order", async () => {
    const cad = await fakeCadvisor([spec(DB, "db")]);
    const { got, seen, stream } = await read(cad);
    cad.containers.push(spec(WEB, "web"));
    cad.send(created(WEB), deleted(WEB), deleted(DB));
    await until(() => got.length === 3, "three events");
    assert.deepEqual(seen(), ["start web", "stop web", "stop db"]);
    const { receivedAt, ...first } = got[0];
    assert.ok(Math.abs(Date.now() - receivedAt) < 5000);
    assert.deepEqual(first, {
      Type: "container",
      Action: "start",
      Actor: { ID: WEB, Attributes: { name: "web", image: "example/web:1" } },
    });
    stream.destroy?.();
  });

  test("system services, parts of containers and unreadable lines are no events", async () => {
    const cad = await fakeCadvisor([spec(WEB, "web")]);
    const { got, seen, stream } = await read(cad);
    cad.send(
      created("/system.slice/upnpd.service"),
      deleted("/docker"),
      created(`${WEB}/init.scope`),
      created(`/../x${WEB}`),
      "not json",
      "null",
      "[]",
      '{"event_type":"containerCreation"}',
      '{"container_name":5,"event_type":"containerDeletion"}',
      event("somethingNew", WEB),
    );
    const line = deleted(WEB);
    cad.streams[0].write(line.slice(0, 40));
    await new Promise((r) => setTimeout(r, 20));
    cad.streams[0].write(`${line.slice(40)}\n`);
    await until(() => got.length > 0, "the one real event");
    assert.deepEqual(seen(), ["stop web"]);
    stream.destroy?.();
  });

  test("an out-of-memory kill is one event", async () => {
    const cad = await fakeCadvisor([spec(WEB, "web")]);
    const { got, seen, stream } = await read(cad);
    cad.send(event("oom", WEB), event("oomKill", WEB, { oom: { pid: 7, process_name: "sh" } }), deleted(WEB));
    await until(() => got.length === 2, "two events");
    assert.deepEqual(seen(), ["oom web", "stop web"]);
    stream.destroy?.();
  });

  test("a container that is gone before its name is known has its short id", async () => {
    const cad = await fakeCadvisor();
    const { got, seen, stream } = await read(cad);
    cad.send(created(WEB), deleted(WEB));
    await until(() => got.length === 2, "two events");
    assert.deepEqual(seen(), ["start aaaaaaaaaaaa", "stop aaaaaaaaaaaa"]);
    stream.destroy?.();
  });

  test("a burst of containers that cAdvisor knows only a moment after their events: all names, all in order, no queue", async () => {
    const cad = await fakeCadvisor();
    const { got, seen, stream } = await read(cad);
    const ids = Array.from({ length: 30 }, (_, i) => nasPath("c").slice(0, -2) + i.toString(16).padStart(2, "0"));
    const began = Date.now();
    cad.send(...ids.flatMap((id, i) => (i % 3 === 0 ? [created(id), deleted(id)] : [created(id)])));
    // Every third one is never found, as when it has ended already.
    setTimeout(() => cad.containers.push(...ids.flatMap((id, i) => (i % 3 === 0 ? [] : [spec(id, `n${i}`)]))), 60);
    await until(() => got.length === 40, "all events");
    assert.ok(Date.now() - began < 1500, `took ${Date.now() - began} ms`);
    assert.deepEqual(
      seen(),
      ids.flatMap((_, i) => (i % 3 === 0 ? ["start cccccccccccc", "stop cccccccccccc"] : [`start n${i}`])),
    );
    stream.destroy?.();
  });

  test("a container that runs for long keeps its name, however many short ones come and go", async () => {
    const cad = await fakeCadvisor([spec(DB, "db")]);
    const { got, stream } = await read(cad);
    const ids = Array.from({ length: 2100 }, (_, i) => `/docker/${i.toString(16).padStart(64, "0")}`);
    cad.containers.push(...ids.map((id) => spec(id, "job")));
    cad.send(...ids.flatMap((id) => [created(id), deleted(id)]), deleted(DB));
    await until(() => got.length === 4201, "all events", 20_000);
    assert.equal(got[4200].Actor.Attributes.name, "db");
    stream.destroy?.();
  });

  test("names that are missed once are read later", async () => {
    const cad = await fakeCadvisor([spec(DB, "db")]);
    cad.failLists = 1;
    const { got, seen, stream } = await read(cad, { namesMs: 100 });
    cad.send(created(WEB));
    await until(() => got.length === 1, "the start without a name");
    cad.containers.push(spec(WEB, "web"));
    await until(() => cad.asked.filter((u) => u.endsWith("/subcontainers")).length >= 4, "the list, read again");
    await new Promise((r) => setTimeout(r, 50));
    cad.send(deleted(WEB), deleted(DB));
    await until(() => got.length === 3, "both ends");
    assert.deepEqual(seen(), ["start aaaaaaaaaaaa", "stop web", "stop db"]);
    stream.destroy?.();
  });

  test("a name that is missed while the list is being read again is not forgotten", async () => {
    const cad = await fakeCadvisor([spec(DB, "db")]);
    cad.failLists = 1;
    const lists = () => cad.asked.filter((u) => u.endsWith("/subcontainers")).length;
    const { got, seen, stream } = await read(cad, { namesMs: 100 });
    cad.listMs = 700;
    await until(() => lists() === 3, "the second reading, with an answer from before the start");
    cad.send(created(WEB));
    await until(() => got.length === 1, "the start without a name");
    cad.listMs = 0;
    cad.containers = [spec(DB, "db"), spec(WEB, "web")];
    await until(() => lists() === 4, "the third reading");
    await new Promise((r) => setTimeout(r, 50));
    cad.send(deleted(WEB));
    await until(() => got.length === 2, "the stop");
    assert.deepEqual(seen(), ["start aaaaaaaaaaaa", "stop web"]);
    stream.destroy?.();
  });

  test("events that come while the first list is read have the time they came, and are not lost with the connection", async () => {
    const cad = await fakeCadvisor([spec(DB, "db")]);
    cad.listMs = 300;
    const { got, seen } = await read(cad);
    cad.send(deleted(DB));
    const sent = Date.now();
    setTimeout(() => cad.streams[0].destroy(), 50);
    await until(() => got.length === 1, "the event");
    assert.deepEqual(seen(), ["stop db"]);
    assert.ok(Date.now() - sent >= 250 && got[0].receivedAt - sent < 150, `${got[0].receivedAt - sent} ms`);
  });

  test("a line without an end does not fill the memory", async () => {
    const cad = await fakeCadvisor([spec(WEB, "web")]);
    const { got, seen, stream } = await read(cad);
    cad.streams[0].write("x".repeat(400_000));
    cad.streams[0].write(`${deleted(WEB)}\n`);
    cad.send(deleted(DB));
    await until(() => got.length > 0, "the event after it");
    assert.deepEqual(seen(), ["stop bbbbbbbbbbbb"]);
    stream.destroy?.();
  });

  test("a server that has no events, or sends the request elsewhere, is told apart from one that is down", async () => {
    for (const status of [301, 400, 403, 404, 405, 501]) {
      const cad = await fakeCadvisor();
      cad.events = (_req, res) => void res.writeHead(status, { location: "http://127.0.0.1:1/" }).end();
      await assert.rejects(openCadvisorEvents(cad.host), EventsUnsupported, String(status));
    }
    const cad = await fakeCadvisor();
    cad.events = (_req, res) => void res.writeHead(503).end();
    await assert.rejects(openCadvisorEvents(cad.host), (e) => !(e instanceof EventsUnsupported));
    await assert.rejects(
      openCadvisorEvents({ ...cad.host, cadvisorUrl: "http://127.0.0.1:1" }),
      (e) => !(e instanceof EventsUnsupported),
    );
  });

  test("a server that never answers is given up", async () => {
    const cad = await fakeCadvisor();
    cad.events = () => undefined;
    await assert.rejects(openCadvisorEvents(cad.host, { answerMs: 100 }), /no answer/);
  });

  test("closing it closes the connection to cAdvisor", async () => {
    const cad = await fakeCadvisor();
    const { stream } = await read(cad);
    let gone = false;
    cad.streams[0].on("close", () => (gone = true));
    stream.destroy?.();
    await until(() => gone, "the closed connection");
  });
});

describe("events hub with a cAdvisor host", () => {
  function hubFor(host: HostConfig) {
    const saved: ContainerEventRow[] = [];
    const restarts: unknown[] = [];
    const scheduled: Array<{ fn: () => void; ms: number }> = [];
    const notices: HubNotice[] = [];
    const hub = new DockerEventsHub({
      getHost: () => host,
      openStream: (h) => openCadvisorEvents(h),
      saveEvent: async (row) => saved.push(row),
      recordRestart: async (row) => void restarts.push(row),
      schedule: (fn, ms) => scheduled.push({ fn, ms }),
      cancelSchedule: () => undefined,
    });
    return { hub, saved, restarts, scheduled, notices, listen: () => hub.subscribe(host.id, (n) => notices.push(n)) };
  }

  test("events are stored at the time they come, and a start is no restart", async () => {
    const cad = await fakeCadvisor([spec(WEB, "web")]);
    const h = hubFor(cad.host);
    assert.ok(h.listen());
    await until(() => h.hub.isConnected(cad.host.id), "the connection");
    const before = Date.now();
    // cAdvisor gives a container that starts again the time of its creation, days ago here.
    cad.send(deleted(WEB), created(WEB));
    await until(() => h.saved.length === 2, "two rows");
    assert.deepEqual(
      h.saved.map((r) => [r.action, r.containerId, r.containerName]),
      [
        ["stop", WEB, "web"],
        ["start", WEB, "web"],
      ],
    );
    assert.ok(h.saved.every((r) => r.createdAt.getTime() >= before));
    // Rules about restarts never saw these hosts. That does not change with this.
    assert.deepEqual(h.restarts, []);
    cad.streams[0].destroy();
    await until(() => h.notices.some((n) => n.type === "connection" && !n.connected), "the notice of the loss");
    assert.equal(h.scheduled.length, 1);
    h.hub.stop();
  });

  test("a host that is down is tried again more and more slowly, with one line in the log", async () => {
    const h = hubFor({
      id: "down",
      name: "Down",
      provider: "CADVISOR_ONLY",
      nodeLabel: "down",
      cadvisorUrl: "http://127.0.0.1:1",
    });
    const lines: string[] = [];
    const write = (...a: unknown[]) => lines.push(a.join(" "));
    await withPatched(console, { log: write, warn: write, error: write }, async () => {
      h.listen();
      for (let i = 1; i <= 7; i++) {
        await until(() => h.scheduled.length === i, `try ${i}`);
        h.scheduled[i - 1].fn();
      }
    });
    assert.deepEqual(
      h.scheduled.slice(0, 7).map((s) => s.ms),
      [1000, 2000, 4000, 8000, 16000, 30000, 30000],
    );
    assert.equal(lines.filter((l) => l.includes("down")).length, 1);
    assert.equal(h.hub.canReport("down"), true, "it may come back");
    h.hub.stop();
  });

  test("a server that opens and closes at once is not asked every second", async () => {
    const cad = await fakeCadvisor();
    cad.events = (_req, res) => void res.writeHead(200).end();
    const h = hubFor(cad.host);
    h.listen();
    for (let i = 1; i <= 4; i++) {
      await until(() => h.scheduled.length === i, `try ${i}`);
      h.scheduled[i - 1].fn();
    }
    assert.deepEqual(
      h.scheduled.slice(0, 4).map((s) => s.ms),
      [1000, 2000, 4000, 8000],
    );
    h.hub.stop();
  });

  /** Runs the next tries, one after the other, and gives the pauses before them. */
  async function tries(h: ReturnType<typeof hubFor>, count: number) {
    const from = h.scheduled.length;
    for (let i = from; i < from + count; i++) {
      h.scheduled[i - 1].fn();
      await until(() => h.scheduled.length === i + 1, `try ${i}`);
    }
    return h.scheduled.slice(from).map((s) => s.ms);
  }

  test("a server without events is asked again only now and then, once that is sure", async () => {
    const cad = await fakeCadvisor();
    const { events } = cad;
    cad.events = (_req, res) => void res.writeHead(404).end();
    const h = hubFor(cad.host);
    h.listen();
    await until(() => h.scheduled.length === 1, "the next try");
    assert.equal(h.hub.canReport(cad.host.id), true, "one refusal can be a proxy that is just starting");
    assert.deepEqual(await tries(h, 5), [2000, 4000, 8000, 600_000, 600_000]);
    assert.equal(h.hub.canReport(cad.host.id), false);
    assert.equal(h.notices.filter((n) => n.type === "unsupported").length, 1, "who listens is told, once");
    cad.events = events;
    h.scheduled[5].fn();
    await until(() => h.hub.isConnected(cad.host.id), "the connection after an update");
    assert.equal(h.hub.canReport(cad.host.id), true);
    h.hub.stop();
  });

  test("a server that sent events before is never taken for one without", async () => {
    const cad = await fakeCadvisor();
    const h = hubFor(cad.host);
    h.listen();
    await until(() => h.hub.isConnected(cad.host.id), "the connection");
    cad.events = (_req, res) => void res.writeHead(404).end();
    cad.streams[0].destroy();
    await until(() => h.scheduled.length === 1, "the first try");
    assert.deepEqual(await tries(h, 7), [2000, 4000, 8000, 16000, 30000, 30000, 30000]);
    assert.equal(h.hub.canReport(cad.host.id), true);
    h.hub.stop();
  });
});

test("a live stream ends when the host turns out to have no events, so the browser asks why", async () => {
  const { default: events } = await import("../../src/routes/events");
  const { dockerEventsHub } = await import("../../src/services/dockerEvents");
  const app = appAs({ id: "v", role: "VIEWER" });
  app.use("/api/hosts", events);
  let tell: ((notice: HubNotice) => void) | undefined;
  const subscribe = (_host: string, listener: typeof tell) => ((tell = listener), () => undefined);
  await withPatched(dockerEventsHub, { canReport: () => true, subscribe, isConnected: () => false }, async () => {
    const res = await fetch(`${await listen(app)}/api/hosts/local/events/stream`, {
      signal: AbortSignal.timeout(3000),
    });
    await until(() => tell !== undefined, "the subscription");
    tell?.({ type: "unsupported" });
    assert.match(await res.text(), /"connected":false/);
  });
});

test("the routes answer 400 for a host that refuses to send events", async () => {
  const { default: events } = await import("../../src/routes/events");
  const { dockerEventsHub } = await import("../../src/services/dockerEvents");
  const app = appAs({ id: "u", role: "VIEWER" });
  app.use("/api/hosts", events);
  const url = `${await listen(app)}/api/hosts/local/events`;
  await withPatched(dockerEventsHub, { canReport: () => false }, async () => {
    for (const at of [url, `${url}/stream`]) {
      const res = await fetch(at);
      assert.deepEqual(
        [res.status, await res.json()],
        [400, { error: 'Host "local" does not report container events' }],
      );
    }
  });
});
