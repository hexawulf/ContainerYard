import { Suspense } from "react";
import type { ContainerDetail, ContainerSummary } from "@shared/monitoring";
import { HistoricalMetricsChart, InspectModal, LogsDrawer } from "@/features/monitoring/dashboardLazy";

interface DashboardOverlaysProps {
  showHistoricalMetrics: boolean;
  selectedHostId: string | null;
  selectedContainerId: string | null;
  containerDetail: ContainerDetail | null | undefined;
  detailLoading: boolean;
  logsContainerId: string | null;
  logsContainer: ContainerSummary | undefined;
  jumpTimestamp: string | null;
  jumpMetric: "cpu" | "mem" | "net" | null;
  jumpGrep: string | null;
  onLogsOpenChange: (open: boolean) => void;
  inspectContainerId: string | null;
  inspectContainer: ContainerSummary | undefined;
  onInspectOpenChange: (open: boolean) => void;
}

/**
 * The dashboard's overlays: the historical metrics chart, the logs drawer
 * (with Log Moment jump state) and the inspect modal.
 */
export function DashboardOverlays({
  showHistoricalMetrics,
  selectedHostId,
  selectedContainerId,
  containerDetail,
  detailLoading,
  logsContainerId,
  logsContainer,
  jumpTimestamp,
  jumpMetric,
  jumpGrep,
  onLogsOpenChange,
  inspectContainerId,
  inspectContainer,
  onInspectOpenChange,
}: DashboardOverlaysProps) {
  return (
    <>
      {/* Historical Metrics Section */}
      {showHistoricalMetrics && selectedHostId && selectedContainerId && containerDetail && (
        <div className="mt-6">
          <Suspense fallback={<div className="text-sm text-muted-foreground">Loading chart...</div>}>
            <HistoricalMetricsChart
              hostId={selectedHostId}
              containerId={selectedContainerId}
              containerName={containerDetail.name}
            />
          </Suspense>
        </div>
      )}

      {logsContainerId && logsContainer && selectedHostId && (
        <Suspense>
          <LogsDrawer
            open={Boolean(logsContainerId)}
            onOpenChange={onLogsOpenChange}
            hostId={selectedHostId}
            containerId={logsContainerId}
            containerName={logsContainer.name}
            initialJumpTimestamp={jumpTimestamp}
            initialJumpMetric={jumpMetric}
            initialGrep={jumpGrep}
          />
        </Suspense>
      )}

      {inspectContainerId && (
        <Suspense>
          <InspectModal
            open={Boolean(inspectContainerId)}
            onOpenChange={onInspectOpenChange}
            container={containerDetail?.id === inspectContainerId ? containerDetail : null}
            containerName={inspectContainer?.name}
            isLoading={detailLoading || containerDetail?.id !== inspectContainerId}
          />
        </Suspense>
      )}
    </>
  );
}
