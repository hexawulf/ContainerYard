import { Suspense } from "react";
import type { ContainerDetail, ContainerStats, HostSummary, NormalizedStats } from "@shared/monitoring";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { StatsPanel } from "@/features/monitoring/StatsPanel";
import { StatsChips } from "@/features/monitoring/dashboardLazy";

interface DashboardSideColumnProps {
  normalizedHistory: NormalizedStats[];
  detailLoading: boolean;
  host: HostSummary | null;
  containerDetail: ContainerDetail | null | undefined;
  history: ContainerStats[];
  onTimelineClick: (timestamp: string, metric?: "cpu" | "mem" | "net") => void;
}

/** Right column of the dashboard: real-time chips and the container detail panel. */
export function DashboardSideColumn({
  normalizedHistory,
  detailLoading,
  host,
  containerDetail,
  history,
  onTimelineClick,
}: DashboardSideColumnProps) {
  return (
    <div className="flex min-w-0 flex-col gap-6">
      {normalizedHistory.length > 0 && (
        <Card>
          <CardHeader className="pb-3 pt-4">
            <CardTitle className="text-lg">Real-time Metrics</CardTitle>
          </CardHeader>
          <CardContent>
            <Suspense fallback={<div className="h-24 bg-muted/20 animate-pulse rounded" />}>
              <StatsChips statsHistory={normalizedHistory} />
            </Suspense>
          </CardContent>
        </Card>
      )}

      {detailLoading ? (
        <Card className="flex-1">
          <CardHeader className="pb-3 pt-4">
            <CardTitle className="text-lg">Container overview</CardTitle>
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
        />
      )}
    </div>
  );
}
