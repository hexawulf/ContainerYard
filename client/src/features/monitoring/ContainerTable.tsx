import { useCallback, useEffect, useRef, useState } from "react";
import { StatusPill, containerStatus } from "@/components/StatusPill";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Button } from "@/components/ui/button";
import { FileText, Info } from "lucide-react";
import type { ContainerSummary, ContainerStats, HostSummary } from "@shared/monitoring";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { formatPorts, memoryCell } from "@/lib/utils";
import { ContainerActions } from "./ContainerActions";
import { listRows } from "./listRows";

interface ContainerTableProps {
  containers: ContainerSummary[];
  host: HostSummary | null;
  selectedId: string | null;
  onSelect: (containerId: string) => void;
  statsByContainer: Record<string, ContainerStats | undefined>;
  isLoading?: boolean;
  onLogsClick?: (containerId: string) => void;
  onInspectClick?: (containerId: string) => void;
}

function formatPercent(value?: number) {
  if (value === undefined || Number.isNaN(value)) return "—";
  return `${value.toFixed(1)}%`;
}

/** Meter fill color by utilization threshold (direction B: magnitude at a glance). */
function meterTone(value?: number): string {
  if (value === undefined || Number.isNaN(value)) return "bg-muted-foreground/40";
  if (value >= 80) return "bg-status-danger";
  if (value >= 60) return "bg-status-warning";
  return "bg-status-running";
}

function Meter({ value }: { value?: number }) {
  const pct = value === undefined || Number.isNaN(value) ? 0 : Math.min(100, Math.max(0, value));
  return (
    <span className="mt-1 block h-1 w-12 overflow-hidden rounded-full bg-muted" aria-hidden>
      <span className={`block h-full rounded-full ${meterTone(value)}`} style={{ width: `${pct}%` }} />
    </span>
  );
}

/** Memory in bytes, with a meter for the share of the limit. The share is also a tooltip, for mouse and keyboard. */
function MemoryCell({ name, stats }: { name: string; stats: ContainerStats }) {
  const { value, share } = memoryCell({
    memPct: stats.memoryPercent,
    memBytes: stats.memoryUsage,
    memLimitBytes: stats.memoryLimit,
  });
  const content = (
    <>
      <span className="block text-xs font-mono tabular-nums">{value}</span>
      <Meter value={stats.memoryPercent} />
    </>
  );
  if (!share) return <div className="flex flex-col items-end">{content}</div>;
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          type="button"
          className="ml-auto flex min-w-12 flex-col items-end rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          aria-label={`Memory of ${name}: ${value}, ${share}`}
        >
          {content}
        </button>
      </TooltipTrigger>
      <TooltipContent>
        <p className="text-xs">{share}</p>
      </TooltipContent>
    </Tooltip>
  );
}

/**
 * Row height is fixed (h-14 = 56px on sm+, h-12 = 48px on phone) so the list
 * scroll window is always an exact multiple of it (C4: no half row at the
 * bottom edge): 540px on sm+ = sticky header 36px + 9 rows, 372px on phone =
 * header 36px + 7 rows. Next to a higher inspector it shows more whole rows
 * (.list-window in index.css). The inner scroll also keeps the phone page
 * within its height budget no matter how many containers the host has.
 */

export function ContainerTable({
  containers,
  host,
  selectedId,
  onSelect,
  statsByContainer,
  isLoading,
  onLogsClick,
  onInspectClick,
}: ContainerTableProps) {
  // B7: the window shows 9 rows on a desktop and 7 on a phone, and nothing
  // used to hint that more rows exist below. A quiet hint now says
  // "N of M shown" under the window, with a soft edge on the window's bottom
  // edge; both go away once the list is scrolled to its end. The hint lives
  // OUTSIDE the scroll window, so the window keeps its exact row multiple
  // (C4) and the sticky header is untouched.
  const scrollRef = useRef<HTMLDivElement>(null);
  // cAdvisor sends empty lists for both, which would read as "none".
  const hasNetworkData = host?.provider !== "CADVISOR_ONLY";
  const [hint, setHint] = useState<{ visible: number; total: number } | null>(null);

  const updateHint = useCallback(() => {
    const el = scrollRef.current;
    if (!el || isLoading || containers.length === 0) {
      setHint(null);
      return;
    }
    const rows = el.querySelectorAll("tbody tr");
    if (rows.length === 0) {
      setHint(null);
      return;
    }
    const headH = el.querySelector("thead")?.getBoundingClientRect().height ?? 0;
    const rowH = rows[0].getBoundingClientRect().height;
    if (!rowH) {
      setHint(null);
      return;
    }
    const visible = Math.floor((el.clientHeight - headH) / rowH);
    const atEnd = el.scrollTop + el.clientHeight >= el.scrollHeight - 1;
    if (rows.length <= visible || atEnd) {
      // Keep the previous state object when nothing changed: a scroll event
      // must not re-render the whole table (the row menu's focus race depends
      // on commits staying fast).
      setHint((prev) => (prev === null ? prev : null));
      return;
    }
    setHint((prev) =>
      prev && prev.visible === visible && prev.total === rows.length
        ? prev
        : { visible: Math.min(visible, rows.length), total: rows.length },
    );
  }, [isLoading, containers.length]);

  useEffect(() => {
    const el = scrollRef.current;
    updateHint();
    // The window can change size without a window resize (layout shifts,
    // a test shrinking it), so observe the element itself too.
    const ro = typeof ResizeObserver !== "undefined" && el ? new ResizeObserver(() => updateHint()) : null;
    if (el && ro) ro.observe(el);
    window.addEventListener("resize", updateHint);
    return () => {
      ro?.disconnect();
      window.removeEventListener("resize", updateHint);
    };
  }, [updateHint]);

  return (
    <div className="list-window" style={listRows(containers.length)}>
      <div className="absolute inset-0">
        <div
          ref={scrollRef}
          onScroll={updateHint}
          // Table brings its own overflow box; the header would stick to that one,
          // which never scrolls, instead of to this window.
          className="list-window-scroll overflow-y-auto [&>div]:overflow-visible"
          data-testid="container-list-scroll"
        >
          <Table className="w-full table-fixed">
            <TableHeader>
              <TableRow className="hover:bg-transparent">
                <TableHead className="sticky top-0 z-10 bg-card px-3 h-9 sm:pl-4">Name</TableHead>
                <TableHead className="sticky top-0 z-10 bg-card px-2 h-9 w-[100px] sm:w-[120px]">Status</TableHead>
                {hasNetworkData && (
                  <>
                    <TableHead className="sticky top-0 z-10 bg-card hidden 2xl:table-cell px-2 h-9 w-[140px]">
                      Networks
                    </TableHead>
                    <TableHead className="sticky top-0 z-10 bg-card hidden xl:table-cell px-2 h-9 w-[130px]">
                      Ports
                    </TableHead>
                  </>
                )}
                <TableHead className="sticky top-0 z-10 bg-card hidden sm:table-cell px-2 h-9 w-[76px] text-right">
                  CPU
                </TableHead>
                <TableHead className="sticky top-0 z-10 bg-card hidden sm:table-cell px-2 h-9 w-[76px] text-right">
                  Memory
                </TableHead>
                <TableHead className="sticky top-0 z-10 bg-card px-3 h-9 w-[96px] sm:w-[132px] sm:pr-4 text-right">
                  Actions
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {isLoading ? (
                <TableRow>
                  <TableCell colSpan={7} className="text-center text-sm text-muted-foreground py-8">
                    Loading containers…
                  </TableCell>
                </TableRow>
              ) : null}
              {!isLoading && containers.length === 0 ? (
                <TableRow>
                  <TableCell colSpan={7} className="text-center text-sm text-muted-foreground py-8">
                    No containers match the current filters.
                  </TableCell>
                </TableRow>
              ) : null}
              {containers.map((container) => {
                // The sample of a stopped container is all zeros, which are not values.
                const sample = statsByContainer[container.id];
                const stats = sample?.stopped ? undefined : sample;
                const isSelected = container.id === selectedId;
                const networks =
                  Array.isArray(container.networks) && container.networks.length
                    ? container.networks.map((net) => net.name).join(", ")
                    : "—";
                const ports = formatPorts(container.ports);

                return (
                  <TableRow
                    key={container.id}
                    tabIndex={0}
                    aria-selected={isSelected}
                    className={
                      isSelected
                        ? "h-12 sm:h-14 border-l-2 border-l-primary bg-primary/5 dark:bg-primary/10 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                        : "h-12 sm:h-14 border-l-2 border-l-transparent hover:bg-muted/50 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                    }
                    onClick={() => onSelect(container.id)}
                    onKeyDown={(event) => {
                      if (event.target !== event.currentTarget) return;
                      if (event.key === "Enter" || event.key === " ") {
                        event.preventDefault();
                        onSelect(container.id);
                      }
                    }}
                  >
                    <TableCell className="px-2 py-1 sm:pl-3.5 sm:pr-3">
                      <div className="font-medium text-sm leading-5 truncate" title={container.name}>
                        {container.name}
                      </div>
                      <div className="flex text-xs leading-4 text-muted-foreground" title={container.image}>
                        <span className="truncate">{container.image}</span>
                        <span className="sm:hidden shrink-0 font-mono"> · {formatPercent(stats?.cpuPercent)}</span>
                      </div>
                    </TableCell>
                    <TableCell className="px-1 py-1 sm:px-2 whitespace-nowrap">
                      <StatusPill {...containerStatus(container.state, container.health)} />
                    </TableCell>
                    {hasNetworkData && (
                      <>
                        <TableCell className="hidden 2xl:table-cell px-2 py-1 text-xs text-muted-foreground max-w-[120px] truncate">
                          {networks}
                        </TableCell>
                        <TableCell className="hidden xl:table-cell px-2 py-1 text-xs font-mono text-muted-foreground max-w-[140px] truncate">
                          {ports}
                        </TableCell>
                      </>
                    )}
                    <TableCell className="hidden sm:table-cell px-2 py-1 text-right">
                      <div className="text-xs font-mono tabular-nums">{formatPercent(stats?.cpuPercent)}</div>
                      <div className="flex justify-end">
                        <Meter value={stats?.cpuPercent} />
                      </div>
                    </TableCell>
                    <TableCell className="hidden sm:table-cell px-2 py-1 text-right">
                      {stats ? (
                        <MemoryCell name={container.name} stats={stats} />
                      ) : (
                        <>
                          <div className="text-xs font-mono tabular-nums">—</div>
                          <div className="flex justify-end">
                            <Meter />
                          </div>
                        </>
                      )}
                    </TableCell>
                    <TableCell className="px-2 py-1 sm:pl-3 sm:pr-4 text-right">
                      <div className="flex items-center justify-end gap-0.5">
                        {onLogsClick && (
                          <Button
                            size="icon"
                            variant="ghost"
                            className="h-6 w-6 sm:h-7 sm:w-7"
                            onClick={(event) => {
                              event.stopPropagation();
                              onLogsClick(container.id);
                            }}
                            title="View logs"
                            aria-label={`View logs for ${container.name}`}
                          >
                            <FileText className="h-3.5 w-3.5" />
                          </Button>
                        )}
                        {onInspectClick && (
                          <Button
                            size="icon"
                            variant="ghost"
                            className="h-6 w-6 sm:h-7 sm:w-7"
                            onClick={(event) => {
                              event.stopPropagation();
                              onInspectClick(container.id);
                            }}
                            title="Inspect"
                            aria-label={`Inspect ${container.name}`}
                          >
                            <Info className="h-3.5 w-3.5" />
                          </Button>
                        )}
                        <ContainerActions container={container} host={host} />
                      </div>
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        </div>
        {hint && (
          <div
            aria-hidden="true"
            className="pointer-events-none relative -mt-4 h-4 bg-gradient-to-t from-card to-transparent"
          />
        )}
        {hint && (
          <div
            data-testid="container-list-hint"
            className="border-t border-border/60 px-3 py-1 text-right text-xs text-muted-foreground"
          >
            {hint.visible} of {hint.total} shown
          </div>
        )}
      </div>
    </div>
  );
}
