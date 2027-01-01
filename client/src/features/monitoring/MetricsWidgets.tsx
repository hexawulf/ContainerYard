import { useQuery } from "@tanstack/react-query";
import { Card } from "@/components/ui/card";
import { getQueryFn } from "@/lib/queryClient";
import { Activity, Boxes, HardDrive, type LucideIcon } from "lucide-react";
import { cn, formatBytes } from "@/lib/utils";
import type { ContainerSummary } from "@shared/monitoring";

interface MetricsWidgetsProps {
  hostId: string;
  /** All containers on the selected host, for the running/total and health sublines. */
  containers: ContainerSummary[];
  hostName?: string;
}

interface HostSummaryData {
  totalCpu: number;
  memUsed: number;
  topCpu: Array<{ name: string; cpuPct: number }>;
  topMem: Array<{ name: string; memBytes: number }>;
  containers: number;
}

/** A grey bar in place of a number: the line keeps its height, so nothing moves when the number arrives. */
const LOADING_BAR = "animate-pulse rounded bg-muted";
const NBSP = "\u00a0";

function SummaryCard({
  icon: Icon,
  label,
  value,
  sub,
  loading,
}: {
  icon: LucideIcon;
  label: string;
  value: string;
  sub: string;
  loading: boolean;
}) {
  return (
    <Card className="min-w-0 px-4 py-3">
      <div className="flex items-center gap-1.5 text-muted-foreground">
        <Icon className="h-3.5 w-3.5 shrink-0" aria-hidden />
        <span className="text-xs font-medium truncate">{label}</span>
      </div>
      <div
        className={cn("mt-1 text-2xl font-semibold tabular-nums truncate", loading && `w-24 ${LOADING_BAR}`)}
        title={loading ? undefined : value}
      >
        {loading ? NBSP : value}
      </div>
      <div
        className={cn("mt-0.5 text-xs text-muted-foreground truncate", loading && `w-32 ${LOADING_BAR}`)}
        title={loading ? undefined : sub}
      >
        {loading ? NBSP : sub}
      </div>
    </Card>
  );
}

/** Compact phone tile: label over one clear number (direction B phone). */
function SummaryTile({ label, value, loading }: { label: string; value: string; loading: boolean }) {
  return (
    <div className="rounded-lg border border-card-border bg-card p-2 text-center min-w-0">
      <div className="text-[11px] text-muted-foreground truncate">{label}</div>
      <div
        className={cn("text-sm font-semibold tabular-nums truncate", loading && LOADING_BAR)}
        title={loading ? undefined : value}
      >
        {loading ? NBSP : value}
      </div>
    </div>
  );
}

/**
 * The three summary cards (direction B, 7.0): icon + sentence-case label +
 * one clear number + one subline each. The old mixed card types (two ranked
 * lists + a stats panel repeating the same top values) are gone. On phone
 * the same three numbers render as one row of compact tiles so the list
 * stays near the top (B2 phone budget). While the host summary loads (several
 * seconds on a cold start) the same cards show grey bars.
 */
export function MetricsWidgets({ hostId, containers, hostName }: MetricsWidgetsProps) {
  const { data: summaryData, isLoading: summaryLoading } = useQuery<HostSummaryData>({
    queryKey: ["/api/hosts", hostId, "summary"],
    queryFn: getQueryFn<HostSummaryData>({ on401: "throw" }),
    enabled: Boolean(hostId),
    // Same 5s interval as the dashboard's summary query: both observe the
    // same key, so the intervals must agree or the faster one wins.
    refetchInterval: 5000,
    refetchIntervalInBackground: false,
  });

  const running = containers.filter((c) => c.state === "running").length;
  const total = containers.length;
  const unhealthy = containers.filter((c) => c.health === "unhealthy").length;
  const restarting = containers.filter((c) => c.state === "restarting").length;

  const cpuValue = summaryData ? `${summaryData.totalCpu.toFixed(1)}%` : "—";
  const memValue = summaryData ? formatBytes(summaryData.memUsed) : "—";
  const topCpu = summaryData?.topCpu?.[0];
  const topMem = summaryData?.topMem?.[0];
  const cpuSub = topCpu ? `Highest: ${topCpu.name} at ${topCpu.cpuPct.toFixed(1)}%` : "No samples yet";
  const memSub = topMem ? `Highest: ${topMem.name} at ${formatBytes(topMem.memBytes)}` : "No samples yet";
  const runningValue = `${running} of ${total}`;
  const healthParts: string[] = [];
  if (unhealthy > 0) healthParts.push(`${unhealthy} unhealthy`);
  if (restarting > 0) healthParts.push(`${restarting} restarting`);
  const runningSub = `${hostName ?? "host"}${healthParts.length ? ` · ${healthParts.join(", ")}` : ""}`;

  return (
    <>
      {/* Phone: one row of compact tiles (list stays near the top). */}
      <div className="grid grid-cols-3 gap-2 sm:hidden" data-testid="summary-tiles" aria-busy={summaryLoading}>
        <SummaryTile label="CPU" value={cpuValue} loading={summaryLoading} />
        <SummaryTile label="Memory" value={memValue} loading={summaryLoading} />
        <SummaryTile label="Running" value={runningValue} loading={summaryLoading} />
      </div>
      {/* sm+: the three direction-B summary cards. From lg they stand on the columns of the dashboard grid. */}
      <div
        className="hidden gap-6 sm:grid sm:grid-cols-3 lg:col-span-3 lg:grid-cols-subgrid"
        data-testid="summary-cards"
        aria-busy={summaryLoading}
      >
        <SummaryCard
          icon={Activity}
          label="Average CPU per container"
          value={cpuValue}
          sub={cpuSub}
          loading={summaryLoading}
        />
        <SummaryCard icon={HardDrive} label="Memory used" value={memValue} sub={memSub} loading={summaryLoading} />
        <SummaryCard
          icon={Boxes}
          label="Containers running"
          value={runningValue}
          sub={runningSub}
          loading={summaryLoading}
        />
      </div>
    </>
  );
}
