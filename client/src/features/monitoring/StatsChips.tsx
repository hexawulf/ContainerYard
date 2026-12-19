import { useMemo } from "react";
import { Badge } from "@/components/ui/badge";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import type { NormalizedStats } from "@shared/monitoring";
import { formatBytes } from "@/lib/utils";

interface StatsChipsProps {
  statsHistory: NormalizedStats[];
  className?: string;
}

function formatRate(bytesPerSec: number): string {
  if (bytesPerSec === 0) return "0 B/s";
  const k = 1024;
  const sizes = ["B/s", "KB/s", "MB/s", "GB/s"];
  const i = Math.floor(Math.log(bytesPerSec) / Math.log(k));
  return `${(bytesPerSec / Math.pow(k, i)).toFixed(1)} ${sizes[i]}`;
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
    () => Array.isArray(statsHistory) ? statsHistory.map((s) => s.memPct) : [],
    [statsHistory]
  );

  const netRxData = useMemo(() => {
    const data: number[] = [];
    if (!Array.isArray(statsHistory) || statsHistory.length < 2) return [0];
    
    for (let i = 1; i < statsHistory.length; i++) {
      // a counter reset (container restart) must not produce a negative rate
      const delta = Math.max(0, statsHistory[i].netRx - statsHistory[i - 1].netRx);
      const timeDelta = (new Date(statsHistory[i].ts).getTime() - new Date(statsHistory[i - 1].ts).getTime()) / 1000;
      data.push(timeDelta > 0 ? delta / timeDelta : 0);
    }
    return data.length ? data : [0];
  }, [statsHistory]);

  const netTxData = useMemo(() => {
    const data: number[] = [];
    if (!Array.isArray(statsHistory) || statsHistory.length < 2) return [0];
    
    for (let i = 1; i < statsHistory.length; i++) {
      const delta = Math.max(0, statsHistory[i].netTx - statsHistory[i - 1].netTx);
      const timeDelta = (new Date(statsHistory[i].ts).getTime() - new Date(statsHistory[i - 1].ts).getTime()) / 1000;
      data.push(timeDelta > 0 ? delta / timeDelta : 0);
    }
    return data.length ? data : [0];
  }, [statsHistory]);

  const blkReadData = useMemo(() => {
    const data: number[] = [];
    if (!Array.isArray(statsHistory) || statsHistory.length < 2) return [0];
    
    for (let i = 1; i < statsHistory.length; i++) {
      const delta = Math.max(0, statsHistory[i].blkRead - statsHistory[i - 1].blkRead);
      const timeDelta = (new Date(statsHistory[i].ts).getTime() - new Date(statsHistory[i - 1].ts).getTime()) / 1000;
      data.push(timeDelta > 0 ? delta / timeDelta : 0);
    }
    return data.length ? data : [0];
  }, [statsHistory]);

  const blkWriteData = useMemo(() => {
    const data: number[] = [];
    if (!Array.isArray(statsHistory) || statsHistory.length < 2) return [0];
    
    for (let i = 1; i < statsHistory.length; i++) {
      const delta = Math.max(0, statsHistory[i].blkWrite - statsHistory[i - 1].blkWrite);
      const timeDelta = (new Date(statsHistory[i].ts).getTime() - new Date(statsHistory[i - 1].ts).getTime()) / 1000;
      data.push(timeDelta > 0 ? delta / timeDelta : 0);
    }
    return data.length ? data : [0];
  }, [statsHistory]);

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
        value={`${latestStats.memPct.toFixed(1)}%`}
        data={memData}
        color="hsl(var(--chart-2))"
        tooltip={`${formatBytes(latestStats.memBytes)} used`}
      />
      <StatChip
        label="Net RX"
        value={formatRate(Array.isArray(netRxData) && netRxData.length > 0 ? netRxData[netRxData.length - 1] : 0)}
        data={netRxData}
        color="hsl(var(--chart-3))"
        tooltip="Network receive rate"
      />
      <StatChip
        label="Net TX"
        value={formatRate(Array.isArray(netTxData) && netTxData.length > 0 ? netTxData[netTxData.length - 1] : 0)}
        data={netTxData}
        color="hsl(var(--chart-4))"
        tooltip="Network transmit rate"
      />
      <StatChip
        label="Disk Read"
        value={formatRate(Array.isArray(blkReadData) && blkReadData.length > 0 ? blkReadData[blkReadData.length - 1] : 0)}
        data={blkReadData}
        color="hsl(var(--chart-5))"
        tooltip="Block I/O read rate"
      />
      <StatChip
        label="Disk Write"
        value={formatRate(Array.isArray(blkWriteData) && blkWriteData.length > 0 ? blkWriteData[blkWriteData.length - 1] : 0)}
        data={blkWriteData}
        color="hsl(var(--chart-1))"
        tooltip="Block I/O write rate"
      />
    </div>
  );
}
