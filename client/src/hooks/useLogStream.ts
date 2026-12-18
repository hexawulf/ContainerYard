import { useCallback, useEffect, useRef, useState } from "react";
import { appendLogLines, createLogBatcher, MAX_LOG_BUFFER_LINES } from "@/lib/logBuffer";

/**
 * Live log stream with automatic reconnect (B3/F3, fixes D8).
 *
 * - On a dropped connection the hook enters "reconnecting", shows the state
 *   and waits longer after each failure (1s, 2s, 4s, 8s … capped at 30s)
 *   instead of switching the tail off silently.
 * - Before each reconnect it probes the session; a 401/403 means the session
 *   ended, so the hook enters "ended" and stops retrying.
 * - On reconnect the server replays its tail buffer; lines already seen
 *   (bounded set of the last 500) are skipped so the tail resumes without
 *   doubled lines.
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
const SEEN_LINES_MAX = 500;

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
  const retryTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const countdownTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const attemptRef = useRef(0);
  const seenRef = useRef<Set<string>>(new Set());
  const seenOrderRef = useRef<string[]>([]);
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

  const rememberSeen = useCallback((line: string) => {
    const seen = seenRef.current;
    if (seen.has(line)) return false;
    seen.add(line);
    seenOrderRef.current.push(line);
    if (seenOrderRef.current.length > SEEN_LINES_MAX) {
      const oldest = seenOrderRef.current.shift();
      if (oldest !== undefined) seen.delete(oldest);
    }
    return true;
  }, []);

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
  }, []);

  const connect = useCallback(() => {
    const currentUrl = urlRef.current;
    if (!currentUrl || !activeRef.current || disposedRef.current) return;

    closeSource();
    setState(attemptRef.current === 0 ? "connecting" : "reconnecting");

    const batcher = createLogBatcher((batch) => {
      setLines((prev) => {
        const fresh = batch.filter((line) => rememberSeen(line));
        return fresh.length ? appendLogLines(prev, fresh, MAX_LOG_BUFFER_LINES) : prev;
      });
    });

    const es = new EventSource(currentUrl, { withCredentials: true });

    es.addEventListener("line", (event) => {
      if (!pausedRef.current) {
        batcher.push((event as MessageEvent<string>).data);
      }
    });

    es.addEventListener("open", () => {
      attemptRef.current = 0;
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
      closeSource();
      batcher.dispose();
      if (!activeRef.current || disposedRef.current) return;

      // Probe the session before retrying: 401/403 means it ended.
      const probe = sessionProbeUrl
        ? fetch(sessionProbeUrl, { credentials: "include" }).then((r) => r.status)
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
  }, [closeSource, rememberSeen, sessionProbeUrl, onGapMessage]);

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
    // New stream target: reset the replay-dedupe memory and line buffer.
    seenRef.current = new Set();
    seenOrderRef.current = [];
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
    seenRef.current = new Set();
    seenOrderRef.current = [];
    setLines([]);
  }, []);

  return { lines, state, reconnectInMs, reset };
}
