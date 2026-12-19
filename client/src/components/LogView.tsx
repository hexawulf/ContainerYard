import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useVirtualizer } from "@tanstack/react-virtual";
import { ArrowDown, ChevronDown, ChevronRight } from "lucide-react";
import { Button } from "@/components/ui/button";
import { parseAnsiLine, severityOf, severityClass, tryParseJsonLine, SEVERITY_RANK, type LogSeverity } from "@/lib/ansi";

/**
 * The one log view (B3/F3): virtualized rendering of log lines with ANSI
 * colors as classes, severity coloring, a severity filter, expandable JSON
 * lines, auto-scroll and jump-to-bottom. Both the container log drawer and
 * the host logs page render through this component — the two old viewers
 * (LogsDrawer's inline renderer and LogsViewer) are gone.
 *
 * All log text renders as React text nodes: content is escaped by
 * construction, colour comes only from the fixed class map in lib/ansi.ts.
 */

export type SeverityFilter = "all" | LogSeverity;

interface LogViewProps {
  lines: string[];
  /** Filter displayed lines by severity keyword (client-side). */
  severityFilter?: SeverityFilter;
  /** Follow the tail: auto-scroll when new lines arrive and the user is at the bottom. */
  follow?: boolean;
  /** Called when the user scrolls away from / back to the bottom. */
  onAtBottomChange?: (atBottom: boolean) => void;
  className?: string;
  /** Test id for the scroll container (default "logs-scroll-container"). */
  scrollTestId?: string;
  /** Highlight the first line (log-moment jump). */
  highlightFirstLine?: boolean;
}

const BOTTOM_THRESHOLD_PX = 48;

interface RenderLine {
  raw: string;
  severity: LogSeverity | null;
  json: unknown | null;
}

export function LogView({
  lines,
  severityFilter = "all",
  follow = false,
  onAtBottomChange,
  className,
  scrollTestId = "logs-scroll-container",
  highlightFirstLine = false,
}: LogViewProps) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const [atBottom, setAtBottom] = useState(true);
  const [expanded, setExpanded] = useState<Set<number>>(new Set());

  const rendered = useMemo<RenderLine[]>(() => {
    const out: RenderLine[] = [];
    for (const raw of lines) {
      const severity = severityOf(raw);
      if (severityFilter !== "all") {
        if (!severity) continue;
        if (SEVERITY_RANK[severity] > SEVERITY_RANK[severityFilter]) continue;
      }
      out.push({ raw, severity, json: tryParseJsonLine(raw) });
    }
    return out;
  }, [lines, severityFilter]);

  const rowVirtualizer = useVirtualizer({
    count: rendered.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => 22,
    overscan: 20,
  });

  const handleScroll = useCallback(() => {
    const el = scrollRef.current;
    if (!el) return;
    const distance = el.scrollHeight - el.scrollTop - el.clientHeight;
    const next = distance < BOTTOM_THRESHOLD_PX;
    setAtBottom(next);
    onAtBottomChange?.(next);
  }, [onAtBottomChange]);

  // Auto-scroll on new lines when following and at the bottom.
  useEffect(() => {
    if (follow && atBottom && rendered.length > 0) {
      rowVirtualizer.scrollToIndex(rendered.length - 1, { align: "end" });
    }
  }, [rendered.length, follow, atBottom, rowVirtualizer]);

  const scrollToBottom = useCallback(() => {
    setAtBottom(true);
    onAtBottomChange?.(true);
    if (rendered.length > 0) {
      rowVirtualizer.scrollToIndex(rendered.length - 1, { align: "end" });
    }
  }, [rendered.length, rowVirtualizer, onAtBottomChange]);

  const toggleExpanded = useCallback((index: number) => {
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(index)) next.delete(index);
      else next.add(index);
      return next;
    });
  }, []);

  return (
    <div className={`relative h-full w-full ${className ?? ""}`}>
      <div
        ref={scrollRef}
        onScroll={handleScroll}
        data-testid={scrollTestId}
        tabIndex={0}
        className="h-full w-full overflow-auto font-mono text-xs p-3 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
      >
        <div
          style={{ height: `${rowVirtualizer.getTotalSize()}px`, width: "100%", position: "relative" }}
        >
          {rowVirtualizer.getVirtualItems().map((virtualRow) => {
            const item = rendered[virtualRow.index];
            const segments = parseAnsiLine(item.raw);
            const sevClass = severityClass(item.severity);
            const isExpanded = expanded.has(virtualRow.index);
            const isFirst = virtualRow.index === 0 && highlightFirstLine;
            return (
              <div
                key={virtualRow.key}
                data-index={virtualRow.index}
                data-testid="log-line"
                ref={rowVirtualizer.measureElement}
                style={{
                  position: "absolute",
                  top: 0,
                  left: 0,
                  width: "100%",
                  transform: `translateY(${virtualRow.start}px)`,
                }}
                className={`whitespace-pre-wrap break-words py-0.5 px-1 rounded ${
                  isFirst ? "bg-status-warning/20 ring-1 ring-status-warning/50" : ""
                }`}
              >
                <div className="flex items-start gap-1">
                  {item.json !== null && (
                    <button
                      type="button"
                      aria-label={isExpanded ? "Collapse JSON line" : "Expand JSON line"}
                      aria-expanded={isExpanded}
                      className="shrink-0 -m-1.5 inline-flex h-6 w-6 items-center justify-center rounded-sm text-muted-foreground hover:text-foreground"
                      onClick={() => toggleExpanded(virtualRow.index)}
                    >
                      {isExpanded ? <ChevronDown className="h-3 w-3" /> : <ChevronRight className="h-3 w-3" />}
                    </button>
                  )}
                  <span className={`min-w-0 flex-1 ${sevClass ?? ""}`}>
                    {segments.map((seg, i) => (
                      <span key={i} className={seg.className}>
                        {seg.text}
                      </span>
                    ))}
                  </span>
                </div>
                {isExpanded && item.json !== null && (
                  <pre className="mt-1 ml-4 p-2 rounded bg-muted/50 text-[11px] overflow-auto">
                    {JSON.stringify(item.json, null, 2)}
                  </pre>
                )}
              </div>
            );
          })}
        </div>
      </div>

      {follow && !atBottom && rendered.length > 0 && (
        <div className="absolute bottom-3 right-3 z-10">
          <Button
            size="sm"
            variant="default"
            onClick={scrollToBottom}
            className="shadow-md gap-1.5 h-8 text-xs"
            data-testid="button-jump-to-bottom"
          >
            <ArrowDown className="h-3.5 w-3.5" />
            Jump to bottom
          </Button>
        </div>
      )}
    </div>
  );
}
