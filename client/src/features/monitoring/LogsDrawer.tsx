import { useState, useEffect, useMemo, useRef, useCallback } from "react";
import { useQuery } from "@tanstack/react-query";
import { Sheet, SheetContent, SheetHeader, SheetTitle, SheetDescription } from "@/components/ui/sheet";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Badge } from "@/components/ui/badge";
import { Switch } from "@/components/ui/switch";
import { Download, Play, Pause, ExternalLink, Search, Settings } from "lucide-react";
import { API_BASE, ApiError, apiFetch, openOrDownloadApiUrl } from "@/lib/api";
import { useAuth } from "@/components/AuthGate";
import { SavedSearches } from "@/components/SavedSearches";
import { LogBookmarks } from "@/components/LogBookmarks";
import { LogView, type SeverityFilter } from "@/components/LogView";
import { useLogStream } from "@/hooks/useLogStream";
import { useIsPhone } from "@/hooks/useIsPhone";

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
  onCloseAutoFocus?: (event: Event) => void;
}

const GREP_DEBOUNCE_MS = 300;

/**
 * Container log drawer (B3/F3): snapshot + live tail through the shared
 * LogView and the reconnecting useLogStream. One viewer component renders
 * both this drawer and the host logs page; the old inline renderer and
 * LogsViewer are gone.
 *
 * - ANSI colours render as classes, log text is always escaped (lib/ansi.ts).
 * - Severity filter (client-side) and expandable JSON lines (LogView).
 * - Live tail reconnects with growing backoff and a visible state
 *   ("Reconnecting in Ns…", "Session ended"), resuming without doubled lines.
 * - Deep links / log-moment jumps, bookmarks, saved searches, downloads and
 *   keyboard shortcuts (Cmd/Ctrl+F grep, Cmd/Ctrl+L clear) are unchanged.
 * - Below sm the controls collapse behind a Settings toggle (phone budget).
 */
export function LogsDrawer({
  open,
  onOpenChange,
  hostId,
  containerId,
  containerName,
  initialJumpTimestamp,
  initialJumpMetric,
  initialGrep,
  onCloseAutoFocus,
}: LogsDrawerProps) {
  const { user } = useAuth();
  const isAdmin = user?.role === "ADMIN";
  const isPhone = useIsPhone();
  const [grep, setGrep] = useState("");
  const [debouncedGrep, setDebouncedGrep] = useState("");
  const [tail, setTail] = useState("500");
  const [since, setSince] = useState("3600");
  const [stdout, setStdout] = useState(true);
  const [stderr, setStderr] = useState(true);
  const [isLive, setIsLive] = useState(false);
  const [isPaused, setIsPaused] = useState(false);
  const [severityFilter, setSeverityFilter] = useState<SeverityFilter>("all");
  const [showSavedSearches, setShowSavedSearches] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [currentTimestamp, setCurrentTimestamp] = useState<string>();
  const [highlightActive, setHighlightActive] = useState(false);
  const [jumpTimestamp, setJumpTimestamp] = useState<string | null>(null);

  const grepInputRef = useRef<HTMLInputElement>(null);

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
          stream.reset();
        } else {
          setGrep("");
          setDebouncedGrep("");
        }
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- stream.reset is stable; isLive gates the branch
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

  const snapshotUrl = `${API_BASE}/hosts/${encodeURIComponent(hostId)}/containers/${encodeURIComponent(containerId)}/logs`;

  const { data, isLoading, error, refetch } = useQuery<LogsResponse>({
    queryKey: [
      "/api/hosts",
      hostId,
      "containers",
      containerId,
      "logs",
      { tail, since, grep: debouncedGrep, stdout, stderr },
    ],
    queryFn: async () => {
      // Determine if since is a duration (number) or timestamp (ISO)
      const isDuration = /^\d+$/.test(since);
      const sinceParam = isDuration ? (since === "0" ? "" : `${since}s`) : since;

      const params = new URLSearchParams({
        tail,
        since: sinceParam,
        stdout: String(stdout),
        stderr: String(stderr),
        follow: "false",
      });
      if (debouncedGrep) params.set("grep", debouncedGrep);

      let res;
      try {
        res = await apiFetch(`${snapshotUrl}?${params}`, {
          credentials: "include",
        });
      } catch (err) {
        if (err instanceof ApiError) {
          const errorData = await Promise.resolve()
            .then(() => JSON.parse(err.body) as { error?: string; message?: string })
            .catch(() => ({ error: "unknown_error", message: String(err.status) }));
          throw new Error(errorData.message || `Failed to fetch logs: ${err.status}`, { cause: err });
        }
        throw err;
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

  // Live tail through the reconnecting stream hook (B3: backoff + visible
  // state + session-end stop + replay dedupe).
  const streamUrl = useMemo(() => {
    if (!isLive || !open) return null;
    const params = new URLSearchParams({
      stdout: String(stdout),
      stderr: String(stderr),
    });
    if (debouncedGrep) params.set("grep", debouncedGrep);
    return `${snapshotUrl}/stream?${params}`;
  }, [isLive, open, snapshotUrl, stdout, stderr, debouncedGrep]);

  const stream = useLogStream({
    url: streamUrl,
    active: isLive && open,
    paused: isPaused,
    sessionProbeUrl: `${API_BASE}/auth/me`,
  });

  const displayContent = useMemo(() => (isLive ? stream.lines : snapshotLines), [isLive, stream.lines, snapshotLines]);

  useEffect(() => {
    if (!open) {
      setIsLive(false);
      setJumpTimestamp(null);
      setHighlightActive(false);
      setSettingsOpen(false);
    } else {
      // Set current timestamp when drawer opens
      setCurrentTimestamp(new Date().toISOString());
    }
  }, [open]);

  const handleDownload = (format: "log" | "ndjson" = "log") => {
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
    openOrDownloadApiUrl(downloadUrl, { downloadName: `${containerName}-logs-${Date.now()}.${format}` });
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

  const streamStateBadge = () => {
    if (!isLive) return null;
    if (stream.state === "reconnecting" && stream.reconnectInMs !== null) {
      return (
        <Badge variant="outline" className="text-status-warning border-status-warning/40" data-testid="stream-state">
          Reconnecting in {Math.ceil(stream.reconnectInMs / 1000)}s…
        </Badge>
      );
    }
    if (stream.state === "ended") {
      return (
        <Badge variant="outline" className="text-status-danger border-status-danger/40" data-testid="stream-state">
          Session ended — log in again
        </Badge>
      );
    }
    if (stream.state === "live") {
      return (
        <Badge variant="outline" className="text-status-running border-status-running/40" data-testid="stream-state">
          Live · {stream.lines.length} lines
        </Badge>
      );
    }
    return (
      <Badge variant="outline" data-testid="stream-state">
        Connecting…
      </Badge>
    );
  };

  const renderContent = () => {
    if (error && !isLive) {
      return <div className="text-sm text-destructive p-4">Error loading logs: {(error as Error).message}</div>;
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
          <p className="text-sm text-muted-foreground">{data.message}</p>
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
          <p className="text-sm text-muted-foreground">{data.message}</p>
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
        <LogView
          lines={displayContent}
          severityFilter={severityFilter}
          follow={isLive && !isPaused}
          highlightFirstLine={!isLive && Boolean(jumpTimestamp) && highlightActive}
        />
      );
    }

    return <div className="text-sm text-muted-foreground p-4">Unknown logs format</div>;
  };

  const controls = (
    <>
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
              {!/^\d+$/.test(since) && <SelectItem value="custom">Custom moment</SelectItem>}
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

      <div className="flex flex-wrap items-center gap-4">
        <div className="flex items-center gap-2">
          <Switch id="stdout" checked={stdout} onCheckedChange={setStdout} />
          <Label htmlFor="stdout" className="cursor-pointer">
            stdout
          </Label>
        </div>
        <div className="flex items-center gap-2">
          <Switch id="stderr" checked={stderr} onCheckedChange={setStderr} />
          <Label htmlFor="stderr" className="cursor-pointer">
            stderr
          </Label>
        </div>
        <div className="flex items-center gap-2">
          <Label htmlFor="severity" className="cursor-pointer">
            Severity
          </Label>
          <Select value={severityFilter} onValueChange={(v) => setSeverityFilter(v as SeverityFilter)}>
            <SelectTrigger id="severity" className="w-[7.5rem] h-8 text-xs" aria-label="Filter by severity">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All</SelectItem>
              <SelectItem value="fatal">Fatal+</SelectItem>
              <SelectItem value="error">Error+</SelectItem>
              <SelectItem value="warn">Warn+</SelectItem>
              <SelectItem value="info">Info+</SelectItem>
              <SelectItem value="debug">Debug+</SelectItem>
            </SelectContent>
          </Select>
        </div>
      </div>
    </>
  );

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent
        side="right"
        className="flex flex-col w-full sm:max-w-3xl overflow-hidden"
        onCloseAutoFocus={onCloseAutoFocus}
      >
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

          {/* Phone: controls collapse behind a Settings toggle (B3 phone budget). */}
          {isPhone ? (
            <div className="shrink-0">
              <Button
                variant="outline"
                size="sm"
                className="w-full gap-2"
                aria-expanded={settingsOpen}
                data-testid="button-log-settings"
                onClick={() => setSettingsOpen((o) => !o)}
              >
                <Settings className="h-4 w-4" />
                Settings
              </Button>
              {settingsOpen && (
                <div className="mt-2 flex flex-col gap-3" data-testid="log-settings-panel">
                  {controls}
                </div>
              )}
            </div>
          ) : (
            <div className="flex flex-col gap-3 shrink-0">{controls}</div>
          )}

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
              {streamStateBadge()}
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <LogBookmarks
                hostId={hostId}
                containerId={containerId}
                currentTimestamp={currentTimestamp}
                currentFilters={grep}
                onJumpTo={handleJumpToBookmark}
              />
              <Button size="sm" variant="outline" onClick={() => setShowSavedSearches(true)}>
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
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => handleDownload("log")}
                    data-testid="button-download-log"
                  >
                    <Download className="h-4 w-4 mr-1" />
                    .log
                  </Button>
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => handleDownload("ndjson")}
                    data-testid="button-download-ndjson"
                  >
                    <Download className="h-4 w-4 mr-1" />
                    .ndjson
                  </Button>
                </>
              )}
            </div>
          </div>

          {data && data.mode === "docker" && data.truncated && (
            <Badge variant="destructive" className="self-start shrink-0">
              Truncated at 5000 lines
            </Badge>
          )}

          <div className="flex-1 min-h-0 border rounded-lg overflow-hidden bg-muted/20">{renderContent()}</div>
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
