import "./_testEnv";
import test from "node:test";
import assert from "node:assert/strict";
import { summarizeDockerClient, type SummaryDockerClient } from "../../src/services/docker";
import { parseContainerInstant, type RawDockerStats } from "../../src/lib/parseDockerStats";

/**
 * D2/D3: one stats path for all callers.
 * - The host summary (table + cards) must use the same memory formula as the
 *   per-container detail path: working set (usage minus page cache), not raw
 *   usage.
 * - Stats calls must run with bounded concurrency (at most 5 in parallel).
 */

function rawWithCache(cacheField: "cache" | "inactive_file"): RawDockerStats {
  return {
    cpu_stats: {
      cpu_usage: { total_usage: 100_000_000 },
      system_cpu_usage: 1_000_000_000,
      online_cpus: 2,
    },
    precpu_stats: { cpu_usage: { total_usage: 0 }, system_cpu_usage: 0 },
    memory_stats: {
      usage: 100_000_000,
      limit: 1_000_000_000,
      stats: { [cacheField]: 30_000_000 },
    },
  };
}

function fakeClient(raw: RawDockerStats, count = 1): SummaryDockerClient {
  return {
    listContainers: async () =>
      Array.from({ length: count }, (_, i) => ({
        Id: `ctr-${i}`,
        Names: [`/svc-${i}`],
        State: "running",
      })),
    getContainer: () => ({ stats: async () => raw }),
  };
}

test("D2: host summary memory excludes page cache (cgroup v1 cache field)", async () => {
  const raw = rawWithCache("cache");
  const summary = await summarizeDockerClient(fakeClient(raw));
  // Working set = 100MB - 30MB cache = 70MB -> 7% of the 1GB limit.
  assert.equal(summary.byContainer["ctr-0"].memBytes, 70_000_000);
  assert.ok(Math.abs(summary.byContainer["ctr-0"].memPct - 7) < 1e-9, `memPct ${summary.byContainer["ctr-0"].memPct}`);
  assert.equal(summary.memUsed, 70_000_000);
});

test("D2: host summary memory excludes page cache (cgroup v2 inactive_file field)", async () => {
  const raw = rawWithCache("inactive_file");
  const summary = await summarizeDockerClient(fakeClient(raw));
  assert.equal(summary.byContainer["ctr-0"].memBytes, 70_000_000);
  assert.ok(Math.abs(summary.byContainer["ctr-0"].memPct - 7) < 1e-9, `memPct ${summary.byContainer["ctr-0"].memPct}`);
});

test("D2: table and detail agree for the same sample", async () => {
  const raw = rawWithCache("cache");
  const summary = await summarizeDockerClient(fakeClient(raw));
  const detail = parseContainerInstant(raw);
  assert.equal(summary.byContainer["ctr-0"].memBytes, detail.memBytes);
  assert.equal(summary.byContainer["ctr-0"].cpuPct, detail.cpuPct);
});

test("D3: stats calls run with at most 5 in parallel", async () => {
  let active = 0;
  let maxActive = 0;
  const raw = rawWithCache("cache");
  const client: SummaryDockerClient = {
    listContainers: async () =>
      Array.from({ length: 12 }, (_, i) => ({
        Id: `ctr-${i}`,
        Names: [`/svc-${i}`],
        State: "running",
      })),
    getContainer: () => ({
      stats: async () => {
        active++;
        maxActive = Math.max(maxActive, active);
        await new Promise((resolve) => setTimeout(resolve, 20));
        active--;
        return raw;
      },
    }),
  };
  await summarizeDockerClient(client);
  assert.ok(
    maxActive <= 5,
    `expected at most 5 parallel stats calls, observed ${maxActive}`,
  );
});
