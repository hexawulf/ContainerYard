import type { ContainerDetail, ContainerStats, HostSummary, NormalizedStats } from "@shared/monitoring";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { LazyPart } from "@/components/LazyPart";
import { loadStatsChips } from "@/features/monitoring/dashboardLazy";
import { StatsPanel } from "@/features/monitoring/StatsPanel";
import { EventsCard } from "@/features/monitoring/EventsCard";
import type { EventsStreamState, HostEventItem } from "@/hooks/useHostEvents";

interface DashboardSideColumnProps {
  normalizedHistory: NormalizedStats[];
  detailLoading: boolean;
  host: HostSummary | null;
  containerDetail: ContainerDetail | null | undefined;
  history: ContainerStats[];
  onTimelineClick: (timestamp: string, metric?: "cpu" | "mem" | "net") => void;
  /** B4: recent container events for the events list and the timeline marks. */
  events: HostEventItem[];
  eventsState: EventsStreamState;
}

/** Six empty chips with the line heights of StatsChips, so the page keeps its height when they load. */
function StatsChipsPlaceholder() {
  return (
    <div className="grid grid-cols-3 gap-2" aria-hidden="true">
      {["cpu", "mem", "rx", "tx", "read", "write"].map((chip) => (
        <div key={chip} className="space-y-0.5 rounded-md border bg-muted/20 px-2 py-1.5 sm:px-3 sm:py-2 animate-pulse">
          <div className="text-xs">&nbsp;</div>
          <div className="text-sm">&nbsp;</div>
        </div>
      ))}
    </div>
  );
}

/** Right column of the dashboard: real-time chips, the container detail panel and the events list. */
export function DashboardSideColumn({
  normalizedHistory,
  detailLoading,
  host,
  containerDetail,
  history,
  onTimelineClick,
  events,
  eventsState,
}: DashboardSideColumnProps) {
  return (
    <div className="flex min-w-0 flex-col gap-4 sm:gap-6">
      {normalizedHistory.length > 0 && (
        <Card>
          <CardHeader className="pb-2 pt-3 sm:pb-3 sm:pt-4">
            <CardTitle className="text-base sm:text-lg">Real-time Metrics</CardTitle>
          </CardHeader>
          <CardContent>
            <LazyPart
              load={loadStatsChips}
              label="The real-time metrics"
              fallback={<StatsChipsPlaceholder />}
              props={{ statsHistory: normalizedHistory }}
            />
          </CardContent>
        </Card>
      )}

      {detailLoading ? (
        <Card className="flex-1">
          <CardHeader className="pb-2 pt-3 sm:pb-3 sm:pt-4">
            <CardTitle className="text-base sm:text-lg">Container overview</CardTitle>
          </CardHeader>
          <CardContent className="space-y-4">
            <p className="text-sm text-muted-foreground">Loading container details…</p>
            <Skeleton className="h-6 w-48" />
            <Skeleton className="h-28 w-full" />
            <div className="grid grid-cols-2 gap-4">
              <Skeleton className="h-12 w-full" />
              <Skeleton className="h-12 w-full" />
            </div>
          </CardContent>
        </Card>
      ) : (
        <StatsPanel
          host={host}
          detail={containerDetail ?? null}
          statsHistory={history}
          onTimelineClick={onTimelineClick}
          events={events}
        />
      )}

      <EventsCard events={events} state={eventsState} />
    </div>
  );
}
