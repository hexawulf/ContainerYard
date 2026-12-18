import { lazy } from "react";

/**
 * Code-split declarations for the heavy dashboard components. Kept in one
 * module so the dashboard page and its overlays share the same chunks.
 */
export const StatsChips = lazy(() =>
  import("@/features/monitoring/StatsChips").then((m) => ({ default: m.StatsChips })),
);

export const ContainerTable = lazy(() =>
  import("@/features/monitoring/ContainerTable").then((m) => ({
    default: m.ContainerTable,
  })),
);

export const StackView = lazy(() =>
  import("@/features/monitoring/StackView").then((m) => ({ default: m.StackView })),
);

export const LogsDrawer = lazy(() =>
  import("@/features/monitoring/LogsDrawer").then((m) => ({ default: m.LogsDrawer })),
);

export const InspectModal = lazy(() =>
  import("@/features/monitoring/InspectModal").then((m) => ({ default: m.InspectModal })),
);

export const HistoricalMetricsChart = lazy(() =>
  import("@/features/monitoring/HistoricalMetricsChart").then((m) => ({
    default: m.HistoricalMetricsChart,
  })),
);
