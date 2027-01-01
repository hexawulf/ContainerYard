import { useCallback, useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Play, Pause, Download, Copy } from "lucide-react";
import { LogView } from "@/components/LogView";
import { useLogStream } from "@/hooks/useLogStream";
import { API_BASE, apiFetchRaw } from "@/lib/api";
import { errorMessage } from "@/lib/errors";
import { hostLogReasonMessage } from "@/lib/hostLogErrors";

/**
 * Host log viewer (B3/F3): the host logs page renders through the same
 * LogView core as the container log drawer. The old LogsViewer component is
 * gone; snapshot fetch and live follow (same endpoint, ?follow=1) live here.
 *
 * Live follow reconnects with growing backoff and a visible state via
 * useLogStream, resuming without doubled lines.
 */

interface HostLogViewProps {
  /** Full API path without query params, e.g. /api/hosts/local/logs/syslog. */
  endpoint: string;
  /** File name used for the download. */
  downloadName: string;
}

export function HostLogView({ endpoint, downloadName }: HostLogViewProps) {
  const [lines, setLines] = useState<string[]>([]);
  const [follow, setFollow] = useState(false);
  const [tail, setTail] = useState(500);
  const [grep, setGrep] = useState("");
  const [debouncedGrep, setDebouncedGrep] = useState("");
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [truncated, setTruncated] = useState(false);
  const [redactedCount, setRedactedCount] = useState(0);

  useEffect(() => {
    const timer = setTimeout(() => setDebouncedGrep(grep), 300);
    return () => clearTimeout(timer);
  }, [grep]);

  const fetchSnapshot = useCallback(async () => {
    setIsLoading(true);
    setError(null);
    setTruncated(false);
    setRedactedCount(0);
    try {
      const params = new URLSearchParams({ tail: String(tail) });
      if (debouncedGrep) params.set("grep", debouncedGrep);
      const response = await apiFetchRaw(`${endpoint}?${params}`, { credentials: "include" });

      const contentType = response.headers.get("content-type") || "";
      if (contentType.includes("application/json")) {
        const data = await response.json();
        if (!data.available) {
          const reason = data.reason as string | undefined;
          if (reason === "not_found") throw new Error(`Log file not found: ${data.details?.path || "unknown path"}`);
          if (reason === "permission")
            throw new Error(`Permission denied to read log file: ${data.details?.path || "unknown path"}`);
          if (reason === "empty") throw new Error(`Log file is empty: ${data.details?.path || "unknown path"}`);
          if (reason === "container_missing")
            throw new Error(`Container not found: ${data.details?.containerName || "unknown"}`);
          if (reason === "exec_error") throw new Error(`Execution error: ${data.details?.stderr || "unknown error"}`);
          throw new Error(hostLogReasonMessage(reason, data.message));
        }
        throw new Error(data.message || "Logs not available for this host");
      }
      if (!response.ok) {
        throw new Error(`HTTP ${response.status}`);
      }

      const isTruncated = response.headers.get("x-cy-log-truncated") === "true";
      const redactedRaw = response.headers.get("x-cy-log-redacted");
      const parsedRedacted = redactedRaw ? parseInt(redactedRaw, 10) : 0;
      setTruncated(isTruncated);
      setRedactedCount(Number.isFinite(parsedRedacted) && parsedRedacted > 0 ? parsedRedacted : 0);

      const content = await response.text();
      setLines(content.split("\n").filter((line: string) => line.length > 0));
    } catch (err: unknown) {
      setError(errorMessage(err) ?? "Failed to load logs");
      setLines([]);
    } finally {
      setIsLoading(false);
    }
  }, [endpoint, tail, debouncedGrep]);

  const streamUrl = follow
    ? `${endpoint}?follow=1&tail=${tail}${debouncedGrep ? `&grep=${encodeURIComponent(debouncedGrep)}` : ""}`
    : null;

  const stream = useLogStream({
    url: streamUrl,
    active: follow,
    sessionProbeUrl: `${API_BASE}/auth/me`,
    onGapMessage: "--- [some log lines skipped between polls] ---",
  });

  useEffect(() => {
    if (!follow) {
      void fetchSnapshot();
    }
  }, [follow, fetchSnapshot]);

  const displayLines = follow ? stream.lines : lines;

  const handleCopy = () => {
    void navigator.clipboard.writeText(displayLines.join("\n"));
  };

  const handleDownload = () => {
    const blob = new Blob([displayLines.join("\n")], { type: "text/plain" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${downloadName}-${Date.now()}.txt`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  };

  return (
    <div className="relative flex flex-col h-full min-h-0">
      <div className="p-3 border-b bg-card flex items-center gap-2 flex-wrap shrink-0">
        <Button
          variant={follow ? "default" : "secondary"}
          size="sm"
          onClick={() => setFollow((f) => !f)}
          className="gap-2"
        >
          {follow ? <Pause className="h-3 w-3" /> : <Play className="h-3 w-3" />}
          {follow ? "Live" : "Paused"}
        </Button>

        <Input
          placeholder="Filter logs..."
          aria-label="Filter host logs"
          value={grep}
          onChange={(e) => setGrep(e.target.value)}
          className="h-8 w-40 text-xs"
        />

        <Select value={String(tail)} onValueChange={(v) => setTail(Number(v))} disabled={follow}>
          <SelectTrigger className="h-8 w-[7.5rem] text-xs" aria-label="Tail lines">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="100">100 lines</SelectItem>
            <SelectItem value="500">500 lines</SelectItem>
            <SelectItem value="1000">1000 lines</SelectItem>
            <SelectItem value="5000">5000 lines</SelectItem>
          </SelectContent>
        </Select>

        {follow && stream.state === "reconnecting" && stream.reconnectInMs !== null && (
          <Badge variant="outline" className="text-status-warning border-status-warning/40" data-testid="stream-state">
            Reconnecting in {Math.ceil(stream.reconnectInMs / 1000)}s…
          </Badge>
        )}
        {follow && stream.state === "ended" && (
          <Badge variant="outline" className="text-status-danger border-status-danger/40" data-testid="stream-state">
            Session ended — log in again
          </Badge>
        )}

        <div className="ml-auto flex items-center gap-2">
          <Button variant="outline" size="sm" onClick={handleCopy} disabled={displayLines.length === 0}>
            <Copy className="h-3 w-3 mr-2" />
            Copy
          </Button>
          <Button variant="outline" size="sm" onClick={handleDownload} disabled={displayLines.length === 0}>
            <Download className="h-3 w-3 mr-2" />
            Download
          </Button>
        </div>
      </div>

      {truncated && (
        <Badge variant="destructive" className="self-start m-2 shrink-0">
          Truncated
        </Badge>
      )}
      {redactedCount > 0 && (
        <Badge variant="secondary" className="self-start m-2 shrink-0">
          {redactedCount} lines redacted
        </Badge>
      )}

      <div className="flex-1 min-h-0">
        {error && !follow ? (
          <div className="text-sm text-destructive p-4">{error}</div>
        ) : isLoading && !follow ? (
          <div className="text-sm text-muted-foreground p-4">Loading logs…</div>
        ) : displayLines.length === 0 ? (
          <div className="text-xs font-mono p-4 text-muted-foreground italic">
            {follow ? "Waiting for live log lines…" : "(empty)"}
          </div>
        ) : (
          <LogView lines={displayLines} follow={follow} scrollTestId="host-logs-scroll" />
        )}
      </div>
    </div>
  );
}
