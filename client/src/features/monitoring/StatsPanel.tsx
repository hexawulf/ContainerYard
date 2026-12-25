import { useMemo } from "react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { StatusPill, containerStatus } from "@/components/StatusPill";
import { LazyPart } from "@/components/LazyPart";
import { Separator } from "@/components/ui/separator";
import type { ContainerDetail, ContainerStats, HostSummary } from "@shared/monitoring";
import { formatBytes, startedLabel } from "@/lib/utils";
import type { HostEventItem } from "@/hooks/useHostEvents";
import type { TimelineEvent, TimelineMetric } from "@/components/TimelineStrip";
import { eventLabel, eventTone, timelineMarkType } from "@/lib/eventKind";

/** Stable loader for LazyPart (C5): a fresh lazy component per retry attempt. */
const loadTimelineStrip = () =>
  import("@/components/TimelineStrip").then((m) => ({ default: m.TimelineStrip }));

/** States in which a container has no values. While it restarts, its graphs stay. */
const NOT_RUNNING = new Set(["created", "exited", "dead", "removing"]);

interface StatsPanelProps {
  host: HostSummary | null;
  detail: ContainerDetail | null | undefined;
  statsHistory: ContainerStats[];
  onTimelineClick?: (timestamp: string, metric?: TimelineMetric) => void;
  /** B4: recent host events; the ones for the shown container become timeline marks. */
  events?: HostEventItem[];
}

export function StatsPanel({ host, detail, statsHistory, onTimelineClick, events }: StatsPanelProps) {
  const latestStats = statsHistory.at(-1);

  // B4: event marks on the performance timeline, for the shown container only.
  const timelineEvents = useMemo(() => {
    if (!detail || !events) return [];
    return events
      .filter((e) => e.containerId === detail.id)
      .map((e) => {
        const type = timelineMarkType(e.action);
        return type ? { ts: e.createdAt, type, label: eventLabel(e), tone: eventTone(e.action) } : null;
      })
      .filter(
        (m): m is Required<TimelineEvent> => m !== null,
      );
  }, [events, detail]);

  // The newest sample knows best: the details are only read again after an event of this container.
  const notRunning = Boolean(
    detail && detail.state !== "restarting" && (latestStats?.stopped ?? NOT_RUNNING.has(detail.state)),
  );
  const limited = host?.provider === "CADVISOR_ONLY";
  // cAdvisor has no logs, so there is nothing to jump to.
  const canPick = Boolean(onTimelineClick && host?.provider === "DOCKER");

  return (
    <Card className="flex-1" data-testid="container-inspector">
      <CardHeader className="pb-2 sm:pb-3">
        <CardTitle className="text-base sm:text-lg">Container overview</CardTitle>
        <CardDescription>
          {detail
            ? `${detail.name} • ${host?.nodeLabel ?? ""}`
            : "Select a container to view details"}
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-3 sm:space-y-4">
        {!detail ? (
          <p className="text-muted-foreground text-sm">Choose a container from the list.</p>
        ) : (
          <>
            <div className="flex flex-wrap gap-2 items-center">
              <Badge variant="secondary">{limited ? "Limited metrics" : "Docker"}</Badge>
              <StatusPill {...containerStatus(detail.state, detail.health)} />
              <span className="text-xs text-muted-foreground">
                Started {startedLabel(detail)}
              </span>
            </div>

            <div className="border rounded-lg overflow-hidden my-2 sm:my-4">
              <div className="bg-muted/50 px-3 py-1 text-[10px] uppercase font-bold text-muted-foreground border-b">
                Performance Timeline{canPick && !notRunning ? " (Click to jump logs)" : ""}
              </div>
              {notRunning ? (
                <div className="flex h-32 items-center justify-center bg-card/50 text-sm text-muted-foreground" data-testid="timeline-not-running">
                  Not running
                </div>
              ) : (
                <LazyPart
                  load={loadTimelineStrip}
                  label="The performance timeline"
                  fallback={<div className="h-32 bg-muted/20 animate-pulse" />}
                  props={{ samples: statsHistory, sampledByHost: host?.provider === "CADVISOR_ONLY", events: timelineEvents, onPick: canPick ? onTimelineClick : undefined }}
                />
              )}
            </div>

            <div className="grid grid-cols-2 gap-3 sm:gap-4">
              <div>
                <p className="text-xs uppercase text-muted-foreground">Image</p>
                <p className="text-sm font-medium break-all">{detail.image}</p>
              </div>
              <div>
                <p className="text-xs uppercase text-muted-foreground">Command</p>
                {/* A whole shell script can be the command: three lines on phone, the rest is in Inspect. */}
                <p
                  className="text-sm font-medium break-all line-clamp-3 sm:line-clamp-none"
                  title={detail.command || undefined}
                  data-testid="container-command"
                >
                  {detail.command || "—"}
                </p>
              </div>
            </div>

            <Separator />

            {limited ? (
              <p className="text-sm text-muted-foreground">cAdvisor does not report networks and ports.</p>
            ) : (
            <div className="grid grid-cols-2 gap-3 sm:gap-4">
              <div>
                <h3 className="text-sm font-semibold">Networks</h3>
                <div className="space-y-2 mt-2">
                  {Array.isArray(detail?.networks) && detail.networks.map((network) => (
                    <div key={network.name} className="text-sm">
                      <div className="font-medium">{network.name}</div>
                      <div className="text-muted-foreground text-xs">{network.ipAddress || "—"}</div>
                    </div>
                  ))}
                   {Array.isArray(detail.networks) && detail.networks.length === 0 ? (
                    <p className="text-sm text-muted-foreground">No networks</p>
                  ) : null}
                </div>
              </div>
              <div>
                <h3 className="text-sm font-semibold">Ports</h3>
                <div className="space-y-2 mt-2">
                  {Array.isArray(detail?.ports) && detail.ports.map((port, idx) => (
                    <div key={`${port.privatePort}-${idx}`} className="text-sm">
                      <div className="font-medium">
                        {port.publicPort ? `${port.publicPort} → ${port.privatePort}` : port.privatePort}
                      </div>
                      <div className="text-muted-foreground text-xs">{port.protocol?.toUpperCase() || 'TCP'}</div>
                    </div>
                  ))}
                   {Array.isArray(detail.ports) && detail.ports.length === 0 ? (
                    <p className="text-sm text-muted-foreground">No exposed ports</p>
                  ) : null}
                </div>
              </div>
            </div>
            )}

            {host?.provider === "CADVISOR_ONLY" && host.dozzleUrl ? (
              <div>
                <a
                  href={host.dozzleUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="text-sm text-primary underline"
                >
                  Open in Dozzle
                </a>
              </div>
            ) : null}

            <Separator />

             {latestStats && (
              <div className="grid gap-4 grid-cols-2 text-xs">
                <div className="space-y-1">
                  <span className="text-muted-foreground uppercase">Mem Usage</span>
                  <p className="font-medium font-mono tabular-nums">
                    {formatBytes(latestStats.memoryUsage)}
                    {latestStats.memoryLimit > 0 ? ` / ${formatBytes(latestStats.memoryLimit)}` : ""}
                  </p>
                </div>
                <div className="space-y-1">
                  <span className="text-muted-foreground uppercase">Net I/O</span>
                  <p className="font-medium">RX: {formatBytes(latestStats.networkRx)} | TX: {formatBytes(latestStats.networkTx)}</p>
                </div>
                <div className="space-y-1">
                  <span className="text-muted-foreground uppercase">Block I/O</span>
                  <p className="font-medium">R: {formatBytes(latestStats.blockRead)} | W: {formatBytes(latestStats.blockWrite)}</p>
                </div>
              </div>
            )}
          </>
        )}
      </CardContent>
    </Card>
  );
}
