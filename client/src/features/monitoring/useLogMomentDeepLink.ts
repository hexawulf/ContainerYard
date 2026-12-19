import { useEffect, useState } from "react";
import type { ContainerSummary } from "@shared/monitoring";
import { parseLogMomentParams, type LogMomentParams } from "@/lib/logMomentLink";

/**
 * Shareable "Log Moment" deep links (?host=&container=&timestamp=&filters=).
 * Once the target host's containers load, the matching container is reported
 * through onResolved and the query string is cleaned from the address bar.
 */
export function useLogMomentDeepLink(
  containers: ContainerSummary[],
  selectedHostId: string | null,
  onResolved: (match: ContainerSummary, moment: LogMomentParams) => void,
) {
  const [pendingLogMoment, setPendingLogMoment] = useState<LogMomentParams | null>(() =>
    typeof window !== "undefined" ? parseLogMomentParams(window.location.search) : null,
  );

  useEffect(() => {
    if (!pendingLogMoment || !selectedHostId || !containers.length) return;
    if (pendingLogMoment.hostId && pendingLogMoment.hostId !== selectedHostId) return;

    const match = containers.find(
      (c) =>
        c.id === pendingLogMoment.containerId ||
        c.id.startsWith(pendingLogMoment.containerId) ||
        c.name === pendingLogMoment.containerId,
    );
    if (!match) return;

    onResolved(match, pendingLogMoment);
    setPendingLogMoment(null);

    if (typeof window !== "undefined") {
      const cleanUrl = new URL(window.location.href);
      cleanUrl.searchParams.delete("host");
      cleanUrl.searchParams.delete("container");
      cleanUrl.searchParams.delete("timestamp");
      cleanUrl.searchParams.delete("filters");
      window.history.replaceState({}, "", cleanUrl.pathname + cleanUrl.search + cleanUrl.hash);
    }
  }, [pendingLogMoment, selectedHostId, containers, onResolved]);

  return { pendingLogMoment };
}
