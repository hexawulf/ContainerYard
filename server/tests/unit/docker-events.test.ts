import "./_testEnv";
import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import {
  DockerEventsHub,
  parseEventLine,
  eventContainerId,
  isTrackedAction,
  type ContainerEventRow,
  type DockerEventsHubDeps,
  type EventStreamLike,
  type HubNotice,
} from "../../src/services/dockerEvents";
import type { HostConfig } from "../../src/config/hosts";

/**
 * B4/F2: the shared per-host Docker events hub. All Docker access goes through
 * injected fakes: a fake event stream (EventEmitter), a fake save, and
 * captured timers, so the reconnect backoff is proven to take effect rather
 * than assumed.
 */

const host: HostConfig = {
  id: "local",
  name: "Local",
  provider: "DOCKER",
  nodeLabel: "local",
  docker: { socketPath: "/var/run/docker.sock" },
};

const cadvisorOnlyHost: HostConfig = {
  id: "remote",
  name: "Remote",
  provider: "CADVISOR_ONLY",
  nodeLabel: "remote",
  cadvisor: { baseUrl: "http://127.0.0.1:8080" },
} as HostConfig;

class FakeStream extends EventEmitter implements EventStreamLike {
  destroyed = false;
  destroy() {
    this.destroyed = true;
  }
  emitLine(obj: unknown) {
    this.emit("data", Buffer.from(`${JSON.stringify(obj)}\n`));
  }
}

interface FakeDeps {
  deps: DockerEventsHubDeps;
  streams: FakeStream[];
  openCalls: number;
  saved: ContainerEventRow[];
  restarts: Array<{ hostId: string; containerId: string; containerName: string }>;
  scheduled: Array<{ fn: () => void; ms: number }>;
  failNextOpen: boolean;
}

function makeDeps(): FakeDeps {
  const fake: FakeDeps = {
    streams: [],
    openCalls: 0,
    saved: [],
    restarts: [],
    scheduled: [],
    failNextOpen: false,
    deps: undefined as unknown as DockerEventsHubDeps,
  };
  fake.deps = {
    getHost: (id) => (id === "local" ? host : id === "remote" ? cadvisorOnlyHost : undefined),
    openStream: async () => {
      fake.openCalls += 1;
      if (fake.failNextOpen) {
        fake.failNextOpen = false;
        throw new Error("docker daemon unavailable");
      }
      const stream = new FakeStream();
      fake.streams.push(stream);
      return stream;
    },
    saveEvent: async (row) => {
      return fake.saved.push(row);
    },
    recordRestart: async (row) => {
      fake.restarts.push(row);
    },
    now: () => new Date("2026-12-18T12:00:00.000Z"),
    schedule: (fn, ms) => {
      fake.scheduled.push({ fn, ms });
      return fake.scheduled.length;
    },
    cancelSchedule: () => {},
  };
  return fake;
}

/** Let the hub's async open/save/broadcast chain settle. */
async function settle(times = 5): Promise<void> {
  for (let i = 0; i < times; i++) {
    await new Promise((resolve) => setImmediate(resolve));
  }
}

function startEvent(id: string, name: string) {
  return {
    Type: "container",
    Action: "start",
    Actor: { ID: id, Attributes: { name, image: "busybox:1.37" } },
    time: 1766059200,
  };
}

test("parseEventLine parses NDJSON lines and rejects garbage", () => {
  assert.deepEqual(parseEventLine('{"Action":"start"}'), { Action: "start" });
  assert.equal(parseEventLine(""), null);
  assert.equal(parseEventLine("   "), null);
  assert.equal(parseEventLine("not json"), null);
  assert.equal(parseEventLine('"just a string"'), null);
});

test("eventContainerId prefers Actor.ID and falls back to the legacy id", () => {
  assert.equal(eventContainerId({ Actor: { ID: "abc" } }), "abc");
  assert.equal(eventContainerId({ id: "legacy" }), "legacy");
  assert.equal(eventContainerId({}), null);
});

test("one Docker events connection per host is shared by all subscribers", async () => {
  const fake = makeDeps();
  const hub = new DockerEventsHub(fake.deps);
  const receivedA: HubNotice[] = [];
  const receivedB: HubNotice[] = [];
  const unsubA = hub.subscribe("local", (n) => receivedA.push(n));
  const unsubB = hub.subscribe("local", (n) => receivedB.push(n));
  assert.ok(unsubA && unsubB);
  await settle();
  assert.equal(fake.openCalls, 1, "two subscribers must share one connection");

  fake.streams[0].emitLine(startEvent("ctr-1", "web"));
  await settle();
  assert.equal(fake.saved.length, 1);
  assert.equal(fake.saved[0].action, "start");
  assert.equal(fake.saved[0].containerName, "web");
  assert.equal(fake.saved[0].hostId, "local");
  const eventsA = receivedA.filter((n) => n.type === "event");
  const eventsB = receivedB.filter((n) => n.type === "event");
  assert.equal(eventsA.length, 1);
  assert.equal(eventsB.length, 1, "both subscribers receive the same event");

  unsubA!();
  fake.streams[0].emitLine(startEvent("ctr-2", "api"));
  await settle();
  assert.equal(receivedA.filter((n) => n.type === "event").length, 1, "unsubscribed listener stops");
  assert.equal(receivedB.filter((n) => n.type === "event").length, 2);
  assert.equal(fake.openCalls, 1, "still one connection");
});

test("isTrackedAction keeps lifecycle and health actions, drops exec probe noise", () => {
  for (const a of ["create", "start", "stop", "die", "kill", "restart", "pause", "unpause", "oom", "destroy"]) {
    assert.equal(isTrackedAction(a), true, a);
  }
  assert.equal(isTrackedAction("health_status: healthy"), true);
  assert.equal(isTrackedAction("health_status: unhealthy"), true);
  assert.equal(isTrackedAction("exec_create"), false);
  assert.equal(isTrackedAction("exec_start"), false);
  assert.equal(isTrackedAction("exec_die"), false);
  assert.equal(isTrackedAction("connect"), false);
  assert.equal(isTrackedAction("disconnect"), false);
});

test("non-container events and exec probe noise are ignored, a restart is counted once", async () => {
  const fake = makeDeps();
  const hub = new DockerEventsHub(fake.deps);
  hub.subscribe("local", () => {});
  await settle();

  fake.streams[0].emitLine({ Type: "network", Action: "connect", Actor: { ID: "net-1" } });
  fake.streams[0].emitLine({
    Type: "container",
    Action: "exec_create",
    Actor: { ID: "ctr-1", Attributes: { name: "web" } },
  });
  fake.streams[0].emitLine({
    Type: "container",
    Action: "exec_start",
    Actor: { ID: "ctr-1", Attributes: { name: "web" } },
  });
  fake.streams[0].emitLine({
    Type: "container",
    Action: "exec_die",
    Actor: { ID: "ctr-1", Attributes: { name: "web" } },
  });
  fake.streams[0].emitLine({ Type: "container", Action: "stop", Actor: { ID: "ctr-1", Attributes: { name: "web" } } });
  fake.streams[0].emitLine(startEvent("ctr-1", "web"));
  fake.streams[0].emitLine({
    Type: "container",
    Action: "restart",
    Actor: { ID: "ctr-1", Attributes: { name: "web" } },
  });
  await settle();

  assert.deepEqual(
    fake.saved.map((r) => r.action),
    ["stop", "start", "restart"],
    "network events are dropped, container events kept",
  );
  assert.deepEqual(
    fake.restarts.map((r) => r.containerId),
    ["ctr-1"],
    "docker restart sends start and restart: that is one restart",
  );
  // A new container: its first start is not a restart, the next one is.
  fake.streams[0].emitLine({
    Type: "container",
    Action: "create",
    Actor: { ID: "ctr-2", Attributes: { name: "new" } },
  });
  fake.streams[0].emitLine(startEvent("ctr-2", "new"));
  await settle();
  assert.equal(fake.restarts.length, 1);
  fake.streams[0].emitLine(startEvent("ctr-2", "new"));
  await settle();
  assert.equal(fake.restarts.length, 2);
});

test("a started host records events without any subscriber, and stop() ends it", async () => {
  const fake = makeDeps();
  const hub = new DockerEventsHub(fake.deps);
  assert.equal(hub.isConnected("local"), false);
  hub.start("local");
  hub.start("remote");
  await settle();
  assert.equal(fake.openCalls, 1);
  fake.streams[0].emitLine(startEvent("ctr-1", "web"));
  await settle();
  assert.equal(fake.saved.length, 1);
  assert.equal(fake.restarts.length, 1);
  hub.stop();
  assert.equal(fake.streams[0].destroyed, true);
  fake.streams[0].emit("close");
  await settle();
  assert.equal(fake.scheduled.length, 0, "no reconnect after stop");
});

test("a host with neither a Docker socket nor a cAdvisor address cannot subscribe", () => {
  const fake = makeDeps();
  const hub = new DockerEventsHub(fake.deps);
  assert.equal(
    hub.subscribe("remote", () => {}),
    null,
  );
  assert.equal(
    hub.subscribe("unknown-host", () => {}),
    null,
  );
  assert.deepEqual(
    ["remote", "unknown-host", "local"].map((id) => hub.canReport(id)),
    [false, false, true],
  );
  assert.equal(fake.openCalls, 0);
});

test("subscribers hear that the stream is lost and that it is back; the backoff resets", async () => {
  const fake = makeDeps();
  const hub = new DockerEventsHub(fake.deps);
  const notices: HubNotice[] = [];
  hub.subscribe("local", (n) => notices.push(n));
  await settle();
  assert.equal(fake.openCalls, 1);

  // The Docker stream ends (daemon restart): subscribers must poll and the
  // hub must schedule a reconnect. The captured schedule proves the backoff
  // took effect instead of being assumed.
  fake.streams[0].emit("end");
  await settle();
  const connection = () => notices.filter((n) => n.type === "connection").map((n) => n.connected);
  assert.deepEqual(connection(), [true, false]);
  assert.equal(fake.scheduled.length, 1);
  assert.equal(fake.scheduled[0].ms, 1000, "first reconnect after 1s");

  // Fire the scheduled reconnect: a new connection opens.
  fake.scheduled.shift()!.fn();
  await settle();
  assert.equal(fake.openCalls, 2);
  assert.equal(hub.isConnected("local"), true);
  assert.deepEqual(connection(), [true, false, true], "back: time to refetch");

  // Events flow again on the new connection.
  fake.streams[1].emitLine(startEvent("ctr-9", "web"));
  await settle();
  assert.equal(fake.saved.at(-1)?.containerId, "ctr-9");

  // A successful reconnect resets the backoff (same rule as the log stream):
  // the next end waits 1s again, not the doubled value.
  fake.streams[1].emit("end");
  await settle();
  assert.equal(fake.scheduled.length, 1);
  assert.equal(fake.scheduled[0].ms, 1000, "backoff resets after a successful reconnect");
});

test("the stream reconnects when Docker comes back after being down", async () => {
  const fake = makeDeps();
  const hub = new DockerEventsHub(fake.deps);
  hub.subscribe("local", () => {});
  await settle();
  assert.equal(fake.openCalls, 1);

  // Docker goes away: the open fails, a reconnect is scheduled.
  fake.streams[0].emit("error", new Error("daemon gone"));
  await settle();
  fake.failNextOpen = true;
  fake.scheduled.shift()!.fn();
  await settle();
  assert.equal(hub.isConnected("local"), false);
  assert.equal(fake.scheduled.length, 1, "failed open schedules another attempt");

  // Docker comes back: the next attempt succeeds and events flow again.
  fake.scheduled.shift()!.fn();
  await settle();
  assert.equal(hub.isConnected("local"), true);
  fake.streams.at(-1)!.emitLine(startEvent("ctr-7", "api"));
  await settle();
  assert.equal(fake.saved.at(-1)?.containerId, "ctr-7");
});

test("backoff doubles over consecutive failures and is capped at 30s", async () => {
  const fake = makeDeps();
  const hub = new DockerEventsHub(fake.deps);
  hub.subscribe("local", () => {});
  await settle();
  // Consecutive OPEN failures (Docker stays down): no successful open resets
  // the backoff, so the delays must double up to the 30s cap.
  fake.streams[0].emit("end");
  await settle();
  const delays: number[] = [];
  for (let i = 0; i < 8; i++) {
    const next = fake.scheduled.shift();
    assert.ok(next, `reconnect ${i + 1} scheduled`);
    delays.push(next.ms);
    fake.failNextOpen = true;
    next.fn();
    await settle();
  }
  assert.deepEqual(delays, [1000, 2000, 4000, 8000, 16000, 30000, 30000, 30000]);
});

test("events that come together are stored and sent in their order, also when the first one takes longer to store", async () => {
  const fake = makeDeps();
  const save = fake.deps.saveEvent;
  fake.deps.saveEvent = async (row) => {
    if (row.action === "start") await new Promise((r) => setTimeout(r, 20));
    return save(row);
  };
  const hub = new DockerEventsHub(fake.deps);
  const sent: string[] = [];
  hub.subscribe("local", (n) => n.type === "event" && sent.push(n.event.action));
  await settle();
  fake.streams[0].emitLine(startEvent("ctr-1", "job"));
  fake.streams[0].emitLine({ ...startEvent("ctr-1", "job"), Action: "die" });
  await new Promise((r) => setTimeout(r, 60));
  assert.deepEqual(
    fake.saved.map((r) => r.action),
    ["start", "die"],
  );
  assert.deepEqual(sent, ["start", "die"]);
  // One that cannot be handled does not hold up the next.
  fake.streams[0].emitLine({ ...startEvent("ctr-1", "job"), Action: 5 });
  fake.streams[0].emitLine({ ...startEvent("ctr-1", "job"), Action: "destroy" });
  await settle();
  assert.deepEqual(sent, ["start", "die", "destroy"]);
});

test("an event that is never stored does not stop the ones after it", async () => {
  const fake = makeDeps();
  const save = fake.deps.saveEvent;
  fake.deps.saveEvent = (row) => (row.action === "start" ? new Promise<never>(() => {}) : save(row));
  const hub = new DockerEventsHub(fake.deps);
  hub.subscribe("local", () => {});
  await settle();
  fake.streams[0].emitLine(startEvent("ctr-1", "job"));
  fake.streams[0].emitLine({ ...startEvent("ctr-1", "job"), Action: "die" });
  const end = Date.now() + 8000;
  while (fake.saved.length === 0 && Date.now() < end) await new Promise((r) => setTimeout(r, 50));
  assert.deepEqual(
    fake.saved.map((r) => r.action),
    ["die"],
  );
});
