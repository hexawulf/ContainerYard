/** Findings of the audit of 2027-01-01 in what ContainerYard reads from cAdvisor hosts. They are other machines, and one may be hostile. */
import "./_testEnv";
import { after, before, mock, test } from "node:test";
import assert from "node:assert/strict";
import { performance } from "node:perf_hooks";
import { PassThrough } from "node:stream";
import type { ServerResponse } from "node:http";
import type { HostConfig } from "../../src/config/hosts";
import { parseCadvisorContainer } from "../../src/lib/cadvisorData";
import { getCadvisorService } from "../../src/services/cadvisor";
import { openCadvisorEvents } from "../../src/services/cadvisorEvents";
import { DockerEventsHub, type HubNotice } from "../../src/services/dockerEvents";
import { listen, until } from "./_http";

before(() => void mock.method(console, "log", () => {}));
after(() => mock.restoreAll());

const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));
const id = (n: number) => `/docker/${n.toString(16).padStart(64, "0")}`;
const hostAt = (cadvisorUrl: string): HostConfig => ({
  id: `edge-${cadvisorUrl}`,
  name: "Edge",
  provider: "CADVISOR_ONLY",
  nodeLabel: "edge",
  cadvisorUrl,
});
const line = (event_type: string, n: number) => `${JSON.stringify({ container_name: id(n), event_type })}\n`;

/** A cAdvisor that lists no containers. `single` answers the questions about one, `events` the event stream. */
async function fake(answers: {
  single?: (res: ServerResponse) => void;
  events?: (res: ServerResponse) => void;
  list?: string;
}) {
  const open = { single: 0, most: 0, asked: 0, lists: 0, mostLists: 0 };
  const host = hostAt(
    await listen((req, res) => {
      if (req.url?.includes("/events")) return answers.events ? answers.events(res) : void res.writeHead(200).end();
      if (req.url?.includes("/containers/")) {
        open.asked++;
        open.most = Math.max(open.most, ++open.single);
        res.on("close", () => open.single--);
        return answers.single?.(res);
      }
      if (req.url?.includes("subcontainers") && req.method === "POST") {
        open.mostLists = Math.max(open.mostLists, ++open.lists);
        res.on("close", () => open.lists--);
        return void setTimeout(() => res.end(answers.list ?? "[]"), 20);
      }
      res.end("[]");
    }),
  );
  return { host, open };
}

test(
  "INJECTION-001: name questions are few at a time and end when their time is over",
  { timeout: 15_000 },
  async () => {
    const { host, open } = await fake({
      single: (res) => void res.writeHead(200).write("{"), // and nothing more
      events: (res) =>
        void res.writeHead(200).write(Array.from({ length: 60 }, (_, n) => line("containerCreation", n)).join("")),
    });
    const stream = await openCadvisorEvents(host);
    let events = 0;
    stream.on("data", (chunk: Buffer) => (events += chunk.toString().split("\n").length - 1));
    await until(() => open.single >= 5, "questions begin");
    assert.equal(open.single, 5);
    await until(() => events === 60, "every event arrives, without a name", 12_000);
    // The server sees the end of a request a moment later than the client, and much later on a busy machine, so old
    // ones and new ones overlap. Without the queue it would be about 50.
    assert.ok(open.most <= 25, `${open.most} at once`);
    await until(() => open.single === 0, "no question is left open", 10_000);
    stream.destroy();
  },
);

test("INJECTION-001: an answer about one container has a small limit", async () => {
  const { host } = await fake({
    single: (res) => void res.end(JSON.stringify({ name: id(1), x: "y".repeat(5 * 1024 * 1024) })),
  });
  await assert.rejects(getCadvisorService(host)!.getContainer(host, id(1)), /too much data/);
});

test("INJECTION-001: few container lists of one host are read at the same time, and all get an answer", async () => {
  const { host, open } = await fake({});
  const lists = await Promise.all(Array.from({ length: 12 }, () => getCadvisorService(host)!.listContainers(host)));
  assert.equal(lists.length, 12);
  assert.equal(open.mostLists, 2);
});

test("INJECTION-002: a flood of events waits at its source and not in the memory", async () => {
  const source = new PassThrough({ highWaterMark: 1024 });
  let free = () => {};
  let gate: Promise<void> = new Promise((r) => (free = r));
  const saved: string[] = [];
  const hub = new DockerEventsHub({
    getHost: () => hostAt("http://cadvisor.invalid"),
    openStream: async () => source,
    saveEvent: async ({ containerId }) => (await gate, saved.push(containerId)),
    recordRestart: async () => {},
  });
  const seen: HubNotice[] = [];
  hub.subscribe("edge", (notice) => seen.push(notice));
  await until(() => hub.isConnected("edge"));
  const total = 3000;
  let sent = 0;
  const event = (n: number) =>
    `${JSON.stringify({ Type: "container", Action: "stop", Actor: { ID: id(n), Attributes: {} } })}\n`;
  // Events that nobody wants must not count.
  source.write(
    `${JSON.stringify({ Type: "container", Action: "exec_start: x", Actor: { ID: id(0) } })}\n`.repeat(1000),
  );
  const writer = (async () => {
    while (sent < total) {
      const ok = source.write(event(sent++));
      if (!ok) await new Promise((r) => source.once("drain", r));
      else await new Promise((r) => setImmediate(r));
    }
  })();
  await until(() => source.isPaused(), "the source pauses");
  await pause(50);
  const atPause = sent;
  assert.ok(atPause < 700, `${atPause} events were taken while none could be stored`);
  await pause(50);
  assert.equal(sent, atPause, "nothing more is taken");
  gate = Promise.resolve();
  free();
  await writer;
  await until(() => saved.length === total, "all events arrive after the break");
  assert.deepEqual(
    saved,
    Array.from({ length: total }, (_, n) => id(n)),
    "in their order",
  );
  hub.stop();
});

test("INJECTION-002: the cAdvisor stream stops reading when nobody takes the events", async () => {
  let written = 0;
  let stop = false;
  const { host } = await fake({
    events: (res) => {
      res.writeHead(200);
      res.on("close", () => (stop = true));
      const more = () => {
        while (!stop && written < 200_000) {
          written += 500;
          if (!res.write(line("containerDeletion", 1).repeat(500))) return void res.once("drain", more);
        }
      };
      more();
    },
  });
  const stream = await openCadvisorEvents(host);
  await pause(700);
  const before = written;
  assert.ok(before < 200_000, `${before} events were read`);
  await pause(200);
  assert.equal(written, before);
  stream.destroy();
  await until(() => stop, "the connection ends with the stream");
});

test("INJECTION-003: an answer with another protocol is an error, not silence", { timeout: 5000 }, async () => {
  const { host } = await fake({
    events: (res) =>
      void res.socket!.end("HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: x\r\n\r\n"),
  });
  await assert.rejects(openCadvisorEvents(host, { answerMs: 10_000 }), /cAdvisor events: /);
});

test("INJECTION-004: entries that are no containers cost little, and lists inside an entry are cut", async () => {
  const container = JSON.stringify({ name: id(7), aliases: ["web"], stats: [] });
  const { host } = await fake({ list: `[${container},${"{},".repeat(700_000)}${container}]` });
  const before = performance.eventLoopUtilization();
  const list = await getCadvisorService(host)!.listContainers(host);
  const { active } = performance.eventLoopUtilization(before);
  const names = list.map((c) => c.name);
  assert.deepEqual(names, ["web"], "the one beyond the limit is not read");
  // Only against a real freeze; the line above shows that the entries after the limit are not looked at.
  assert.ok(active < 5000, `${Math.round(active)} ms of work`);

  const entry = {
    name: id(8),
    aliases: Array.from({ length: 500_000 }, () => 1),
    stats: [{ network: { interfaces: Array.from({ length: 700_000 }, () => ({ rx_bytes: 1, tx_bytes: 1 })) } }],
  };
  const start = performance.now();
  const parsed = parseCadvisorContainer(entry);
  assert.equal(parsed?.stats[0].network?.interfaces?.length, 1000);
  assert.ok(performance.now() - start < 2000);
});
