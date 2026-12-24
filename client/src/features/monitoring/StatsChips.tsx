import { useMemo } from "react";
import { Badge } from "@/components/ui/badge";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import type { NormalizedStats } from "@shared/monitoring";
import { counterRate } from "@shared/rates";
import { formatBytes, formatMemory, formatRate } from "@/lib/utils";

interface StatsChipsProps {
  statsHistory: NormalizedStats[];
  className?: string;
}

interface ChipProps {
  label: string;
  value: string;
  data: number[];
  color: string;
  tooltip?: string;
}

/**
 * Small sparkline as a plain SVG polyline (no chart library): the chip row
 * renders on every dashboard open, so it must not pull in recharts.
 */
function Sparkline({ data, color }: { data: number[]; color: string }) {
  const maxValue = useMemo(() => Math.max(...data, 1), [data]);
  const points = useMemo(() => {
    if (data.length < 2) return "";
    return data
      .map((v, i) => {
        const x = (i / (data.length - 1)) * 64;
        const y = 32 - (Math.max(0, Math.min(v, maxValue)) / maxValue) * 32;
        return `${x.toFixed(1)},${y.toFixed(1)}`;
      })
      .join(" ");
  }, [data, maxValue]);

  return (
    <svg
      width={64}
      height={32}
      viewBox="0 0 64 32"
      className="hidden w-16 h-8 shrink-0 sm:block"
      aria-hidden="true"
    >
      {points && (
        <polyline
          points={points}
          fill="none"
          stroke={color}
          strokeWidth={2}
          strokeLinejoin="round"
          strokeLinecap="round"
        />
      )}
    </svg>
  );
}

function StatChip({ label, value, data, color, tooltip }: ChipProps) {

  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <div className="flex items-center gap-2 px-2 py-1.5 sm:px-3 sm:py-2 rounded-md border bg-card hover:bg-accent/50 transition-colors cursor-help">
          <div className="flex-1 min-w-0 space-y-0.5">
            <div className="text-xs text-muted-foreground truncate">{label}</div>
            <div className="text-sm font-semibold font-mono tabular-nums truncate" title={value}>{value}</div>
          </div>
          <Sparkline data={Array.isArray(data) ? data : []} color={color} />
        </div>
      </TooltipTrigger>
      {tooltip && (
        <TooltipContent>
          <p className="text-xs">{tooltip}</p>
        </TooltipContent>
      )}
    </Tooltip>
  );
}

export function StatsChips({ statsHistory, className }: StatsChipsProps) {
  const latestStats = Array.isArray(statsHistory) && statsHistory.length > 0 ? statsHistory[statsHistory.length - 1] : null;

  const cpuData = useMemo(
    () => Array.isArray(statsHistory) ? statsHistory.map((s) => s.cpuPct) : [],
    [statsHistory]
  );

  const memData = useMemo(
    () => Array.isArray(statsHistory) ? statsHistory.map((s) => (s.memLimitBytes ? s.memPct : s.memBytes)) : [],
    [statsHistory]
  );

  // The first sample has no rate, so there is one value less than samples.
  const rates = (key: "netRx" | "netTx" | "blkRead" | "blkWrite") =>
    (Array.isArray(statsHistory) ? statsHistory : [])
      .slice(1)
      .map((s, i) => counterRate({ ts: statsHistory[i].ts, value: statsHistory[i][key] }, { ts: s.ts, value: s[key] }) ?? 0);
  const netRxData = rates("netRx");
  const netTxData = rates("netTx");
  const blkReadData = rates("blkRead");
  const blkWriteData = rates("blkWrite");

  if (!latestStats) {
    return (
      <div className={className}>
        <Badge variant="secondary">No stats available</Badge>
      </div>
    );
  }

  return (
    <div className={`grid grid-cols-3 gap-2 ${className || ""}`}>
      <StatChip
        label="CPU"
        value={`${latestStats.cpuPct.toFixed(1)}%`}
        data={cpuData}
        color="hsl(var(--chart-1))"
        tooltip="CPU usage percentage (last 30 samples)"
      />
      <StatChip
        label="Memory"
        value={formatMemory(latestStats)}
        data={memData}
        color="hsl(var(--chart-2))"
        tooltip={`${formatBytes(latestStats.memBytes)}${latestStats.memLimitBytes ? ` of ${formatBytes(latestStats.memLimitBytes)}` : ""} used`}
      />
      <StatChip
        label="Net RX"
        value={formatRate(netRxData.at(-1))}
        data={netRxData}
        color="hsl(var(--chart-3))"
        tooltip="Network receive rate"
      />
      <StatChip
        label="Net TX"
        value={formatRate(netTxData.at(-1))}
        data={netTxData}
        color="hsl(var(--chart-4))"
        tooltip="Network transmit rate"
      />
      <StatChip
        label="Disk Read"
        value={formatRate(blkReadData.at(-1))}
        data={blkReadData}
        color="hsl(var(--chart-5))"
        tooltip="Block I/O read rate"
      />
      <StatChip
        label="Disk Write"
        value={formatRate(blkWriteData.at(-1))}
        data={blkWriteData}
        color="hsl(var(--chart-1))"
        tooltip="Block I/O write rate"
      />
    </div>
  );
}
