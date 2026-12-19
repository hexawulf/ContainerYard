import type { ContainerDetail, ContainerSummary } from "@shared/monitoring";
import { LazyPart } from "@/components/LazyPart";
import {
  loadHistoricalMetricsChart,
  loadInspectModal,
  loadLogsDrawer,
} from "@/features/monitoring/dashboardLazy";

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
  onCloseAutoFocus: (event: Event) => void;
  inspectContainerId: string | null;
  inspectContainer: ContainerSummary | undefined;
  onInspectOpenChange: (open: boolean) => void;
}

/**
 * The dashboard's overlays: the historical metrics chart, the logs drawer
 * (with Log Moment jump state) and the inspect modal. Each lazy part has its
 * own error boundary with "Try again" (C5): a failed chunk never blanks the
 * page or the other overlays.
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
  onCloseAutoFocus,
  inspectContainerId,
  inspectContainer,
  onInspectOpenChange,
}: DashboardOverlaysProps) {
  return (
    <>
      {/* Historical Metrics Section */}
      {showHistoricalMetrics && selectedHostId && selectedContainerId && containerDetail && (
        <div className="mt-6">
          <LazyPart
            load={loadHistoricalMetricsChart}
            label="The history chart"
            fallback={<div className="text-sm text-muted-foreground">Loading chart…</div>}
            props={{
              hostId: selectedHostId,
              containerId: selectedContainerId,
              containerName: containerDetail.name,
            }}
          />
        </div>
      )}

      {logsContainerId && logsContainer && selectedHostId && (
        <LazyPart
          load={loadLogsDrawer}
          label="The log viewer"
          props={{
            open: Boolean(logsContainerId),
            onOpenChange: onLogsOpenChange,
            hostId: selectedHostId,
            containerId: logsContainerId,
            containerName: logsContainer.name,
            initialJumpTimestamp: jumpTimestamp,
            initialJumpMetric: jumpMetric,
            initialGrep: jumpGrep,
            onCloseAutoFocus,
          }}
        />
      )}

      {inspectContainerId && (
        <LazyPart
          load={loadInspectModal}
          label="The inspect dialog"
          props={{
            open: Boolean(inspectContainerId),
            onOpenChange: onInspectOpenChange,
            container: containerDetail?.id === inspectContainerId ? containerDetail : null,
            containerName: inspectContainer?.name,
            isLoading: detailLoading || containerDetail?.id !== inspectContainerId,
            onCloseAutoFocus,
          }}
        />
      )}
    </>
  );
}
