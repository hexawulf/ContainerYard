import { useState, useEffect, useMemo, useRef, useCallback } from "react";
import { useQuery } from "@tanstack/react-query";
import { useVirtualizer } from "@tanstack/react-virtual";
import {
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
  SheetDescription,
} from "@/components/ui/sheet";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Badge } from "@/components/ui/badge";
import { Switch } from "@/components/ui/switch";
import { ArrowDown, Download, Play, Pause, ExternalLink, Search } from "lucide-react";
import { API_BASE } from "@/lib/api";
import { appendLogLines, createLogBatcher, MAX_LOG_BUFFER_LINES } from "@/lib/logBuffer";
import { useAuth } from "@/components/AuthGate";
import { SavedSearches } from "@/components/SavedSearches";
import { LogBookmarks } from "@/components/LogBookmarks";

type LogsResponse =
  | { mode: "docker"; content: string; truncated: boolean }
  | { mode: "unsupported"; message: string }
  | { mode: "dozzle"; message: string; dozzleUrl: string };

interface LogsDrawerProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  hostId: string;
  containerId: string;
  containerName: string;
  initialJumpTimestamp?: string | null;
  initialJumpMetric?: "cpu" | "mem" | "net" | null;
  initialGrep?: string | null;
}

const GREP_DEBOUNCE_MS = 300;
const BOTTOM_THRESHOLD_PX = 48;

export function LogsDrawer({
  open,
  onOpenChange,
  hostId,
  containerId,
  containerName,
  initialJumpTimestamp,
  initialJumpMetric,
  initialGrep,
}: LogsDrawerProps) {
  const { user } = useAuth();
  const isAdmin = user?.role === "ADMIN";
  const [grep, setGrep] = useState("");
  const [debouncedGrep, setDebouncedGrep] = useState("");
  const [tail, setTail] = useState("500");
  const [since, setSince] = useState("3600");
  const [stdout, setStdout] = useState(true);
  const [stderr, setStderr] = useState(true);
  const [isLive, setIsLive] = useState(false);
  const [isPaused, setIsPaused] = useState(false);
  const [isAtBottom, setIsAtBottom] = useState(true);
  const [liveLines, setLiveLines] = useState<string[]>([]);
  const [showSavedSearches, setShowSavedSearches] = useState(false);
  const [currentTimestamp, setCurrentTimestamp] = useState<string>();
  const [highlightActive, setHighlightActive] = useState(false);
  const [jumpTimestamp, setJumpTimestamp] = useState<string | null>(null);

  const scrollRef = useRef<HTMLDivElement>(null);
  const grepInputRef = useRef<HTMLInputElement>(null);
  const eventSourceRef = useRef<EventSource | null>(null);
  // Read the pause state through a ref so toggling pause doesn't reconnect the stream.
  const isPausedRef = useRef(isPaused);
  useEffect(() => {
    isPausedRef.current = isPaused;
  }, [isPaused]);

  // Debounce server-side grep so typing doesn't trigger per-keystroke requests or SSE reconnects.
  useEffect(() => {
    const timer = setTimeout(() => setDebouncedGrep(grep), GREP_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [grep]);

  // Keyboard shortcuts while LogsDrawer is open: Cmd/Ctrl+F focuses grep, Cmd/Ctrl+L clears logs/grep.
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (!(event.metaKey || event.ctrlKey) || event.altKey) return;
      const key = event.key.toLowerCase();
      if (key === "f") {
        event.preventDefault();
        grepInputRef.current?.focus();
        grepInputRef.current?.select();
      } else if (key === "l") {
        event.preventDefault();
        if (isLive) {
          setLiveLines([]);
        } else {
          setGrep("");
          setDebouncedGrep("");
        }
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, isLive]);

  // Handle initial jump (metric spike or Log Moment deep link)
  useEffect(() => {
    if (open && initialJumpTimestamp) {
      setIsLive(false);
      setSince(initialJumpTimestamp);
      setJumpTimestamp(initialJumpTimestamp);
      if (initialGrep) {
        setGrep(initialGrep);
        setDebouncedGrep(initialGrep);
      }
      setHighlightActive(true);

      // Auto-clear highlight after 5s
      const timer = setTimeout(() => setHighlightActive(false), 5000);
      return () => clearTimeout(timer);
    }
  }, [open, initialJumpTimestamp, initialGrep]);

  const { data, isLoading, error, refetch } = useQuery<LogsResponse>({
    queryKey: ["/api/hosts", hostId, "containers", containerId, "logs", { tail, since, grep: debouncedGrep, stdout, stderr }],
    queryFn: async () => {
      // Determine if since is a duration (number) or timestamp (ISO)
      const isDuration = /^\d+$/.test(since);
      const sinceParam = isDuration
        ? (since === "0" ? "" : `${since}s`)
        : since;

      const params = new URLSearchParams({
        tail,
        since: sinceParam,
        stdout: String(stdout),
        stderr: String(stderr),
        follow: "false",
      });
      if (debouncedGrep) params.set("grep", debouncedGrep);

      const res = await fetch(`${API_BASE}/hosts/${encodeURIComponent(hostId)}/containers/${encodeURIComponent(containerId)}/logs?${params}`, {
        credentials: "include",
      });

      if (!res.ok) {
        const errorData = await res.json().catch(() => ({ error: "unknown_error", message: res.statusText }));
        throw new Error(errorData.message || `Failed to fetch logs: ${res.statusText}`);
      }

      return res.json();
    },
    enabled: open && !isLive,
    refetchOnWindowFocus: false,
  });

  const snapshotLines = useMemo(
    () => (data?.mode === "docker" && data.content ? data.content.split("\n") : []),
    [data],
  );

  const displayContent = useMemo(
    () => (isLive ? liveLines : snapshotLines),
    [isLive, liveLines, snapshotLines],
  );

  const rowVirtualizer = useVirtualizer({
    count: displayContent.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => 22,
    overscan: 20,
  });

  useEffect(() => {
    if (!open) {
      setIsLive(false);
      setLiveLines([]);
      setIsAtBottom(true);
      setJumpTimestamp(null);
      setHighlightActive(false);
    } else {
      // Set current timestamp when drawer opens
      setCurrentTimestamp(new Date().toISOString());
    }
  }, [open]);

  useEffect(() => {
    if (highlightActive && scrollRef.current && data && data.mode === "docker") {
      // Scroll to top of the log area when jumping to a timestamp
      scrollRef.current.scrollTop = 0;
    }
  }, [highlightActive, data]);

  useEffect(() => {
    if (!isLive) {
      if (eventSourceRef.current) {
        eventSourceRef.current.close();
        eventSourceRef.current = null;
      }
      return;
    }

    const params = new URLSearchParams({
      stdout: String(stdout),
      stderr: String(stderr),
    });
    if (debouncedGrep) params.set("grep", debouncedGrep);

    // SSE lives on /logs/stream; /logs only returns a JSON snapshot.
    const url = `${API_BASE}/hosts/${encodeURIComponent(hostId)}/containers/${encodeURIComponent(containerId)}/logs/stream?${params}`;
    setLiveLines([]);
    setIsAtBottom(true);

    const batcher = createLogBatcher((batch) => {
      setLiveLines((prev) => appendLogLines(prev, batch, MAX_LOG_BUFFER_LINES));
    });

    const es = new EventSource(url, { withCredentials: true });

    es.addEventListener("line", (event) => {
      if (!isPausedRef.current) {
        batcher.push((event as MessageEvent<string>).data);
      }
    });

    es.addEventListener("error", (event) => {
      console.error("SSE error:", event);
      setIsLive(false);
    });

    eventSourceRef.current = es;

    return () => {
      batcher.dispose();
      es.close();
    };
  }, [isLive, hostId, containerId, debouncedGrep, stdout, stderr]);

  useEffect(() => {
    if (isLive && !isPaused && isAtBottom && liveLines.length > 0) {
      rowVirtualizer.scrollToIndex(liveLines.length - 1, { align: "end" });
    }
  }, [liveLines.length, isLive, isPaused, isAtBottom, rowVirtualizer]);

  const handleScroll = useCallback(() => {
    const el = scrollRef.current;
    if (!el) return;
    const distanceFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
    setIsAtBottom(distanceFromBottom < BOTTOM_THRESHOLD_PX);
  }, []);

  const scrollToBottom = useCallback(() => {
    setIsAtBottom(true);
    if (displayContent.length > 0) {
      rowVirtualizer.scrollToIndex(displayContent.length - 1, { align: "end" });
    }
  }, [displayContent.length, rowVirtualizer]);

  const handleDownload = (format: "log" | "ndjson" = "log") => {
    // Use server download endpoint for admin users
    const params = new URLSearchParams({
      scope: "container",
      hostId,
      containerId,
      tail: tail,
      since: since,
      format,
    });
    if (grep) params.set("grep", grep);

    const downloadUrl = `${API_BASE}/logs/download?${params}`;

    // Create a temporary anchor element to trigger download
    const a = document.createElement("a");
    a.href = downloadUrl;
    a.download = `${containerName}-logs-${Date.now()}.${format}`;
    a.click();
  };

  const handleApplySearch = (query: string) => {
    setGrep(query);
    setDebouncedGrep(query);
    if (!isLive) {
      refetch();
    }
  };

  const handleJumpToBookmark = (_containerId: string, timestamp: string, filters?: string) => {
    setIsLive(false);
    setSince(timestamp);
    setJumpTimestamp(timestamp);
    setHighlightActive(true);
    if (filters !== undefined) {
      setGrep(filters);
      setDebouncedGrep(filters);
    }
    setTimeout(() => setHighlightActive(false), 5000);
    refetch();
  };

  const renderContent = () => {
    if (error && !isLive) {
      return (
        <div className="text-sm text-destructive p-4">
          Error loading logs: {(error as Error).message}
        </div>
      );
    }

    if (isLoading && !isLive) {
      return <div className="text-sm text-muted-foreground p-4">Loading logs...</div>;
    }

    if (!isLive && !data) {
      return <div className="text-sm text-muted-foreground p-4">No logs available</div>;
    }

    if (!isLive && data?.mode === "dozzle") {
      return (
        <div className="p-4 space-y-3">
          <p className="text-sm text-muted-foreground">
            {data.message}
          </p>
          <Button variant="outline" size="sm" asChild>
            <a href={data.dozzleUrl} target="_blank" rel="noopener noreferrer">
              <ExternalLink className="mr-2 h-4 w-4" />
              Open in Dozzle
            </a>
          </Button>
        </div>
      );
    }

    if (!isLive && data?.mode === "unsupported") {
      return (
        <div className="p-4 space-y-3">
          <p className="text-sm text-muted-foreground">
            {data.message}
          </p>
        </div>
      );
    }

    if (isLive || data?.mode === "docker") {
      if (displayContent.length === 0) {
        return (
          <div className="text-xs font-mono p-4 text-muted-foreground italic">
            {isLive ? "Waiting for live log lines…" : "(empty)"}
          </div>
        );
      }

      return (
        <div className="relative h-full w-full">
          <div
            ref={scrollRef}
            onScroll={handleScroll}
            data-testid="logs-scroll-container"
            className="h-full w-full overflow-auto font-mono text-xs p-3"
          >
            <div
              style={{
                height: `${rowVirtualizer.getTotalSize()}px`,
                width: "100%",
                position: "relative",
              }}
            >
              {rowVirtualizer.getVirtualItems().map((virtualRow) => {
                const line = displayContent[virtualRow.index];
                const isFirstLineOfJump = !isLive && virtualRow.index === 0 && jumpTimestamp;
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
                    className={`whitespace-pre-wrap break-words py-0.5 px-1 rounded transition-colors duration-1000 ${
                      isFirstLineOfJump && highlightActive
                        ? "bg-status-warning/20 ring-1 ring-status-warning/50"
                        : ""
                    }`}
                  >
                    {line}
                  </div>
                );
              })}
            </div>
          </div>

          {isLive && !isAtBottom && (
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

    return <div className="text-sm text-muted-foreground p-4">Unknown logs format</div>;
  };

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent side="right" className="flex flex-col w-full sm:max-w-3xl overflow-hidden">
        <SheetHeader className="shrink-0">
          <SheetTitle>Container Logs</SheetTitle>
          <SheetDescription>{containerName}</SheetDescription>
        </SheetHeader>

        <div className="mt-4 flex flex-1 min-h-0 flex-col gap-3">
          {jumpTimestamp && (
            <div className="bg-status-warning/10 border border-status-warning/30 rounded-md p-2 flex items-center justify-between">
              <div className="text-xs flex items-center gap-2">
                <span className="font-medium text-status-warning">Jumped to moment:</span>
                <code className="text-[10px] bg-status-warning/15 text-foreground px-1 rounded">
                  {new Date(jumpTimestamp).toLocaleString()}
                </code>
                {initialJumpMetric && (
                  <Badge variant="outline" className="text-[9px] uppercase h-4 px-1">
                    {initialJumpMetric} spike
                  </Badge>
                )}
              </div>
              <Button
                variant="ghost"
                size="sm"
                className="h-6 text-[10px] hover:bg-status-warning/15"
                onClick={() => {
                  setSince("3600");
                  setJumpTimestamp(null);
                }}
              >
                Reset Filter
              </Button>
            </div>
          )}

          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-2">
              <Label htmlFor="tail">Tail</Label>
              <Select value={tail} onValueChange={setTail} disabled={isLive}>
                <SelectTrigger id="tail">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="100">100 lines</SelectItem>
                  <SelectItem value="500">500 lines</SelectItem>
                  <SelectItem value="1000">1000 lines</SelectItem>
                  <SelectItem value="5000">5000 lines</SelectItem>
                </SelectContent>
              </Select>
            </div>

            <div className="space-y-2">
              <Label htmlFor="since">Since</Label>
              <Select
                value={/^\d+$/.test(since) ? since : "custom"}
                onValueChange={(val) => {
                  if (val !== "custom") {
                    setSince(val);
                    setJumpTimestamp(null);
                  }
                }}
                disabled={isLive}
              >
                <SelectTrigger id="since">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="3600">Last hour</SelectItem>
                  <SelectItem value="21600">Last 6 hours</SelectItem>
                  <SelectItem value="86400">Last 24 hours</SelectItem>
                  <SelectItem value="0">All time</SelectItem>
                  {!/^\d+$/.test(since) && (
                    <SelectItem value="custom">Custom moment</SelectItem>
                  )}
                </SelectContent>
              </Select>
            </div>
          </div>

          <div className="space-y-2">
            <Label htmlFor="grep">Search (grep)</Label>
            <Input
              ref={grepInputRef}
              id="grep"
              placeholder="Filter logs..."
              value={grep}
              onChange={(e) => setGrep(e.target.value)}
            />
          </div>

          <div className="flex items-center gap-4">
            <div className="flex items-center gap-2">
              <Switch id="stdout" checked={stdout} onCheckedChange={setStdout} />
              <Label htmlFor="stdout" className="cursor-pointer">stdout</Label>
            </div>
            <div className="flex items-center gap-2">
              <Switch id="stderr" checked={stderr} onCheckedChange={setStderr} />
              <Label htmlFor="stderr" className="cursor-pointer">stderr</Label>
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 shrink-0">
            <div className="flex flex-wrap items-center gap-2">
              <Button
                size="sm"
                variant={isLive ? "default" : "outline"}
                onClick={() => {
                  setIsLive(!isLive);
                  setIsPaused(false);
                }}
              >
                {isLive ? "Stop Live" : "Go Live"}
              </Button>
              {isLive && (
                <Button
                  size="sm"
                  variant="outline"
                  aria-label={isPaused ? "Resume live tail" : "Pause live tail"}
                  onClick={() => setIsPaused(!isPaused)}
                >
                  {isPaused ? <Play className="h-4 w-4" /> : <Pause className="h-4 w-4" />}
                </Button>
              )}
              {isLive && <Badge variant="secondary">{liveLines.length} lines</Badge>}
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <LogBookmarks
                hostId={hostId}
                containerId={containerId}
                currentTimestamp={currentTimestamp}
                currentFilters={grep}
                onJumpTo={handleJumpToBookmark}
              />
              <Button
                size="sm"
                variant="outline"
                onClick={() => setShowSavedSearches(true)}
              >
                <Search className="h-4 w-4 mr-1" />
                Saved Searches
              </Button>
              {!isLive && (
                <Button size="sm" variant="outline" onClick={() => refetch()}>
                  Refresh
                </Button>
              )}
              {isAdmin && data && data.mode === "docker" && (
                <>
                  <Button size="sm" variant="outline" onClick={() => handleDownload("log")} data-testid="button-download-log">
                    <Download className="h-4 w-4 mr-1" />
                    .log
                  </Button>
                  <Button size="sm" variant="outline" onClick={() => handleDownload("ndjson")} data-testid="button-download-ndjson">
                    <Download className="h-4 w-4 mr-1" />
                    .ndjson
                  </Button>
                </>
              )}
            </div>
          </div>

          {data && data.mode === "docker" && data.truncated && (
            <Badge variant="destructive" className="self-start shrink-0">Truncated at 5000 lines</Badge>
          )}

          <div className="flex-1 min-h-0 border rounded-lg overflow-hidden bg-muted/20">
            {renderContent()}
          </div>
        </div>
      </SheetContent>

      <SavedSearches
        isOpen={showSavedSearches}
        onClose={() => setShowSavedSearches(false)}
        onApplySearch={handleApplySearch}
        currentQuery={grep}
      />
    </Sheet>
  );
}
