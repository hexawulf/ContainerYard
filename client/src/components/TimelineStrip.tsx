import { useMemo, useState, type KeyboardEvent, type MouseEvent, type ReactNode } from "react";
import { Activity, AlertCircle, CheckCircle, HardDrive, Network, PlayCircle, StopCircle } from "lucide-react";
import type { EventTone } from "@/lib/eventKind";
import { formatBytes, formatRate } from "@/lib/utils";
import {
  afterFailure,
  gapLimit,
  lineSegments,
  networkRates,
  scaleMax,
  scaleMaxBytes,
  timelineSpan,
  type TimelineSample,
} from "@/lib/timeline";

export type TimelineMetric = "cpu" | "mem" | "net";

export interface TimelineEvent {
  ts: string;
  type: "start" | "stop" | "health" | "restart";
  label: string;
  tone?: EventTone;
}

interface TimelineStripProps {
  samples: TimelineSample[];
  events?: TimelineEvent[];
  /** The host decides how often it looks at a container (cAdvisor): longer pauses are normal. */
  sampledByHost?: boolean;
  /** Opens the logs at a time. Left out for hosts whose logs cannot be read here. */
  onPick?: (timestamp: string, metric: TimelineMetric) => void;
}

interface Graph {
  metric: TimelineMetric;
  title: string;
  shortTitle: string;
  icon: ReactNode;
  color: string;
  values: Array<number | null>;
  max: number;
  format: (value: number) => string;
}

const clock = (ts: number) =>
  new Date(ts).toLocaleTimeString("en-US", { hour12: false, hour: "2-digit", minute: "2-digit", second: "2-digit" });

const percent = (value: number) => `${value.toFixed(1)}%`;
const known = (values: Array<number | null>) => values.filter((v): v is number => v !== null);

const TONE_CLASS: Record<EventTone, string> = {
  running: "text-status-running",
  danger: "text-status-danger",
  warning: "text-status-warning",
  muted: "text-muted-foreground",
};

function EventIcon({ type, tone = "muted" }: { type: TimelineEvent["type"]; tone?: EventTone }) {
  // A healthy transition is good news: check icon; only an unhealthy one gets the alert icon.
  const Icon =
    type === "start"
      ? PlayCircle
      : type === "stop"
        ? StopCircle
        : type === "restart"
          ? Activity
          : tone === "running"
            ? CheckCircle
            : AlertCircle;
  return <Icon className={`h-3 w-3 ${TONE_CLASS[tone]}`} aria-hidden="true" />;
}

function buildGraphs(samples: TimelineSample[]): Graph[] {
  const of = (pick: (s: TimelineSample) => number) => samples.map((s) => (s.stopped ? null : pick(s)));
  const cpu = of((s) => s.cpuPercent);
  const net = networkRates(samples);
  // Nothing says how much memory the container may use: bytes instead of percent.
  const inBytes = samples.every((s) => s.stopped || s.memoryLimit <= 0) && samples.some((s) => s.memoryUsage > 0);
  const mem = of((s) => (inBytes ? s.memoryUsage : s.memoryPercent));
  return [
    {
      metric: "cpu",
      title: "CPU",
      shortTitle: "CPU",
      icon: <Activity className="h-3 w-3 text-[hsl(var(--chart-1))]" />,
      color: "hsl(var(--chart-1))",
      values: cpu,
      max: scaleMax(known(cpu), 5),
      format: percent,
    },
    {
      metric: "mem",
      title: "Memory",
      shortTitle: "Mem",
      icon: <HardDrive className="h-3 w-3 text-[hsl(var(--chart-2))]" />,
      color: "hsl(var(--chart-2))",
      values: mem,
      max: inBytes ? scaleMaxBytes(known(mem), 1024 * 1024) : scaleMax(known(mem), 1),
      format: inBytes ? formatBytes : percent,
    },
    {
      metric: "net",
      title: "Network",
      shortTitle: "Net",
      icon: <Network className="h-3 w-3 text-[hsl(var(--chart-5))]" />,
      color: "hsl(var(--chart-5))",
      values: net,
      max: scaleMaxBytes(known(net)),
      format: formatRate,
    },
  ];
}

/** Lines as plain SVG (no chart library): the strip renders when the dashboard opens. */
function Lines({ graph, samples, times, maxStepMs, x }: { graph: Graph; samples: TimelineSample[]; times: number[]; maxStepMs: number; x: (ts: number) => number }) {
  const segments = lineSegments(
    times.map((ts, i) => ({ ts, value: graph.values[i], afterFailure: afterFailure(samples, i) })),
    maxStepMs,
  );
  const y = (value: number) => 100 - (Math.max(0, value) / graph.max) * 100;
  return (
    <svg
      viewBox="0 0 100 100"
      preserveAspectRatio="none"
      className="absolute inset-0 h-full w-full overflow-visible"
      aria-hidden="true"
    >
      {segments.map((segment) => (
        // A piece with one sample is a line without length: its round ends draw a dot.
        <polyline
          key={segment[0].ts}
          points={(segment.length > 1 ? segment : [segment[0], segment[0]])
            .map((p) => `${x(p.ts).toFixed(2)},${y(p.value).toFixed(2)}`)
            .join(" ")}
          data-samples={segment.length}
          fill="none"
          stroke={graph.color}
          strokeWidth={segment.length > 1 ? 2 : 5}
          vectorEffect="non-scaling-stroke"
          strokeLinejoin="round"
          strokeLinecap="round"
        />
      ))}
    </svg>
  );
}

/**
 * CPU, memory and network of the selected container over the last samples.
 * Everything is placed by time: lines, gaps and event marks. A click, or Enter
 * after choosing a time with the arrow keys, opens the logs at that time.
 */
export function TimelineStrip({ samples, events = [], sampledByHost, onPick }: TimelineStripProps) {
  const usable = useMemo(() => samples.filter((s) => Number.isFinite(Date.parse(s.timestamp))), [samples]);
  const times = useMemo(() => usable.map((s) => Date.parse(s.timestamp)), [usable]);
  const graphs = useMemo(() => buildGraphs(usable), [usable]);
  const [activeTime, setActiveTime] = useState<number | null>(null);
  const [spoken, setSpoken] = useState("");

  if (!usable.some((s) => !s.stopped)) {
    return (
      <div className="flex h-32 items-center justify-center bg-card/50 text-sm text-muted-foreground" data-testid="timeline-strip">
        Waiting for the first values
      </div>
    );
  }

  const marks = events.map((event) => ({ ...event, time: Date.parse(event.ts) }));
  const { start, end } = timelineSpan(times, marks.map((m) => m.time));
  const x = (ts: number) => ((ts - start) / (end - start)) * 100;
  const last = times.length - 1;
  const found = activeTime === null ? -1 : times.indexOf(activeTime);
  const active = found === -1 ? null : found;

  const nearest = (event: MouseEvent<HTMLElement>): number => {
    const box = event.currentTarget.getBoundingClientRect();
    const at = start + ((event.clientX - box.left) / box.width) * (end - start);
    return times.reduce((best, ts, i) => (Math.abs(ts - at) < Math.abs(times[best] - at) ? i : best), 0);
  };
  const text = (graph: Graph, index: number) => {
    const value = graph.values[index];
    return value === null ? "—" : graph.format(value);
  };
  const onKeyDown = (event: KeyboardEvent, graph: Graph) => {
    const from = active ?? last;
    const to = { ArrowLeft: from - 1, ArrowRight: from + 1, Home: 0, End: last }[event.key];
    if (to === undefined) return;
    event.preventDefault();
    const index = Math.max(0, Math.min(last, to));
    setActiveTime(times[index]);
    setSpoken(`${clock(times[index])}, ${text(graph, index)}`);
  };

  return (
    <div className="h-32 bg-card/50" data-testid="timeline-strip">
      <div className="grid h-full grid-cols-3 divide-x">
        {graphs.map((graph) => {
          const index = active ?? last;
          const top = `max ${graph.format(graph.max).replace(".0", "")}`;
          const plot = (
            <>
              <span className="absolute inset-x-0 top-0 border-t border-dashed border-border" />
              <Lines graph={graph} samples={usable} times={times} maxStepMs={gapLimit(times, sampledByHost)} x={x} />
              {marks
                .filter((mark) => mark.time >= start && mark.time <= end)
                .map((mark, i) => (
                  <span
                    key={`${mark.ts}-${i}`}
                    className="absolute inset-y-0 w-px bg-muted-foreground/50"
                    style={{ left: `${x(mark.time)}%` }}
                    title={`${clock(mark.time)} ${mark.label}`}
                    data-testid="timeline-mark"
                    data-time={mark.time}
                  >
                    <span className="absolute bottom-0 left-1/2 -translate-x-1/2 rounded-full bg-card">
                      <EventIcon type={mark.type} tone={mark.tone} />
                    </span>
                  </span>
                ))}
              {active !== null && (
                <span
                  className="pointer-events-none absolute inset-y-0 w-px bg-foreground/60"
                  style={{ left: `${x(times[active])}%` }}
                />
              )}
              <span className="pointer-events-none absolute left-0 top-0.5 rounded-sm bg-card/80 px-0.5 font-mono text-[10px] leading-3 text-muted-foreground">
                {active === null ? top : clock(times[active])}
              </span>
            </>
          );
          const shared = {
            className: "relative mt-1.5 block w-full min-h-0 flex-1 rounded-sm text-left",
            onMouseMove: (event: MouseEvent<HTMLElement>) => setActiveTime(times[nearest(event)]),
            onMouseLeave: () => setActiveTime(null),
            "data-testid": `timeline-${graph.metric}`,
            "data-start": start,
            "data-end": end,
          };
          return (
            <div key={graph.metric} className="flex min-w-0 flex-col p-2">
              <div className="flex h-4 items-center gap-1.5 text-xs">
                <span className="hidden sm:inline" aria-hidden="true">{graph.icon}</span>
                <span className="text-muted-foreground">
                  <span className="sm:hidden">{graph.shortTitle}</span>
                  <span className="hidden sm:inline">{graph.title}</span>
                </span>
                <span className="ml-auto truncate font-mono tabular-nums" data-testid={`timeline-value-${graph.metric}`}>
                  {text(graph, index)}
                </span>
              </div>
              {onPick ? (
                <button
                  type="button"
                  {...shared}
                  className={`${shared.className} cursor-crosshair hover:bg-accent/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring`}
                  aria-label={`${graph.title} ${text(graph, index)} at ${clock(times[index])}, ${top}. Open the logs at this time. The arrow keys choose another time.`}
                  onKeyDown={(event) => onKeyDown(event, graph)}
                  onBlur={() => setActiveTime(null)}
                  onClick={(event) => {
                    // detail 0 is a click from the keyboard: it has no position.
                    const picked = event.detail === 0 ? index : nearest(event);
                    onPick(usable[picked].timestamp, graph.metric);
                  }}
                >
                  {plot}
                </button>
              ) : (
                <div
                  {...shared}
                  role="img"
                  aria-label={`${graph.title}: ${text(graph, last)} at ${clock(times[last])}, ${top}`}
                >
                  {plot}
                </div>
              )}
            </div>
          );
        })}
      </div>
      <span className="sr-only" aria-live="polite">{spoken}</span>
    </div>
  );
}
