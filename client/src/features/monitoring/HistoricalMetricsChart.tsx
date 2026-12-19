import { useQuery, useMutation } from "@tanstack/react-query";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { apiFetch, apiFetchRaw } from "@/lib/api";
import { LineChart, Line, XAxis, YAxis, CartesianGrid, Tooltip, Legend, ResponsiveContainer, AreaChart, Area } from "recharts";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Button } from "@/components/ui/button";
import { FileSpreadsheet, FileJson } from "lucide-react";
import { useState, useMemo } from "react";
import { useToast } from "@/hooks/use-toast";
import {
  buildMetricsExportPath,
  buildMetricsFirstPath,
  buildMetricsHistoryPath,
  emptyHistoryMessage,
  toHistoricalChartPoints,
  type HistoricalMetricsRow,
  type MetricsTimeRange,
} from "./historicalMetricsUtils";

interface HistoricalMetricsProps {
  hostId: string;
  containerId: string;
  containerName: string;
}

export function HistoricalMetricsChart({
  hostId,
  containerId,
  containerName,
}: HistoricalMetricsProps) {
  const [timeRange, setTimeRange] = useState<MetricsTimeRange>("7");
  const [chartType, setChartType] = useState<"line" | "area">("line");
  const [metricView, setMetricView] = useState<"compute" | "io">("compute");
  const { toast } = useToast();

  const { data: metricsData, isLoading, error, refetch } = useQuery<HistoricalMetricsRow[]>({
    queryKey: ["/api/hosts", hostId, "containers", containerId, "metrics", "history", { days: timeRange }],
    queryFn: async () => {
      const res = await apiFetch(buildMetricsHistoryPath(hostId, containerId, timeRange));
      return (await res.json()) as HistoricalMetricsRow[];
    },
    enabled: Boolean(hostId && containerId),
  });

  const chartData = useMemo(
    () => toHistoricalChartPoints(metricsData, timeRange),
    [metricsData, timeRange],
  );

  // B7: an empty chart says WHY it is empty. The server reports historical
  // metrics as unavailable without a database (runtime-config); with a
  // database an empty range asks for the first hourly row ever recorded, so
  // the message can say when data starts.
  const dbAvailable = window.__CY_FEATURES__?.historicalMetrics !== false;
  const isEmpty = !isLoading && !error && chartData.length === 0;
  const firstRowQuery = useQuery<{ firstAggregatedAt: string | null }>({
    queryKey: ["/api/hosts", hostId, "containers", containerId, "metrics", "history", "first"],
    queryFn: async () => {
      const res = await apiFetch(buildMetricsFirstPath(hostId, containerId));
      return (await res.json()) as { firstAggregatedAt: string | null };
    },
    enabled: isEmpty && dbAvailable && Boolean(hostId && containerId),
  });

  const exportMutation = useMutation({
    mutationFn: async (format: "csv" | "json") => {
      // Raw: apiFetch rejects everything that is not JSON, and this can be CSV.
      const response = await apiFetchRaw(
        buildMetricsExportPath(hostId, containerId, timeRange, format),
        { credentials: "include" },
      );

      if (!response.ok) {
        throw new Error(`Failed to export ${format?.toUpperCase() || "DATA"}`);
      }

      const blob = await response.blob();
      const url = window.URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `metrics-${containerName}-${new Date().toISOString().split("T")[0]}.${format}`;
      document.body.appendChild(a);
      a.click();
      window.URL.revokeObjectURL(url);
      document.body.removeChild(a);
    },
    onSuccess: (_, format) => {
      toast({
        title: "Success",
        description: `Exported ${format?.toUpperCase() || "DATA"} successfully`,
      });
    },
    onError: (err, format) => {
      toast({
        title: "Error",
        description: `Failed to export ${format?.toUpperCase() || "DATA"}: ${err.message}`,
        variant: "destructive",
      });
    },
  });

  const hasIoData = useMemo(
    () =>
      chartData.some(
        (point) =>
          point.netRxMB !== null ||
          point.netTxMB !== null ||
          point.blockReadMB !== null ||
          point.blockWriteMB !== null,
      ),
    [chartData],
  );

  if (isLoading) {
    return (
      <Card className="overflow-hidden">
        <CardHeader className="space-y-2 pb-2 pt-3 sm:space-y-2.5 sm:pb-3 sm:pt-4">
          <CardTitle className="text-lg">Historical Metrics</CardTitle>
        </CardHeader>
        <CardContent>
          <div className="h-[300px] flex items-center justify-center">
            <p className="text-sm text-muted-foreground">Loading historical metrics…</p>
          </div>
        </CardContent>
      </Card>
    );
  }

  if (error) {
    return (
      <Card className="overflow-hidden">
        <CardHeader className="space-y-2 pb-2 pt-3 sm:space-y-2.5 sm:pb-3 sm:pt-4">
          <CardTitle className="text-lg">Historical Metrics</CardTitle>
        </CardHeader>
        <CardContent>
          <div className="h-[300px] flex flex-col items-center justify-center gap-3 px-4 text-center">
            <p className="text-sm text-muted-foreground" data-testid="history-error">
              {emptyHistoryMessage({ dbAvailable, error: true })}
            </p>
            <Button variant="outline" size="sm" onClick={() => void refetch()}>
              Try again
            </Button>
          </div>
        </CardContent>
      </Card>
    );
  }

  // Shared by the chart and the empty state: with an empty chart the range
  // selector must stay usable, otherwise older data cannot be reached.
  const timeRangeSelect = (
    <Select value={timeRange} onValueChange={(value) => setTimeRange(value as MetricsTimeRange)}>
      <SelectTrigger className="w-[132px] h-8 text-xs" aria-label="Time range">
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        <SelectItem value="1">Last 24 hours</SelectItem>
        <SelectItem value="7">Last 7 days</SelectItem>
        <SelectItem value="30">Last 30 days</SelectItem>
        <SelectItem value="90">Last 90 days</SelectItem>
      </SelectContent>
    </Select>
  );

  if (chartData.length === 0) {
    return (
      <Card className="overflow-hidden">
        <CardHeader className="space-y-2 pb-2 pt-3 sm:space-y-2.5 sm:pb-3 sm:pt-4">
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <CardTitle className="text-lg">Historical Metrics</CardTitle>
            <div className="flex flex-wrap items-center gap-2">{timeRangeSelect}</div>
          </div>
        </CardHeader>
        <CardContent>
          <div className="h-[300px] flex items-center justify-center px-4 text-center">
            <p className="text-sm text-muted-foreground" data-testid="history-empty">
              {emptyHistoryMessage({
                dbAvailable,
                error: false,
                firstAggregatedAt: dbAvailable ? firstRowQuery.data?.firstAggregatedAt : null,
                firstRowFailed: firstRowQuery.isError,
              })}
            </p>
          </div>
        </CardContent>
      </Card>
    );
  }

  /** The chart for one metric view; rendered only for the active tab. */
  const renderChart = (view: "compute" | "io") => (
          <div className="h-[360px] sm:h-[400px]">
            <ResponsiveContainer width="100%" height="100%">
              <ChartComponent data={chartData}>
                <CartesianGrid strokeDasharray="3 3" stroke="hsl(var(--border))" />
                <XAxis dataKey="time" stroke="hsl(var(--muted-foreground))" fontSize={12} />
                <YAxis
                  stroke="hsl(var(--muted-foreground))"
                  fontSize={12}
                  unit={view === "compute" ? "%" : " MB"}
                />
                <Tooltip
                  labelFormatter={(_label, payload) => {
                    const row = payload?.[0]?.payload as { fullTime?: string } | undefined;
                    return row?.fullTime ?? String(_label ?? "");
                  }}
                  contentStyle={{
                    backgroundColor: "hsl(var(--card))",
                    border: "1px solid hsl(var(--border))",
                    borderRadius: "8px",
                    color: "hsl(var(--foreground))",
                    fontSize: "12px",
                  }}
                />
                <Legend />
                {view === "compute" ? (
                  chartType === "area" ? (
                    <>
                      <Area
                        type="monotone"
                        dataKey="cpuMax"
                        stroke="hsl(var(--status-danger))"
                        fill="hsl(var(--status-danger))"
                        fillOpacity={0.18}
                        isAnimationActive={false}
                        name="CPU Max %"
                      />
                      <Area
                        type="monotone"
                        dataKey="cpuAvg"
                        stroke="hsl(var(--chart-3))"
                        fill="hsl(var(--chart-3))"
                        fillOpacity={0.32}
                        isAnimationActive={false}
                        name="CPU Avg %"
                      />
                      <Area
                        type="monotone"
                        dataKey="memoryMax"
                        stroke="hsl(var(--chart-1))"
                        fill="hsl(var(--chart-1))"
                        fillOpacity={0.18}
                        isAnimationActive={false}
                        name="Memory Max %"
                      />
                      <Area
                        type="monotone"
                        dataKey="memoryAvg"
                        stroke="hsl(var(--chart-5))"
                        fill="hsl(var(--chart-5))"
                        fillOpacity={0.32}
                        isAnimationActive={false}
                        name="Memory Avg %"
                      />
                    </>
                  ) : (
                    <>
                      <Line
                        type="monotone"
                        dataKey="cpuAvg"
                        stroke="hsl(var(--chart-3))"
                        strokeWidth={2}
                        dot={false}
                        isAnimationActive={false}
                        name="CPU Avg %"
                      />
                      <Line
                        type="monotone"
                        dataKey="cpuMax"
                        stroke="hsl(var(--status-danger))"
                        strokeWidth={2}
                        strokeDasharray="5 5"
                        dot={false}
                        isAnimationActive={false}
                        name="CPU Max %"
                      />
                      <Line
                        type="monotone"
                        dataKey="memoryAvg"
                        stroke="hsl(var(--chart-5))"
                        strokeWidth={2}
                        dot={false}
                        isAnimationActive={false}
                        name="Memory Avg %"
                      />
                      <Line
                        type="monotone"
                        dataKey="memoryMax"
                        stroke="hsl(var(--chart-1))"
                        strokeWidth={2}
                        strokeDasharray="5 5"
                        dot={false}
                        isAnimationActive={false}
                        name="Memory Max %"
                      />
                    </>
                  )
                ) : chartType === "area" ? (
                  <>
                    <Area
                      type="monotone"
                      dataKey="netRxMB"
                      stroke="hsl(var(--chart-1))"
                      fill="hsl(var(--chart-1))"
                      fillOpacity={0.25}
                      connectNulls={false}
                      isAnimationActive={false}
                      name="Net RX (MB/h)"
                    />
                    <Area
                      type="monotone"
                      dataKey="netTxMB"
                      stroke="hsl(var(--chart-5))"
                      fill="hsl(var(--chart-5))"
                      fillOpacity={0.22}
                      connectNulls={false}
                      isAnimationActive={false}
                      name="Net TX (MB/h)"
                    />
                    <Area
                      type="monotone"
                      dataKey="blockReadMB"
                      stroke="hsl(var(--chart-2))"
                      fill="hsl(var(--chart-2))"
                      fillOpacity={0.22}
                      connectNulls={false}
                      isAnimationActive={false}
                      name="Disk Read (MB/h)"
                    />
                    <Area
                      type="monotone"
                      dataKey="blockWriteMB"
                      stroke="hsl(var(--chart-3))"
                      fill="hsl(var(--chart-3))"
                      fillOpacity={0.22}
                      connectNulls={false}
                      isAnimationActive={false}
                      name="Disk Write (MB/h)"
                    />
                  </>
                ) : (
                  <>
                    <Line
                      type="monotone"
                      dataKey="netRxMB"
                      stroke="hsl(var(--chart-1))"
                      strokeWidth={2}
                      dot={false}
                      connectNulls={false}
                      isAnimationActive={false}
                      name="Net RX (MB/h)"
                    />
                    <Line
                      type="monotone"
                      dataKey="netTxMB"
                      stroke="hsl(var(--chart-5))"
                      strokeWidth={2}
                      dot={false}
                      connectNulls={false}
                      isAnimationActive={false}
                      name="Net TX (MB/h)"
                    />
                    <Line
                      type="monotone"
                      dataKey="blockReadMB"
                      stroke="hsl(var(--chart-2))"
                      strokeWidth={2}
                      dot={false}
                      connectNulls={false}
                      isAnimationActive={false}
                      name="Disk Read (MB/h)"
                    />
                    <Line
                      type="monotone"
                      dataKey="blockWriteMB"
                      stroke="hsl(var(--chart-3))"
                      strokeWidth={2}
                      dot={false}
                      connectNulls={false}
                      isAnimationActive={false}
                      name="Disk Write (MB/h)"
                    />
                  </>
                )}
              </ChartComponent>
            </ResponsiveContainer>
          </div>
  );

  const ChartComponent = chartType === "line" ? LineChart : AreaChart;

  return (
    <Tabs value={metricView} onValueChange={(v) => setMetricView(v as "compute" | "io")}>
    <Card className="overflow-hidden">
      <CardHeader className="space-y-2 pb-2 pt-3 sm:space-y-2.5 sm:pb-3 sm:pt-4">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <CardTitle className="text-lg truncate" title={`Historical Metrics - ${containerName}`}>
            Historical Metrics - {containerName}
          </CardTitle>
          <div className="flex flex-wrap items-center gap-2">
            <TabsList className="h-8">
              <TabsTrigger value="compute" className="text-xs px-2.5 h-6">
                CPU &amp; Memory
              </TabsTrigger>
              <TabsTrigger value="io" className="text-xs px-2.5 h-6">
                Network &amp; Disk
              </TabsTrigger>
            </TabsList>
            {timeRangeSelect}
            <Select value={chartType} onValueChange={(value) => setChartType(value as "line" | "area")}>
              <SelectTrigger className="w-[116px] h-8 text-xs" aria-label="Chart type">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="line">Line Chart</SelectItem>
                <SelectItem value="area">Area Chart</SelectItem>
              </SelectContent>
            </Select>
            <Button
              variant="outline"
              size="sm"
              className="h-8 text-xs"
              onClick={() => exportMutation.mutate("csv")}
              disabled={exportMutation.isPending}
            >
              <FileSpreadsheet className="h-3.5 w-3.5 mr-1" />
              CSV
            </Button>
            <Button
              variant="outline"
              size="sm"
              className="h-8 text-xs"
              onClick={() => exportMutation.mutate("json")}
              disabled={exportMutation.isPending}
            >
              <FileJson className="h-3.5 w-3.5 mr-1" />
              JSON
            </Button>
          </div>
        </div>
      </CardHeader>
      <CardContent>
        <TabsContent value="compute" forceMount className="mt-0 data-[state=inactive]:hidden">
          {metricView === "compute" && renderChart("compute")}
        </TabsContent>
        <TabsContent value="io" forceMount className="mt-0 data-[state=inactive]:hidden">
          {metricView === "io" &&
            (hasIoData ? (
              renderChart("io")
            ) : (
          <div className="h-[360px] flex items-center justify-center text-center px-4">
            <p className="text-sm text-muted-foreground">
              No Network or Disk I/O delta data recorded for this time window yet.
            </p>
          </div>
            ))}
        </TabsContent>
      </CardContent>
    </Card>
    </Tabs>
  );
}
