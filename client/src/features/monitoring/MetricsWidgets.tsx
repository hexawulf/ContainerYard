import { useQuery } from "@tanstack/react-query";
import { Card } from "@/components/ui/card";
import { getQueryFn } from "@/lib/queryClient";
import { Activity, Boxes, HardDrive, type LucideIcon } from "lucide-react";
import { Skeleton } from "@/components/ui/skeleton";
import { formatBytes } from "@/lib/utils";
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

function SummaryCard({
  icon: Icon,
  label,
  value,
  sub,
}: {
  icon: LucideIcon;
  label: string;
  value: string;
  sub: string;
}) {
  return (
    <Card className="min-w-0 px-4 py-3">
      <div className="flex items-center gap-1.5 text-muted-foreground">
        <Icon className="h-3.5 w-3.5 shrink-0" aria-hidden />
        <span className="text-xs font-medium truncate">{label}</span>
      </div>
      <div className="mt-1 text-2xl font-semibold tabular-nums truncate" title={value}>{value}</div>
      <div className="mt-0.5 text-xs text-muted-foreground truncate" title={sub}>{sub}</div>
    </Card>
  );
}

/** Compact phone tile: label over one clear number (direction B phone). */
function SummaryTile({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-lg border border-card-border bg-card p-2 text-center min-w-0">
      <div className="text-[11px] text-muted-foreground truncate">{label}</div>
      <div className="text-sm font-semibold tabular-nums truncate" title={value}>{value}</div>
    </div>
  );
}

/**
 * The three summary cards (direction B, 7.0): icon + sentence-case label +
 * one clear number + one subline each. The old mixed card types (two ranked
 * lists + a stats panel repeating the same top values) are gone. On phone
 * the same three numbers render as one row of compact tiles so the list
 * stays near the top (B2 phone budget).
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

  if (summaryLoading) {
    return (
      <div className="grid grid-cols-3 gap-2 sm:gap-4" data-testid="summary-cards">
        {[0, 1, 2].map((i) => (
          <Card key={i} className="px-4 py-3">
            <Skeleton className="h-3 w-20" />
            <Skeleton className="mt-2 h-7 w-24" />
            <Skeleton className="mt-1 h-3 w-32" />
          </Card>
        ))}
      </div>
    );
  }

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
      <div className="grid grid-cols-3 gap-2 sm:hidden" data-testid="summary-tiles">
        <SummaryTile label="CPU" value={cpuValue} />
        <SummaryTile label="Memory" value={memValue} />
        <SummaryTile label="Running" value={runningValue} />
      </div>
      {/* sm+: the three direction-B summary cards. */}
      <div className="hidden sm:grid sm:grid-cols-3 gap-4" data-testid="summary-cards">
        <SummaryCard icon={Activity} label="Average CPU" value={cpuValue} sub={cpuSub} />
        <SummaryCard icon={HardDrive} label="Memory used" value={memValue} sub={memSub} />
        <SummaryCard icon={Boxes} label="Containers running" value={runningValue} sub={runningSub} />
      </div>
    </>
  );
}
