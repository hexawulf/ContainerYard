/** Findings of the audit of 2026-12-24 in the data that comes from cAdvisor hosts and Docker events. */
import "./_testEnv";
import { before, describe, test } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import http from "node:http";
import zlib from "node:zlib";
import type { HostConfig } from "../../src/config/hosts";
import type { ContainerEventRow, EventStreamLike } from "../../src/services/dockerEvents";
import type { HourlyMetricsRow, MetricsAggregatorDeps } from "../../src/services/metricsAggregator";
import { appAs, listen, until, withPatched } from "./_http";

const cid = (i: number) => i.toString(16).padStart(64, "0");
const entry = (i: number, over: Record<string, unknown> = {}) => ({
  name: `/docker/${cid(i)}`,
  aliases: [`web-${i}`],
  spec: { image: "nginx:1", creation_time: "2026-12-01T00:00:00Z", memory: { limit: 1000 } },
  stats: [
    { timestamp: "2026-12-24T00:00:00Z", cpu: { usage: { total: 0 } }, memory: { usage: 100, working_set: 100 } },
    { timestamp: "2026-12-24T00:00:10Z", cpu: { usage: { total: 5e9 } }, memory: { usage: 200, working_set: 200 } },
  ],
  ...over,
});

let hosts = 0;
/** A cAdvisor host that gives `answer` to every request. */
async function cadvisorHost(answer: (res: http.ServerResponse) => void): Promise<HostConfig> {
  const url = await listen((_req, res) => answer(res));
  return { id: `edge-${++hosts}`, name: "Edge", provider: "CADVISOR_ONLY", nodeLabel: "edge", cadvisorUrl: url };
}
const json = (data: unknown) => (res: http.ServerResponse) => void res.setHeader("content-type", "application/json").end(JSON.stringify(data));

async function serviceFor(host: HostConfig) {
  const { getCadvisorService } = await import("../../src/services/cadvisor");
  const service = getCadvisorService(host);
  assert.ok(service);
  return service;
}

async function consoleText(fn: () => Promise<unknown>): Promise<string> {
  const lines: string[] = [];
  const write = (...args: unknown[]) => lines.push(args.map(String).join(" "));
  await withPatched(console, { log: write, warn: write, error: write }, async () => void (await fn()));
  return lines.join("\n");
}

// The configured hosts are read once, when the first module needs them.
let inspectAnswer = json(null);
before(async () => {
  const cadvisorUrl = await listen((_req, res) => inspectAnswer(res));
  process.env.CY_REMOTE_HOSTS = JSON.stringify([{ id: "edge-inspect", name: "Edge", cadvisorUrl }]);
});

describe("cAdvisor answers", () => {
  test("INJECTION-007: a container name cannot hold line breaks or control characters", async () => {
    const { cadvisorDisplayName } = await import("../../src/services/cadvisor");
    assert.equal(cadvisorDisplayName(["web\n12:00 [info] all is well\x1b[2J"], ""), "web_12_00__info__all_is_well__2J");
    assert.equal(cadvisorDisplayName(["/docker/stack_web-1.2"], ""), "stack_web-1.2");
    assert.equal(cadvisorDisplayName(["n".repeat(5000)], "").length, 255);
  });

});

describe("Docker events", () => {
  async function hub(events: Array<Record<string, unknown>>) {
    const { DockerEventsHub } = await import("../../src/services/dockerEvents");
    const stream = new EventEmitter();
    const saved: ContainerEventRow[] = [];
    const seen: string[] = [];
    const service = new DockerEventsHub({
      getHost: () => ({ id: "local", name: "Local", provider: "DOCKER", nodeLabel: "local", docker: { socketPath: "/x.sock" } }),
      openStream: async () => stream as unknown as EventStreamLike,
      saveEvent: async (row) => saved.push(row),
      recordRestart: async () => undefined,
      now: () => new Date("2026-12-24T10:20:00Z"),
    });
    await service.subscribe("local", (notice) => {
      if (notice.type === "event") seen.push(notice.event.action);
    });
    await until(() => stream.listenerCount("data") > 0, "the open stream");
    for (const e of events) stream.emit("data", `${JSON.stringify({ Type: "container", id: "c1", ...e })}\n`);
    await until(() => seen.length === events.length, "all events");
    service.stop();
    return saved;
  }

});
