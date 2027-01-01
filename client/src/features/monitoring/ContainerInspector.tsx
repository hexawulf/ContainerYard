import { useMemo, useState, type ReactNode } from "react";
import { Check, Copy } from "lucide-react";
import { Card } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { NOT_RUNNING, StatusPill, containerStatus } from "@/components/StatusPill";
import { LazyPart } from "@/components/LazyPart";
import type { ContainerDetail, ContainerStats, ContainerSummary, HostSummary } from "@shared/monitoring";
import { formatBytes, formatPorts, formatRate, shortImage, startedLabel } from "@/lib/utils";
import { ioRates } from "@/lib/timeline";
import type { HostEventItem } from "@/hooks/useHostEvents";
import type { TimelineEvent, TimelineMetric } from "@/components/TimelineStrip";
import { eventLabel, eventTone, timelineMarkType } from "@/lib/eventKind";

/** Stable loader for LazyPart (C5): a fresh lazy component per retry attempt. */
const loadTimelineStrip = () => import("@/components/TimelineStrip").then((m) => ({ default: m.TimelineStrip }));

/** Networks shown here; the others are in Inspect. */
const MOST_NETWORKS = 3;

const IO = [
  ["Network in", "networkRx"],
  ["Network out", "networkTx"],
  ["Disk read", "blockRead"],
  ["Disk write", "blockWrite"],
] as const;

interface ContainerInspectorProps {
  host: HostSummary | null;
  /** The details, or the entry of the list until they are there: it has everything but the command. */
  container: ContainerDetail | ContainerSummary | null;
  statsHistory: ContainerStats[];
  onTimelineClick: (timestamp: string, metric?: TimelineMetric) => void;
  /** B4: recent host events; the ones for the shown container become timeline marks. */
  events: HostEventItem[];
}

/** One line of the inspector. The label column is as wide as that of the graphs. */
function Line({ label, children, className = "" }: { label: string; children: ReactNode; className?: string }) {
  return (
    <div className="grid grid-cols-[6rem_minmax(0,1fr)] gap-x-2 leading-5">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className={`min-w-0 ${className}`}>{children}</dd>
    </div>
  );
}

function ImageName({ image }: { image: string }) {
  const [copied, setCopied] = useState(false);
  // Without https the browser has no clipboard: show everything, so that it can be selected.
  const clipboard = navigator.clipboard as Clipboard | undefined;
  const short = clipboard ? shortImage(image) : image;
  const copy = async () => {
    try {
      await clipboard?.writeText(image);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      // The browser refused: the full name is still in the title and in Inspect.
    }
  };
  return (
    <span className="flex items-start gap-1" data-testid="container-image">
      <span className="min-w-0 flex-1 break-all" title={image}>
        {short === image ? (
          image
        ) : (
          <>
            <span aria-hidden>{short}</span>
            <span className="sr-only">{image}</span>
          </>
        )}
      </span>
      {clipboard && (
        <Button
          variant="ghost"
          size="icon"
          className="-my-0.5 h-6 w-6 shrink-0"
          onClick={() => void copy()}
          title="Copy image name"
          aria-label="Copy image name"
        >
          {copied ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
        </Button>
      )}
      <span className="sr-only" aria-live="polite">
        {copied ? "Image name copied" : ""}
      </span>
    </span>
  );
}

/** The selected container: graphs with the current values, then what it reads and writes, then how it was started. */
export function ContainerInspector({
  host,
  container,
  statsHistory,
  onTimelineClick,
  events,
}: ContainerInspectorProps) {
  const latest = statsHistory.at(-1);
  const rates = useMemo(() => ioRates(statsHistory), [statsHistory]);

  // B4: event marks on the performance timeline, for the shown container only.
  const timelineEvents = useMemo(() => {
    if (!container) return [];
    return events
      .filter((e) => e.containerId === container.id)
      .map((e) => {
        const type = timelineMarkType(e.action);
        return type ? { ts: e.createdAt, type, label: eventLabel(e), tone: eventTone(e.action) } : null;
      })
      .filter((m): m is Required<TimelineEvent> => m !== null);
  }, [events, container]);

  if (!container) {
    return (
      <Card className="min-w-0 p-4" role="region" aria-label="Container inspector" data-testid="container-inspector">
        <p className="text-sm text-muted-foreground">Choose a container from the list.</p>
      </Card>
    );
  }

  // The newest sample knows best: the details are only read again after an event of this container.
  const notRunning = container.state !== "restarting" && (latest?.stopped ?? NOT_RUNNING.has(container.state));
  const limited = host?.provider === "CADVISOR_ONLY";
  // cAdvisor has no logs, so there is nothing to jump to.
  const canPick = host?.provider === "DOCKER";
  // One sample is no graph yet.
  const hasGraphs = statsHistory.filter((s) => !s.stopped).length > 1;
  const command = "command" in container ? container.command || "—" : "";

  return (
    <Card className="min-w-0 p-4" role="region" aria-label="Container inspector" data-testid="container-inspector">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <h2
            className="truncate text-base font-semibold leading-6 tracking-tight sm:text-lg sm:leading-6"
            title={container.name}
          >
            {container.name}
          </h2>
          <p className="mt-1 truncate text-xs text-muted-foreground">Started {startedLabel(container)}</p>
        </div>
        <div className="flex shrink-0 flex-col items-end gap-1">
          <StatusPill {...containerStatus(container.state, container.health)} />
          <Badge variant="secondary">{limited ? "Limited metrics" : "Docker"}</Badge>
        </div>
      </div>

      <div className="mt-3 border-y py-2">
        {notRunning ? (
          <div
            className="flex h-40 items-center justify-center text-sm text-muted-foreground"
            data-testid="timeline-not-running"
          >
            Not running
          </div>
        ) : (
          <LazyPart
            load={loadTimelineStrip}
            label="The performance timeline"
            fallback={<div className="h-40 animate-pulse bg-muted/20" />}
            props={{
              samples: statsHistory,
              sampledByHost: limited,
              events: timelineEvents,
              onPick: canPick ? onTimelineClick : undefined,
            }}
          />
        )}
        {/* The line stays when there is nothing to click, so that the parts below keep their place. */}
        {canPick && (
          <p className="mt-1 h-4 text-right text-[11px] leading-4 text-muted-foreground">
            {hasGraphs && !notRunning ? "Click a point to open its logs" : ""}
          </p>
        )}
      </div>

      <dl className="mt-3 space-y-1 text-xs">
        {IO.map(([label, key]) => (
          <Line key={key} label={label} className="flex justify-between gap-2 whitespace-nowrap font-mono tabular-nums">
            <span>{formatRate(notRunning ? null : rates[key])}</span>
            <span className="text-muted-foreground">
              {latest && !notRunning ? `${formatBytes(latest[key])} total` : "—"}
            </span>
          </Line>
        ))}
        <Line label="Memory limit" className="font-mono tabular-nums">
          {latest && !notRunning && latest.memoryLimit > 0 ? formatBytes(latest.memoryLimit) : "—"}
        </Line>
      </dl>

      <dl className="mt-3 space-y-1 border-t pt-3 text-xs">
        <Line label="Image">
          <ImageName key={container.id} image={container.image} />
        </Line>
        {/* A whole shell script can be the command: two lines here, the rest is in Inspect. */}
        <Line label="Command" className="line-clamp-2 min-h-5 break-all">
          <span title={command || undefined} data-testid="container-command">
            {command}
          </span>
        </Line>
        {limited ? null : (
          <>
            <Line label="Networks">
              {container.networks.length === 0 ? <span className="text-muted-foreground">No networks</span> : null}
              {container.networks.slice(0, MOST_NETWORKS).map((network) => (
                <span key={network.name} className="block truncate" title={network.name}>
                  {network.name} <span className="text-muted-foreground">{network.ipAddress}</span>
                </span>
              ))}
              {container.networks.length > MOST_NETWORKS ? (
                <span className="text-muted-foreground">
                  {container.networks.length - MOST_NETWORKS} more in Inspect
                </span>
              ) : null}
            </Line>
            <Line label="Ports" className="line-clamp-3 break-words">
              {container.ports.length === 0 ? (
                <span className="text-muted-foreground">No exposed ports</span>
              ) : (
                <span title={formatPorts(container.ports)}>{formatPorts(container.ports)}</span>
              )}
            </Line>
          </>
        )}
      </dl>
      {limited ? (
        <p className="mt-3 text-xs text-muted-foreground">cAdvisor does not report networks and ports.</p>
      ) : null}
      {limited && host.dozzleUrl ? (
        <a
          href={host.dozzleUrl}
          target="_blank"
          rel="noreferrer"
          className="mt-3 inline-block text-sm text-primary underline"
        >
          Open in Dozzle
        </a>
      ) : null}
    </Card>
  );
}
