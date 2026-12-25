import type { ContainerStats, ContainerSummary, HostProvider } from "@shared/monitoring";

export interface ContainerFilterState {
  name: string;
  state: string;
  label: string;
  image: string;
}

export interface ContainerSortState {
  field: string;
  direction: string;
}

export interface SummaryContainerStat {
  cpuPct: number;
  memPct: number;
  memBytes: number;
  memLimitBytes: number;
}

/**
 * The container the dashboard shows: the chosen one while it is in the list,
 * otherwise the first running one, because a stopped one has nothing to show.
 */
export function pickContainerId(
  containers: Array<Pick<ContainerSummary, "id" | "state">>,
  chosen: string | null,
): string | null {
  if (chosen && containers.some((c) => c.id === chosen)) return chosen;
  return (containers.find((c) => c.state === "running") ?? containers[0])?.id ?? null;
}

/**
 * Combines per-container stats from the 4s host summary poll with fresher 2s
 * per-container samples from `statsHistory`, so every running row shows live
 * CPU/Memory and supports accurate sorting immediately.
 */
export function mergeSummaryStats(
  summaryByContainer: Record<string, SummaryContainerStat> | undefined,
  statsHistory: Record<string, ContainerStats[]>,
  selectedHostId: string | null,
  provider: HostProvider = "DOCKER",
  activeContainerId?: string | null,
): Record<string, ContainerStats | undefined> {
  const map: Record<string, ContainerStats | undefined> = {};
  if (!selectedHostId) return map;

  if (summaryByContainer) {
    const nowIso = new Date().toISOString();
    for (const [containerId, stat] of Object.entries(summaryByContainer)) {
      map[containerId] = {
        id: containerId,
        hostId: selectedHostId,
        provider,
        cpuPercent: stat.cpuPct,
        memoryUsage: stat.memBytes,
        memoryLimit: stat.memLimitBytes,
        memoryPercent: stat.memPct,
        networkRx: 0,
        networkTx: 0,
        blockRead: 0,
        blockWrite: 0,
        timestamp: nowIso,
      };
    }
  }

  const prefix = `${selectedHostId}:`;
  for (const [key, values] of Object.entries(statsHistory)) {
    if (!key.startsWith(prefix)) continue;
    const containerId = key.slice(prefix.length);
    if (!containerId) continue;
    // Only overlay the actively-polled container onto fresh summary stats so
    // previously-selected containers keep receiving updated summary readings.
    if (activeContainerId !== undefined && containerId !== activeContainerId && map[containerId]) {
      continue;
    }
    const latest = values.at(-1);
    if (latest) {
      map[containerId] = latest;
    }
  }

  return map;
}

export function filterAndSortContainers(
  containers: ContainerSummary[],
  filters: ContainerFilterState,
  sort: ContainerSortState,
  statsByContainer: Record<string, ContainerStats | undefined>,
): ContainerSummary[] {
  let filtered = containers;

  const nameQuery = filters.name.trim().toLowerCase();
  if (nameQuery) {
    filtered = filtered.filter((container) =>
      container.name.toLowerCase().includes(nameQuery),
    );
  }

  if (filters.state !== "all") {
    filtered = filtered.filter((container) => container.state === filters.state);
  }

  const labelQuery = filters.label.trim().toLowerCase();
  if (labelQuery) {
    filtered = filtered.filter((container) =>
      Object.entries(container.labels || {}).some(([key, value]) =>
        `${key}=${value}`.toLowerCase().includes(labelQuery),
      ),
    );
  }

  const imageQuery = filters.image.trim().toLowerCase();
  if (imageQuery) {
    filtered = filtered.filter((container) =>
      container.image.toLowerCase().includes(imageQuery),
    );
  }

  return [...filtered].sort((a, b) => {
    const aStats = statsByContainer[a.id];
    const bStats = statsByContainer[b.id];

    switch (sort.field) {
      case "name":
        return sort.direction === "asc"
          ? a.name.localeCompare(b.name)
          : b.name.localeCompare(a.name);
      case "cpu": {
        const aCpu = aStats?.cpuPercent ?? 0;
        const bCpu = bStats?.cpuPercent ?? 0;
        return sort.direction === "desc" ? bCpu - aCpu : aCpu - bCpu;
      }
      case "memory": {
        // Bytes, as the list and the summary card show it: limits differ per container.
        const aMem = aStats?.memoryUsage ?? 0;
        const bMem = bStats?.memoryUsage ?? 0;
        return sort.direction === "desc" ? bMem - aMem : aMem - bMem;
      }
      case "uptime": {
        // D5: real uptime comes from startedAt (a restarted container is young
        // even when it was created long ago); createdAt is only the fallback.
        // desc puts the longest-running container first.
        const uptimeOf = (c: ContainerSummary) => {
          const start = c.startedAt ?? c.createdAt;
          return start ? Date.now() - new Date(start).getTime() : 0;
        };
        const aUp = uptimeOf(a);
        const bUp = uptimeOf(b);
        return sort.direction === "desc" ? bUp - aUp : aUp - bUp;
      }
      default:
        return 0;
    }
  });
}
