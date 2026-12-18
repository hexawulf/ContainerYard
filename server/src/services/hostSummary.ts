/**
 * Shared aggregation for the per-host summary (GET /api/hosts/:id/summary).
 * Both providers — the Docker socket and cAdvisor — reduce their per-container
 * samples to the same response shape here, so the two paths cannot drift apart.
 */

/** One container's contribution to the host summary. */
export interface HostSummaryEntry<T> {
  /** The provider's own sample object; returned verbatim in `topCpu`/`topMem`. */
  sample: T;
  /** Keys under which the container appears in `byContainer` (id, cgroup path). */
  keys: string[];
  cpuPct: number;
  memBytes: number;
  memLimitBytes: number;
}

interface HostSummaryByContainerEntry {
  cpuPct: number;
  memPct: number;
  memBytes: number;
  memLimitBytes: number;
}

export interface HostSummaryResult<T> {
  totalCpu: number;
  memUsed: number;
  topCpu: T[];
  topMem: T[];
  byContainer: Record<string, HostSummaryByContainerEntry>;
  containers: number;
}

export function aggregateHostSummary<T>(entries: Array<HostSummaryEntry<T>>): HostSummaryResult<T> {
  const topCpu = entries
    .slice()
    .sort((a, b) => b.cpuPct - a.cpuPct)
    .slice(0, 5)
    .map((e) => e.sample);
  const topMem = entries
    .slice()
    .sort((a, b) => b.memBytes - a.memBytes)
    .slice(0, 5)
    .map((e) => e.sample);
  const memUsed = entries.reduce((sum, e) => sum + e.memBytes, 0);
  const avgCpu = entries.length ? entries.reduce((sum, e) => sum + e.cpuPct, 0) / entries.length : 0;
  const byContainer: Record<string, HostSummaryByContainerEntry> = {};
  for (const e of entries) {
    const entry: HostSummaryByContainerEntry = {
      cpuPct: e.cpuPct,
      memPct: e.memLimitBytes > 0 ? (e.memBytes / e.memLimitBytes) * 100 : 0,
      memBytes: e.memBytes,
      memLimitBytes: e.memLimitBytes,
    };
    for (const key of e.keys) byContainer[key] = entry;
  }
  return { totalCpu: avgCpu, memUsed, topCpu, topMem, byContainer, containers: entries.length };
}
