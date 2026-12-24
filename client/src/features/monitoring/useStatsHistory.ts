import { useEffect, useState } from "react";
import type { ContainerStats, HostProvider, NormalizedStats } from "@shared/monitoring";
import { appendSample, type TimelineSample } from "@/lib/timeline";

const HISTORY_POINTS = 30;

function createHistoryKey(hostId: string, containerId: string) {
  return `${hostId}:${containerId}`;
}

/**
 * Real-time stats history for the selected container: a ring buffer of the
 * last 30 samples, kept both as NormalizedStats (sparklines) and as the
 * legacy ContainerStats shape (timeline). Keyed per host+container.
 */
export function useStatsHistory(
  stats: NormalizedStats | undefined,
  selectedHostId: string | null,
  selectedContainerId: string | null,
  provider: HostProvider,
  /** When the last question for stats failed (0: never). */
  failedAt: number,
) {
  const [statsHistory, setStatsHistory] = useState<Record<string, ContainerStats[]>>({});
  const [normalizedStatsHistory, setNormalizedStatsHistory] = useState<
    Record<string, NormalizedStats[]>
  >({});

  useEffect(() => {
    if (!stats || !selectedHostId || !selectedContainerId) return;

    const key = createHistoryKey(selectedHostId, selectedContainerId);

    // Store normalized stats for sparklines
    setNormalizedStatsHistory((prev) => {
      return { ...prev, [key]: appendSample(prev[key] ?? [], stats, (s) => s.ts, HISTORY_POINTS) };
    });

    // Convert to ContainerStats for backward compatibility
    const legacyStats: TimelineSample & ContainerStats = {
      failedAt,
      id: selectedContainerId,
      hostId: selectedHostId,
      provider,
      cpuPercent: stats.cpuPct,
      memoryUsage: stats.memBytes,
      memoryLimit: stats.memLimitBytes ?? 0,
      memoryPercent: stats.memPct,
      networkRx: stats.netRx,
      networkTx: stats.netTx,
      blockRead: stats.blkRead,
      blockWrite: stats.blkWrite,
      timestamp: stats.ts,
      stopped: stats.stopped,
    };

    setStatsHistory((prev) => {
      return { ...prev, [key]: appendSample(prev[key] ?? [], legacyStats, (s) => s.timestamp, HISTORY_POINTS) };
    });
  }, [stats, selectedHostId, selectedContainerId, provider, failedAt]);

  const statsKey =
    selectedHostId && selectedContainerId
      ? createHistoryKey(selectedHostId, selectedContainerId)
      : null;
  const history = statsKey ? statsHistory[statsKey] ?? [] : [];
  const normalizedHistory = statsKey ? normalizedStatsHistory[statsKey] ?? [] : [];

  return { history, normalizedHistory, statsHistory };
}
