import test from "node:test";
import assert from "node:assert/strict";
import { summarizeDockerClient, type SummaryDockerClient } from "../../src/services/docker";
import type { RawDockerStats } from "../../src/lib/parseDockerStats";

test("summarizeDockerClient returns per-container cpuPct/memPct in byContainer for all running containers", async () => {
  const containers = Array.from({ length: 7 }, (_, i) => ({
    Id: `ctr-${i}`,
    Names: [`/svc-${i}`],
    State: "running",
  }));

  const fakeClient: SummaryDockerClient = {
    listContainers: async () => containers,
    getContainer: (id: string) => ({
      stats: async (): Promise<RawDockerStats> => {
        const idx = Number(id.split("-")[1]);
        return {
          cpu_stats: {
            cpu_usage: { total_usage: (idx + 1) * 100_000_000 },
            system_cpu_usage: 1_000_000_000,
            online_cpus: 2,
          },
          precpu_stats: {
            cpu_usage: { total_usage: 0 },
            system_cpu_usage: 0,
          },
          memory_stats: {
            usage: (idx + 1) * 50_000_000,
            limit: 1_000_000_000,
          },
        };
      },
    }),
  };

  const summary = await summarizeDockerClient(fakeClient);
  assert.equal(summary.containers, 7);
  assert.equal(summary.topCpu.length, 5);
  assert.ok(summary.byContainer, "summary.byContainer must be defined");
  assert.equal(Object.keys(summary.byContainer).length, 7);
  // Container 0: 50MB / 1000MB = 5%, CPU = (1e8/1e9)*2*100 = 20%
  assert.equal(summary.byContainer["ctr-0"].memPct, 5);
  assert.equal(summary.byContainer["ctr-0"].cpuPct, 20);
  // Container 6 (outside top-5 for lowest, present in map): 350MB / 1000MB = 35%
  assert.equal(summary.byContainer["ctr-6"].memPct, 35);
});
