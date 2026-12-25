import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import type { EventsStreamState, HostEventItem } from "@/hooks/useHostEvents";
import { useIsPhone } from "@/hooks/useIsPhone";
import { eventLabel, eventTone, type EventTone } from "@/lib/eventKind";

/**
 * B4/F2: the recent-events list in the dashboard overview. Live events arrive
 * through the shared server-side Docker events stream (useHostEvents); when
 * the stream is not live the dashboard polls again, and this list refetches
 * when the stream is back.
 */

const TONE_BADGE: Record<EventTone, string> = {
  running: "border-status-running/40 text-status-running",
  danger: "border-status-danger/40 text-status-danger",
  warning: "border-status-warning/40 text-status-warning",
  muted: "border-border text-muted-foreground",
};

function timeLabel(iso: string): string {
  const d = new Date(iso);
  return d.toLocaleTimeString("en-US", { hour12: false, hour: "2-digit", minute: "2-digit", second: "2-digit" });
}

interface EventsCardProps {
  events: HostEventItem[];
  state: EventsStreamState;
}

export function EventsCard({ events, state }: EventsCardProps) {
  // B4: on phone the card shows fewer rows so the page stays inside its
  // 2000px budget (the full list is one scroll away on desktop).
  const isPhone = useIsPhone();
  const maxRows = isPhone ? 3 : 12;
  return (
    <Card className="min-w-0 lg:col-span-3" data-testid="events-card">
      <CardHeader className="pb-2 pt-3 sm:pb-3 sm:pt-4">
        <div className="flex items-center justify-between gap-2">
          <CardTitle className="text-base sm:text-lg">Recent events</CardTitle>
          {state !== "live" && state !== "idle" && (
            <span
              className="flex items-center gap-1.5"
              data-testid="events-stream-state"
              title={state === "connecting" ? "connecting…" : state === "reconnecting" ? "reconnecting…" : state === "ended" ? "session ended" : "polling"}
            >
              {/* B4: a fixed-size dot on phone — a text label here changes the
                  header height at 390px when the stream state changes, which
                  breaks the page-height stability rule. */}
              <span
                className={`h-2 w-2 shrink-0 rounded-full ${
                  state === "ended" || state === "unsupported" ? "bg-muted-foreground" : "bg-status-warning"
                }`}
                aria-hidden
              />
              <span className="hidden text-xs text-muted-foreground sm:inline">
                {state === "connecting" && "connecting…"}
                {state === "reconnecting" && "reconnecting…"}
                {state === "ended" && "session ended"}
                {state === "unsupported" && "polling"}
              </span>
            </span>
          )}
        </div>
      </CardHeader>
      <CardContent>
        {/* B4: fixed height on phone so live events prepending rows cannot
            change the page height (390px scrollHeight stability rule). */}
        <div className="h-[5.25rem] overflow-hidden sm:h-auto sm:overflow-visible">
        {events.length === 0 ? (
          <p className="text-sm text-muted-foreground" data-testid="events-empty">
            No container events yet. Start, stop or restart a container to see it here.
          </p>
        ) : (
          <ul className="space-y-1.5" data-testid="events-list">
            {events.slice(0, maxRows).map((event, idx) => {
              const tone = eventTone(event.action);
              return (
                <li
                  key={event.id !== 0 ? event.id : `${event.createdAt}-${idx}`}
                  className="flex items-center gap-2 text-sm"
                  data-testid="event-row"
                >
                  <span className="w-16 shrink-0 font-mono text-xs text-muted-foreground">
                    {timeLabel(event.createdAt)}
                  </span>
                  <Badge variant="outline" className={`shrink-0 text-xs ${TONE_BADGE[tone]}`}>
                    {event.action.startsWith("health_status")
                      ? event.action.replace("health_status:", "health ")
                      : event.action}
                  </Badge>
                  <span className="min-w-0 flex-1 truncate text-xs" title={eventLabel(event)}>
                    {event.containerName ?? event.containerId.slice(0, 12)}
                  </span>
                </li>
              );
            })}
          </ul>
        )}
        </div>
      </CardContent>
    </Card>
  );
}
