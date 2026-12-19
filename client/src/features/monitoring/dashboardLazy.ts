/**
 * Code-split loaders for the heavy dashboard components. Kept in one module
 * so the dashboard page and its overlays share the same chunks.
 *
 * The factories are stable module-level functions: LazyPart (C5) needs a
 * stable reference so a retry creates exactly one fresh lazy component per
 * attempt.
 */
export const loadStatsChips = () =>
  import("@/features/monitoring/StatsChips").then((m) => ({ default: m.StatsChips }));

export const loadContainerTable = () =>
  import("@/features/monitoring/ContainerTable").then((m) => ({
    default: m.ContainerTable,
  }));

export const loadStackView = () =>
  import("@/features/monitoring/StackView").then((m) => ({ default: m.StackView }));

export const loadLogsDrawer = () =>
  import("@/features/monitoring/LogsDrawer").then((m) => ({ default: m.LogsDrawer }));

export const loadInspectModal = () =>
  import("@/features/monitoring/InspectModal").then((m) => ({ default: m.InspectModal }));

export const loadHistoricalMetricsChart = () =>
  import("@/features/monitoring/HistoricalMetricsChart").then((m) => ({
    default: m.HistoricalMetricsChart,
  }));
