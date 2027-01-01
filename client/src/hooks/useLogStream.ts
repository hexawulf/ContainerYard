import { useCallback, useEffect, useRef, useState } from "react";
import { cutLine } from "@/lib/ansi";
import { appendLogLines, createLogBatcher, createReplayFilter, MAX_LOG_BUFFER_LINES, type LogBatcher } from "@/lib/logBuffer";
import { ApiError, apiFetch, openEventStream } from "@/lib/api";

/**
 * Live log stream with automatic reconnect (B3/F3, fixes D8).
 *
 * - On a dropped connection the hook enters "reconnecting", shows the state
 *   and waits longer after each failure (1s, 2s, 4s, 8s … capped at 30s)
 *   instead of switching the tail off silently.
 * - Before each reconnect it probes the session; a 401/403 means the session
 *   ended, so the hook enters "ended" and stops retrying. No answer at all
 *   (the server is down) is a reason to keep trying.
 * - On reconnect the server sends the end of the log again; that block is
 *   skipped (createReplayFilter) so the tail resumes without doubled lines.
 *   Lines that really repeat are kept.
 * - Everything stops when the consumer unmounts or `active` goes false.
 */

export type StreamState = "idle" | "connecting" | "live" | "reconnecting" | "ended" | "error";

interface UseLogStreamOptions {
  /** Full SSE URL (without credentials; withCredentials is always used). */
  url: string | null;
  /** Whether the stream should be connected. */
  active: boolean;
  /** Pause consuming lines without disconnecting. */
  paused?: boolean;
  /** Session probe URL; a 401/403 answer means the session ended. */
  sessionProbeUrl?: string;
  onGapMessage?: string;
}

const BACKOFF_BASE_MS = 1000;
const BACKOFF_MAX_MS = 30000;
const STABLE_AFTER_MS = 5000;

export function useLogStream({
  url,
  active,
  paused = false,
  sessionProbeUrl,
  onGapMessage,
}: UseLogStreamOptions) {
  const [lines, setLines] = useState<string[]>([]);
  const [state, setState] = useState<StreamState>("idle");
  const [reconnectInMs, setReconnectInMs] = useState<number | null>(null);

  const eventSourceRef = useRef<EventSource | null>(null);
  const batcherRef = useRef<LogBatcher | null>(null);
  const retryTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const countdownTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const stableTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const attemptRef = useRef(0);
  const replayRef = useRef(createReplayFilter());
  const pausedRef = useRef(paused);
  const activeRef = useRef(active);
  const urlRef = useRef(url);
  const disposedRef = useRef(false);

  useEffect(() => {
    pausedRef.current = paused;
  }, [paused]);
  useEffect(() => {
    activeRef.current = active;
  }, [active]);
  useEffect(() => {
    urlRef.current = url;
  }, [url]);

  const clearTimers = useCallback(() => {
    if (retryTimerRef.current) {
      clearTimeout(retryTimerRef.current);
      retryTimerRef.current = null;
    }
    if (countdownTimerRef.current) {
      clearInterval(countdownTimerRef.current);
      countdownTimerRef.current = null;
    }
  }, []);

  const closeSource = useCallback(() => {
    if (eventSourceRef.current) {
      eventSourceRef.current.close();
      eventSourceRef.current = null;
    }
    // Lines still waiting belong to the closed stream, not to the next one.
    batcherRef.current?.dispose();
    batcherRef.current = null;
    if (stableTimerRef.current) clearTimeout(stableTimerRef.current);
    stableTimerRef.current = null;
  }, []);

  const connect = useCallback(() => {
    const currentUrl = urlRef.current;
    if (!currentUrl || !activeRef.current || disposedRef.current) return;

    closeSource();
    setState(attemptRef.current === 0 ? "connecting" : "reconnecting");

    const batcher = createLogBatcher((batch) => {
      setLines((prev) => appendLogLines(prev, batch, MAX_LOG_BUFFER_LINES));
    });
    batcherRef.current = batcher;

    const es = openEventStream(currentUrl, { withCredentials: true });

    es.addEventListener("line", (event) => {
      const line = cutLine((event as MessageEvent<string>).data);
      if (replayRef.current.accept(line) && !pausedRef.current) batcher.push(line);
    });

    es.addEventListener("open", () => {
      if (attemptRef.current > 0) replayRef.current.reconnected();
      // The log of a stopped container ends at once: only a connection that lasts starts the waiting time again.
      stableTimerRef.current = setTimeout(() => {
        attemptRef.current = 0;
      }, STABLE_AFTER_MS);
      setReconnectInMs(null);
      setState("live");
    });

    es.addEventListener("gap", () => {
      if (onGapMessage && !pausedRef.current) batcher.push(onGapMessage);
    });

    // One listener for both cases: a server-sent `event: error` frame is a
    // MessageEvent with a body; a dropped connection is a plain Event.
    es.addEventListener("error", (event) => {
      if (event instanceof MessageEvent && typeof event.data === "string" && event.data.length > 0) {
        setState("error");
        return;
      }
      // Show what already arrived. A hidden tab draws no frames, so this can be a lot.
      batcher.flush();
      closeSource();
      if (!activeRef.current || disposedRef.current) return;

      // Probe the session before retrying: 401/403 means it ended.
      const probe = sessionProbeUrl
        ? apiFetch(sessionProbeUrl, { credentials: "include" }).then(
            () => 200,
            (err: unknown) => (err instanceof ApiError && typeof err.status === "number" ? err.status : 0),
          )
        : Promise.resolve(200);
      void probe.then((status) => {
        if (disposedRef.current || !activeRef.current) return;
        if (status === 401 || status === 403) {
          attemptRef.current = 0;
          setReconnectInMs(null);
          setState("ended");
          return;
        }
        attemptRef.current += 1;
        const delay = Math.min(BACKOFF_BASE_MS * 2 ** (attemptRef.current - 1), BACKOFF_MAX_MS);
        setState("reconnecting");
        setReconnectInMs(delay);
        const startedAt = Date.now();
        countdownTimerRef.current = setInterval(() => {
          const remaining = delay - (Date.now() - startedAt);
          setReconnectInMs(Math.max(0, remaining));
          if (remaining <= 0 && countdownTimerRef.current) {
            clearInterval(countdownTimerRef.current);
            countdownTimerRef.current = null;
          }
        }, 250);
        retryTimerRef.current = setTimeout(() => {
          setReconnectInMs(null);
          connect();
        }, delay);
      });
    });

    eventSourceRef.current = es;
  }, [closeSource, sessionProbeUrl, onGapMessage]);

  // Connect/disconnect with `active` and `url`.
  useEffect(() => {
    disposedRef.current = false;
    if (!active || !url) {
      clearTimers();
      closeSource();
      setState("idle");
      setReconnectInMs(null);
      attemptRef.current = 0;
      return;
    }
    // New stream target: nothing received yet, empty line buffer.
    replayRef.current = createReplayFilter();
    attemptRef.current = 0;
    setLines([]);
    connect();
    return () => {
      disposedRef.current = true;
      clearTimers();
      closeSource();
    };
  }, [active, url, connect, clearTimers, closeSource]);

  const reset = useCallback(() => {
    setLines([]);
  }, []);

  return { lines, state, reconnectInMs, reset };
}
