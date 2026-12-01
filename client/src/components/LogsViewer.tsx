import { errorMessage } from '@/lib/errors';
import { hostLogReasonMessage } from '@/lib/hostLogErrors';
import { appendLogLines, createLogBatcher, MAX_LOG_BUFFER_LINES, type LogBatcher } from '@/lib/logBuffer';
import { useRef, useEffect, useState, useMemo, useCallback } from 'react';
import { useVirtualizer } from '@tanstack/react-virtual';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { Card } from '@/components/ui/card';
import {
  Play, Pause, Download, Copy,
  Settings, ChevronDown, ExternalLink
} from 'lucide-react';
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";

interface LogsViewerProps {
  endpoint: string;          // full API URL path (without query params)
  title?: string;
  initialFollow?: boolean;
  initialTail?: number;
  initialStdout?: boolean;
  initialStderr?: boolean;
  initialTimestamps?: boolean;
  initialGrep?: string;
  allowDownload?: boolean;
  dozzleUrl?: string;        // If provided, show "Open in Dozzle" button
}

export function LogsViewer({
  endpoint,
  title = "Logs",
  initialFollow = false,
  initialTail = 500,
  initialStdout = true,
  initialStderr = true,
  initialTimestamps = false,
  initialGrep = '',
  allowDownload = false,
  dozzleUrl,
}: LogsViewerProps) {
  const parentRef = useRef<HTMLDivElement>(null);
  const eventSourceRef = useRef<EventSource | null>(null);
  const batcherRef = useRef<LogBatcher | null>(null);

  const [lines, setLines] = useState<string[]>([]);
  const [follow, setFollow] = useState(initialFollow);
  const [tail, setTail] = useState(initialTail);
  const [stdout, setStdout] = useState(initialStdout);
  const [stderr, setStderr] = useState(initialStderr);
  const [timestamps, setTimestamps] = useState(initialTimestamps);
  const [grep, setGrep] = useState(initialGrep);
  const [debouncedGrep, setDebouncedGrep] = useState(initialGrep);
  const [clientFilter, setClientFilter] = useState('');
  const [shouldAutoScroll, setShouldAutoScroll] = useState(true);
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [showSettings, setShowSettings] = useState(false);
  const [truncated, setTruncated] = useState(false);
  const [redactedCount, setRedactedCount] = useState(0);

  useEffect(() => {
    const timer = setTimeout(() => setDebouncedGrep(grep), 300);
    return () => clearTimeout(timer);
  }, [grep]);

  // Build query params
  const buildQueryString = useCallback((includeFollow = false) => {
    const params = new URLSearchParams();
    if (includeFollow) params.set('follow', '1');
    params.set('tail', String(tail));
    if (!stdout) params.set('stdout', '0');
    if (!stderr) params.set('stderr', '0');
    if (timestamps) params.set('timestamps', '1');
    if (debouncedGrep) params.set('grep', debouncedGrep);
    return params.toString();
  }, [tail, stdout, stderr, timestamps, debouncedGrep]);

   // Apply client-side filter
   const filteredLines = useMemo(() => {
     if (!Array.isArray(lines)) return [];
     if (!clientFilter.trim()) return lines;
     const filter = clientFilter.toLowerCase();
     return lines.filter(line => line.toLowerCase().includes(filter));
   }, [lines, clientFilter]);

  const rowVirtualizer = useVirtualizer({
    count: filteredLines.length,
    getScrollElement: () => parentRef.current,
    estimateSize: () => 24,
    overscan: 20,
  });

  // Fetch logs (snapshot mode)
  const fetchLogs = useCallback(async () => {
    setIsLoading(true);
    setError(null);
    setTruncated(false);
    setRedactedCount(0);
    try {
      const url = `${endpoint}?${buildQueryString(false)}`;
      const response = await fetch(url, {
        credentials: 'include',
      });

      if (!response.ok) {
        const errorData = await response.json().catch(() => ({}));
        if (errorData.error === "logs_unsupported") {
          if (errorData.dozzleUrl) {
            throw new Error(`Logs not available - use Dozzle: ${errorData.dozzleUrl}`);
          } else {
            throw new Error(errorData.message || "Logs not available for this host");
          }
        }
        throw new Error(errorData.error || errorData.message || `HTTP ${response.status}`);
      }

      const contentType = response.headers.get('content-type') || '';
      
      // Check if response is JSON (error/unavailable) or text (actual logs)
      if (contentType.includes('application/json')) {
        const data = await response.json();
        
        if (!data.available) {
          let errMsg: string;
          if (data.reason === 'not_found') {
            errMsg = `Log file not found: ${data.details?.path || 'unknown path'}`;
          } else if (data.reason === 'permission') {
            errMsg = `Permission denied to read log file: ${data.details?.path || 'unknown path'}`;
          } else if (data.reason === 'empty') {
            errMsg = `Log file is empty: ${data.details?.path || 'unknown path'}`;
          } else if (data.reason === 'container_missing') {
            errMsg = `Container not found: ${data.details?.containerName || 'unknown'}`;
          } else if (data.reason === 'exec_error') {
            errMsg = `Execution error: ${data.details?.stderr || 'unknown error'}`;
          } else {
            errMsg = hostLogReasonMessage(data.reason, data.message);
          }
          throw new Error(errMsg);
        }
      } else {
        // Plain text response - actual log content
        const isTruncated = response.headers.get('x-cy-log-truncated') === 'true';
        const redactedRaw = response.headers.get('x-cy-log-redacted');
        const parsedRedacted = redactedRaw ? parseInt(redactedRaw, 10) : 0;
        setTruncated(isTruncated);
        setRedactedCount(Number.isFinite(parsedRedacted) && parsedRedacted > 0 ? parsedRedacted : 0);

        const content = await response.text();
        setLines(content.split('\n').filter((line: string) => line.length > 0));
      }
    } catch (err: unknown) {
      setError(errorMessage(err) ?? 'Failed to load logs');
      setLines([]);
    } finally {
      setIsLoading(false);
    }
  }, [endpoint, buildQueryString]);

  // Start SSE streaming
  const startStreaming = useCallback(() => {
    if (eventSourceRef.current) {
      eventSourceRef.current.close();
    }
    if (batcherRef.current) {
      batcherRef.current.dispose();
    }

    // buildQueryString(true) already adds follow=1; don't append it twice.
    const url = `${endpoint}${endpoint.includes('?') ? '&' : '?'}${buildQueryString(!endpoint.includes('/stream'))}`;

    setIsLoading(true);
    setError(null);
    setTruncated(false);
    setRedactedCount(0);
    setLines([]);

    const batcher = createLogBatcher((batch) => {
      setLines((prev) => appendLogLines(prev, batch, MAX_LOG_BUFFER_LINES));
      setIsLoading(false);
    });
    batcherRef.current = batcher;

    const es = new EventSource(url, { withCredentials: true });

    es.addEventListener('line', (e) => {
      batcher.push((e as MessageEvent<string>).data);
    });

    es.addEventListener('gap', () => {
      batcher.push('--- [some log lines skipped between polls] ---');
    });

    es.addEventListener('error', (e: Event) => {
      // Server-sent `event: error` frames are MessageEvents with a JSON body;
      // a dropped connection is a plain Event (handled by onerror below).
      const data = e instanceof MessageEvent ? e.data : undefined;
      let errorData: { message?: string; reason?: string } = {};
      if (typeof data === 'string' && data.length > 0) {
        try {
          errorData = JSON.parse(data) as { message?: string; reason?: string };
        } catch {
          errorData = { message: data };
        }
      }
      setError(
        errorData.reason
          ? hostLogReasonMessage(errorData.reason, errorData.message)
          : (errorData.message || 'Stream error'),
      );
    });

    es.onerror = () => {
      setError('Connection lost');
      setIsLoading(false);
      es.close();
    };

    eventSourceRef.current = es;
  }, [endpoint, buildQueryString]);

  // Stop streaming
  const stopStreaming = () => {
    if (batcherRef.current) {
      batcherRef.current.dispose();
      batcherRef.current = null;
    }
    if (eventSourceRef.current) {
      eventSourceRef.current.close();
      eventSourceRef.current = null;
    }
  };

  // Load logs when settings change
  useEffect(() => {
    if (follow) {
      startStreaming();
    } else {
      stopStreaming();
      fetchLogs();
    }

    return () => stopStreaming();
  }, [follow, fetchLogs, startStreaming]);

   // Auto-scroll
   useEffect(() => {
     if (shouldAutoScroll && follow && Array.isArray(filteredLines) && filteredLines.length > 0) {
       rowVirtualizer.scrollToIndex(filteredLines.length - 1, { align: 'end' });
     }
   }, [filteredLines, shouldAutoScroll, follow, rowVirtualizer]);

  const handleScroll = () => {
    if (!parentRef.current) return;
    const { scrollTop, scrollHeight, clientHeight } = parentRef.current;
    const isAtBottom = Math.abs(scrollHeight - scrollTop - clientHeight) < 50;
    setShouldAutoScroll(isAtBottom);
  };

  const handleToggleFollow = () => {
    setFollow(!follow);
    setShouldAutoScroll(true);
  };

  const handleCopy = () => {
    const text = filteredLines.join('\n');
    navigator.clipboard.writeText(text);
  };

  const handleDownload = () => {
    // TODO: Implement download via /api/logs/download endpoint
    const text = filteredLines.join('\n');
    const blob = new Blob([text], { type: 'text/plain' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `logs-${Date.now()}.txt`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  };

  if (dozzleUrl) {
    return (
      <Card className="p-6 text-center">
        <h3 className="text-lg font-semibold mb-2">{title}</h3>
        <p className="text-sm text-muted-foreground mb-4">
          Logs for this container are available via Dozzle
        </p>
        <Button asChild>
          <a href={dozzleUrl} target="_blank" rel="noopener noreferrer">
            <ExternalLink className="h-4 w-4 mr-2" />
            Open in Dozzle
          </a>
        </Button>
      </Card>
    );
  }

  return (
    <div className="relative flex flex-col h-full">
      {/* Controls Bar */}
      <div className="p-3 border-b bg-card flex items-center gap-2 flex-wrap">
        <h3 className="font-semibold text-sm mr-auto">{title}</h3>

        <Button
          variant={follow ? 'default' : 'secondary'}
          size="sm"
          onClick={handleToggleFollow}
          className="gap-2"
        >
          {follow ? <Pause className="h-3 w-3" /> : <Play className="h-3 w-3" />}
          {follow ? 'Live' : 'Paused'}
        </Button>

        <Button
          variant="outline"
          size="sm"
          onClick={handleCopy}
          disabled={filteredLines.length === 0}
        >
          <Copy className="h-3 w-3 mr-2" />
          Copy
        </Button>

        {allowDownload && (
          <Button
            variant="outline"
            size="sm"
            onClick={handleDownload}
            disabled={!Array.isArray(filteredLines) || filteredLines.length === 0}
          >
            <Download className="h-3 w-3 mr-2" />
            Download
          </Button>
        )}

        <Collapsible open={showSettings} onOpenChange={setShowSettings}>
          <CollapsibleTrigger asChild>
            <Button variant="outline" size="sm">
              <Settings className="h-3 w-3 mr-2" />
              Settings
              <ChevronDown className="h-3 w-3 ml-2" />
            </Button>
          </CollapsibleTrigger>
        </Collapsible>
      </div>

      {/* Settings Panel */}
      <Collapsible open={showSettings} onOpenChange={setShowSettings}>
        <CollapsibleContent>
          <div className="p-4 border-b bg-muted/30 grid grid-cols-1 md:grid-cols-3 gap-4">
            <div className="space-y-2">
              <Label htmlFor="tail">Tail Lines</Label>
              <Input
                id="tail"
                type="number"
                min={1}
                max={5000}
                value={tail}
                onChange={(e) => setTail(parseInt(e.target.value) || 500)}
                className="w-full"
              />
            </div>

            <div className="space-y-2">
              <Label htmlFor="grep">Server Grep Filter</Label>
              <Input
                id="grep"
                placeholder="Search pattern or /regex/i"
                value={grep}
                onChange={(e) => setGrep(e.target.value)}
                className="w-full"
              />
            </div>

            <div className="space-y-2">
              <Label htmlFor="client-filter">Client Filter (fast)</Label>
              <Input
                id="client-filter"
                placeholder="Filter displayed lines"
                value={clientFilter}
                onChange={(e) => setClientFilter(e.target.value)}
                className="w-full"
              />
            </div>

            <div className="flex items-center space-x-2">
              <Switch
                id="stdout"
                checked={stdout}
                onCheckedChange={setStdout}
              />
              <Label htmlFor="stdout">Show stdout</Label>
            </div>

            <div className="flex items-center space-x-2">
              <Switch
                id="stderr"
                checked={stderr}
                onCheckedChange={setStderr}
              />
              <Label htmlFor="stderr">Show stderr</Label>
            </div>

            <div className="flex items-center space-x-2">
              <Switch
                id="timestamps"
                checked={timestamps}
                onCheckedChange={setTimestamps}
              />
              <Label htmlFor="timestamps">Show timestamps</Label>
            </div>
          </div>
        </CollapsibleContent>
      </Collapsible>

      {/* Status Bar */}
      {(isLoading || error) && (
        <div className="px-3 py-2 bg-muted border-b text-xs">
          {isLoading && <span className="text-muted-foreground">Loading...</span>}
          {error && <span className="text-destructive">Error: {error}</span>}
        </div>
      )}

      {/* Log Lines */}
      <div
        ref={parentRef}
        onScroll={handleScroll}
        className="flex-1 overflow-auto bg-background font-mono text-xs"
      >
        <div
          style={{
            height: `${rowVirtualizer.getTotalSize()}px`,
            width: '100%',
            position: 'relative',
          }}
        >
          {rowVirtualizer.getVirtualItems().map((virtualRow) => {
            const line = filteredLines[virtualRow.index];
            return (
              <div
                key={virtualRow.key}
                data-index={virtualRow.index}
                ref={rowVirtualizer.measureElement}
                style={{
                  position: 'absolute',
                  top: 0,
                  left: 0,
                  width: '100%',
                  transform: `translateY(${virtualRow.start}px)`,
                }}
                className="px-3 py-1 hover:bg-accent/30 border-b border-border/50 whitespace-pre-wrap break-all"
              >
                {line}
              </div>
            );
          })}
        </div>
      </div>

      {/* Auto-scroll Indicator */}
       {!shouldAutoScroll && follow && Array.isArray(filteredLines) && filteredLines.length > 0 && (
        <div className="absolute bottom-4 right-4">
          <Button
            variant="default"
            size="sm"
            onClick={() => {
              setShouldAutoScroll(true);
              rowVirtualizer.scrollToIndex(filteredLines.length - 1, { align: 'end' });
            }}
            className="shadow-lg"
          >
            Scroll to bottom
          </Button>
        </div>
      )}

      {/* Line Count */}
      <div className="px-3 py-2 border-t bg-card text-xs text-muted-foreground flex items-center gap-3 flex-wrap">
         <span>
           {Array.isArray(filteredLines) ? filteredLines.length : 0} {Array.isArray(filteredLines) && filteredLines.length === 1 ? 'line' : 'lines'}
           {clientFilter && Array.isArray(filteredLines) && Array.isArray(lines) && filteredLines.length !== lines.length && (
             <span> (filtered from {lines.length})</span>
           )}
         </span>
         {truncated && (
           <span data-testid="logs-truncated">Output truncated by agent cap</span>
         )}
         {redactedCount > 0 && (
           <span data-testid="logs-redacted">
             {redactedCount} {redactedCount === 1 ? 'secret' : 'secrets'} redacted
           </span>
         )}
      </div>
    </div>
  );
}
