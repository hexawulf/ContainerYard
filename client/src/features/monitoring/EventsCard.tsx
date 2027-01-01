import { useId, useMemo, useState, type ReactNode } from "react";
import { ChevronDown } from "lucide-react";
import { Card } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import type { EventsStreamState, HostEventItem } from "@/hooks/useHostEvents";
import { useIsPhone } from "@/hooks/useIsPhone";
import { groupEvents, type EventRow } from "@/lib/eventGroups";
import { eventLabel, eventTone, type EventTone } from "@/lib/eventKind";

/**
 * B4/F2: the recent events of the host, at the end of the dashboard. Live
 * events arrive through the shared server-side events stream
 * (useHostEvents); when the stream is not live the dashboard polls again, and
 * this list refetches when the stream is back.
 */

const TONE_BADGE: Record<EventTone, string> = {
  running: "border-status-running/40 text-status-running",
  danger: "border-status-danger/40 text-status-danger",
  warning: "border-status-warning/40 text-status-warning",
  muted: "border-border text-muted-foreground",
};

const STREAM_TEXT: Partial<Record<EventsStreamState, string>> = {
  connecting: "connecting…",
  reconnecting: "reconnecting…",
  ended: "session ended",
  unsupported: "polling",
};

/** The time, and the date in front of it when the event is not from today. */
function timeLabel(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "—";
  const time = d.toLocaleTimeString("en-US", { hour12: false, hour: "2-digit", minute: "2-digit", second: "2-digit" });
  if (d.toDateString() === new Date().toDateString()) return time;
  return `${d.toLocaleDateString("en-US", { month: "short", day: "numeric" })} ${time}`;
}

/** The oldest event of a row: when any has a date, it has one. */
const oldestOf = (row: EventRow) => (row.type === "group" ? row.events[row.events.length - 1] : row.event).createdAt;

/** Time, badge and text stand in columns, so that the names are below each other. */
function Row({ time, wide, badge, children }: { time: string; wide: boolean; badge: ReactNode; children: ReactNode }) {
  return (
    <span className="flex items-center gap-2 text-left text-xs">
      <span className={`shrink-0 font-mono tabular-nums text-muted-foreground ${wide ? "w-28" : "w-16"}`}>{time}</span>
      <span className="flex shrink-0 sm:w-24">{badge}</span>
      <span className="flex min-w-0 flex-1 gap-2">{children}</span>
    </span>
  );
}

function RawEvent({ event, wide }: { event: HostEventItem; wide: boolean }) {
  // Anything but a number is no exit code: the server puts a note there when it hides a value.
  const exitCode = /^\d+$/.exec(event.attributes?.exitCode ?? "")?.[0];
  return (
    <li data-testid="event-row">
      <Row
        time={timeLabel(event.createdAt)}
        wide={wide}
        badge={
          <Badge variant="outline" className={`text-xs ${TONE_BADGE[eventTone(event.action)]}`}>
            {event.action.replace("health_status:", "").trim()}
          </Badge>
        }
      >
        <span className="truncate" title={eventLabel(event)}>
          {event.containerName ?? event.containerId.slice(0, 12)}
        </span>
        {event.action === "die" && exitCode && exitCode !== "0" ? (
          <span className="shrink-0 text-status-danger">exit {exitCode}</span>
        ) : null}
      </Row>
    </li>
  );
}

function EventGroup({ row, wide }: { row: Extract<EventRow, { type: "group" }>; wide: boolean }) {
  const [open, setOpen] = useState(false);
  const listId = useId();
  return (
    <li data-testid="event-group">
      <button
        type="button"
        className="group block w-full rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
        aria-expanded={open}
        aria-controls={open ? listId : undefined}
        onClick={() => setOpen(!open)}
      >
        <Row
          time={timeLabel(row.createdAt)}
          wide={wide}
          badge={
            <Badge variant="outline" className={`gap-1 text-xs ${TONE_BADGE.muted}`}>
              {row.events.length} events
              <ChevronDown aria-hidden className={`h-3 w-3 ${open ? "rotate-180" : ""}`} />
            </Badge>
          }
        >
          <span className="truncate group-hover:underline" title={row.title}>
            {row.title}
          </span>
          {/* On phone there is no room for both: the raw events have it. */}
          <span className="hidden truncate text-muted-foreground sm:inline" title={row.detail}>
            {row.detail}
          </span>
        </Row>
      </button>
      {open && (
        <ul id={listId} className="mt-1.5 space-y-1.5 border-l pl-3">
          {row.events.map((event, i) => (
            <RawEvent key={i} event={event} wide={wide} />
          ))}
        </ul>
      )}
    </li>
  );
}

interface EventsCardProps {
  events: HostEventItem[];
  state: EventsStreamState;
  /** The events come from cAdvisor, which knows less than Docker. */
  limited: boolean;
}

export function EventsCard({ events, state, limited }: EventsCardProps) {
  // B4: on phone the card shows fewer rows so the page stays inside its 2000px budget.
  const isPhone = useIsPhone();
  const rows = useMemo(() => groupEvents(events), [events]).slice(0, isPhone ? 3 : 8);
  const wide = rows.some((row) => timeLabel(oldestOf(row)).length > 8);
  const streamText = STREAM_TEXT[state];
  const empty = rows.length === 0;
  const unsupported = state === "unsupported";

  return (
    <Card className="min-w-0 px-4 py-3 lg:col-span-3" data-testid="events-card">
      {/* Without events this is one line. On phone the line below keeps its place, because events can arrive. */}
      <div className="flex flex-wrap items-baseline gap-x-4">
        <h2 className="text-base font-semibold leading-6 tracking-tight sm:text-lg sm:leading-6">Recent events</h2>
        {empty && (
          <p
            className="order-last w-full text-xs text-muted-foreground sm:order-none sm:w-auto"
            data-testid="events-empty"
          >
            {unsupported
              ? "This host does not report container events."
              : state === "idle"
                ? "\u00a0"
                : "No container events yet."}
          </p>
        )}
        {streamText && (
          <span
            className="ml-auto flex items-center gap-1.5 self-center"
            data-testid="events-stream-state"
            title={streamText}
          >
            {/* B4: a fixed-size dot on phone — a text label here changes the header
                height at 390px when the stream state changes, which breaks the
                page-height stability rule. */}
            <span
              className={`h-2 w-2 shrink-0 rounded-full ${state === "ended" || unsupported ? "bg-muted-foreground" : "bg-status-warning"}`}
              aria-hidden
            />
            <span className="hidden text-xs text-muted-foreground sm:inline">{streamText}</span>
          </span>
        )}
      </div>
      {/* A container that crashed is a plain "stop" here, so the card says what is missing. */}
      {limited && !unsupported && (
        <p className="text-xs text-muted-foreground" data-testid="events-limits">
          cAdvisor reports start, stop and out of memory, but no exit codes or health changes.
        </p>
      )}
      {/* B4: fixed height on phone so live events prepending rows cannot change
          the page height (390px scrollHeight stability rule). An open group scrolls. */}
      {empty ? (
        unsupported ? null : (
          <div className="h-[4.75rem] sm:hidden" />
        )
      ) : (
        <ul
          className="mt-2 h-[5.25rem] space-y-1.5 overflow-y-auto sm:h-auto sm:overflow-visible"
          data-testid="events-list"
        >
          {rows.map((row, i) =>
            row.type === "group" ? (
              <EventGroup key={row.key} row={row} wide={wide} />
            ) : (
              <RawEvent
                key={row.event.id !== 0 ? row.event.id : `${row.event.createdAt}-${i}`}
                event={row.event}
                wide={wide}
              />
            ),
          )}
        </ul>
      )}
    </Card>
  );
}
