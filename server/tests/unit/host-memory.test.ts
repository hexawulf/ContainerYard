/** Memory of containers without a limit: cAdvisor hosts use the memory of the machine, as Docker does. */
import "./_testEnv";
import { after, test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { getCadvisorService, hostSummary } from "../../src/services/cadvisor";
import { dockerTime } from "../../src/lib/parseDockerStats";
import type { HostConfig } from "../../src/config/hosts";
import { container, remoteHost, rule, setup } from "./_alertWorker";

const PATH = `/docker/${"a".repeat(64)}`;
const servers: http.Server[] = [];
after(() => servers.forEach((s) => s.close()));

async function fake(limit: number | undefined, machine: unknown) {
  let machineReads = 0;
  const entry = {
    name: PATH,
    aliases: ["web"],
    spec: { memory: { limit } },
    stats: [{ timestamp: "2026-12-24T00:00:00Z" }, { timestamp: "2026-12-24T00:00:05Z", memory: { working_set: 900 } }],
  };
  const server = http.createServer((req, res) => {
    if (req.url?.endsWith("/machine")) {
      machineReads++;
      return void (machine === undefined ? res.writeHead(404).end() : res.end(JSON.stringify(machine)));
    }
    res.end(JSON.stringify(req.url?.includes("/subcontainers") ? [entry] : entry));
  });
  servers.push(server);
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const host: HostConfig = { ...remoteHost, cadvisorUrl: base, id: `edge-${servers.length}` };
  return { base, host, stats: () => getCadvisorService(host)!.getStats(host, PATH), reads: () => machineReads };
}

for (const [name, limit] of [
  ["0", 0],
  ["huge", 18446744073709552000],
  ["larger than the host", 5000],
] as const) {
  test(`limit ${name}: percent of the host memory, in stats and summary`, async () => {
    const f = await fake(limit, { memory_capacity: 1000 });
    const stats = await f.stats();
    assert.equal(stats.memoryPercent, 90);
    assert.equal(stats.memoryLimit, 1000);
    assert.equal((await hostSummary(f.base)).byContainer[PATH].memPct, 90);
    const [listed] = await getCadvisorService(f.host)!.listContainerStats(f.host);
    assert.equal(listed.stats.memoryPercent, 90, "the history uses this list");
    assert.equal(f.reads(), 1, "the machine is asked once");
  });
}

test("a real limit stays, and without the machine memory there is no limit", async () => {
  assert.equal((await (await fake(950, { memory_capacity: 1000 })).stats()).memoryLimit, 950);
  for (const machine of [undefined, {}, { memory_capacity: "x" }]) {
    const stats = await (await fake(18446744073709552000, machine)).stats();
    assert.deepEqual([stats.memoryLimit, stats.memoryPercent, stats.memoryUsage], [0, 0, 900]);
  }
});

test("a memory rule fires for a container without a limit", async () => {
  const f = await fake(0, { memory_capacity: 1000 });
  const { w, worker } = setup({ hosts: [remoteHost] });
  w.containers.edge = [container({ id: PATH, hostId: "edge", provider: "CADVISOR_ONLY" })];
  w.rules = [rule({ conditionType: "memory_percent", operator: ">", threshold: "80" })];
  w.stats = () => f.stats();
  await worker.checkAlerts();
  assert.equal(w.rows.length, 1);
});

test("the Docker time for never is no time", () => {
  assert.equal(dockerTime("0001-01-01T00:00:00Z"), null);
  assert.equal(dockerTime("2026-12-24T00:00:00Z"), "2026-12-24T00:00:00Z");
  assert.equal(dockerTime(undefined), null);
});
