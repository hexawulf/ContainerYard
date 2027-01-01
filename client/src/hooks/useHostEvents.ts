import { useCallback, useEffect, useRef, useState } from "react";
import { API_BASE, ApiError, apiFetch, openEventStream } from "@/lib/api";

/**
 * B4/F2: container events for one host, from the server's shared per-host
 * events connection (Docker, or cAdvisor for a host without a Docker socket).
 *
 * - A dropped stream reconnects with growing backoff (1s … 30s) and shows
 *   its state; while it is not "live" the dashboard polls again (the lost-
 *   stream fallback).
 * - Before each reconnect the session is probed: 401/403 means the session
 *   ended, so the hook enters "ended" and stops; a 400 from the events
 *   endpoint means the host cannot do events ("unsupported"), and the
 *   dashboard keeps polling. It asks again every ten minutes.
 * - The server reports the state of its own connection to the host. While that is
 *   down the stream is not "live", even though the browser is connected.
 * - When the stream is live again after any gap, the hook refetches the recent
 *   list and calls onResync so the consumer refetches its data.
 */

export interface HostEventItem {
  id: number;
  hostId: string;
  containerId: string;
  containerName: string | null;
  action: string;
  attributes: Record<string, string> | null;
  createdAt: string;
}

export type EventsStreamState = "idle" | "connecting" | "live" | "reconnecting" | "ended" | "unsupported";

interface UseHostEventsOptions {
  hostId: string | null;
  /** False until the host is in the list of hosts: no stream is opened. */
  hostKnown: boolean;
  onEvent?: (event: HostEventItem) => void;
  onResync?: () => void;
}

const BACKOFF_BASE_MS = 1000;
const BACKOFF_MAX_MS = 30000;
const UNSUPPORTED_RETRY_MS = 10 * 60_000;
/** Room for a stack of services that was recreated: 7 events each, and a group needs all of them. */
const RECENT_MAX = 100;

export function useHostEvents({ hostId, hostKnown, onEvent, onResync }: UseHostEventsOptions) {
  const [state, setState] = useState<EventsStreamState>("idle");
  const [recent, setRecent] = useState<HostEventItem[]>([]);

  const eventSourceRef = useRef<EventSource | null>(null);
  const retryTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const attemptRef = useRef(0);
  const gapRef = useRef(false);
  const disposedRef = useRef(false);
  const hostIdRef = useRef(hostId);
  const onEventRef = useRef(onEvent);
  const onResyncRef = useRef(onResync);

  useEffect(() => {
    hostIdRef.current = hostId;
  }, [hostId]);
  useEffect(() => {
    onEventRef.current = onEvent;
    onResyncRef.current = onResync;
  }, [onEvent, onResync]);

  const clearTimers = useCallback(() => {
    if (retryTimerRef.current) {
      clearTimeout(retryTimerRef.current);
      retryTimerRef.current = null;
    }
  }, []);

  const closeSource = useCallback(() => {
    if (eventSourceRef.current) {
      eventSourceRef.current.close();
      eventSourceRef.current = null;
    }
  }, []);

  const fetchRecent = useCallback(async (id: string) => {
    try {
      const res = await apiFetch(`${API_BASE}/hosts/${encodeURIComponent(id)}/events?limit=${RECENT_MAX}`, {
        credentials: "include",
      });
      const data = (await res.json()) as HostEventItem[];
      if (Array.isArray(data) && hostIdRef.current === id) setRecent(data.slice(0, RECENT_MAX));
    } catch {
      // The stream (or the next resync) will deliver events; keep the old list.
    }
  }, []);

  const prependEvent = useCallback((event: HostEventItem) => {
    setRecent((prev) => {
      if (prev.some((e) => e.id === event.id && e.id !== 0)) return prev;
      return [event, ...prev].slice(0, RECENT_MAX);
    });
  }, []);

  const connect = useCallback(() => {
    const id = hostIdRef.current;
    if (!id || disposedRef.current) return;

    closeSource();
    setState(attemptRef.current === 0 ? "connecting" : "reconnecting");

    const es = openEventStream(`${API_BASE}/hosts/${encodeURIComponent(id)}/events/stream`, {
      withCredentials: true,
    });

    es.addEventListener("open", () => {
      attemptRef.current = 0;
    });

    es.addEventListener("connection", (event) => {
      const { connected } = JSON.parse((event as MessageEvent<string>).data) as { connected: boolean };
      if (!connected) {
        gapRef.current = true;
        setState("reconnecting");
        return;
      }
      setState("live");
      if (!gapRef.current) return;
      gapRef.current = false;
      void fetchRecent(id);
      onResyncRef.current?.();
    });

    es.addEventListener("event", (event) => {
      try {
        const parsed = JSON.parse((event as MessageEvent<string>).data) as HostEventItem;
        prependEvent(parsed);
        onEventRef.current?.(parsed);
      } catch {
        // A malformed frame must not break the stream.
      }
    });

    es.addEventListener("error", () => {
      gapRef.current = true;
      closeSource();
      if (disposedRef.current) return;
      const id2 = hostIdRef.current;
      if (!id2) return;
      // Probe before retrying: 401/403 = session ended; 400 = this host cannot
      // do events (its cAdvisor refuses them); anything else = retry with backoff.
      void apiFetch(`${API_BASE}/hosts/${encodeURIComponent(id2)}/events?limit=1`, { credentials: "include" })
        .then(
          () => 200,
          (err: unknown) => (err instanceof ApiError && typeof err.status === "number" ? err.status : 0),
        )
        .then((status) => {
          // The answer may come after a switch to another host.
          if (disposedRef.current || hostIdRef.current !== id2) return;
          if (status === 401 || status === 403) {
            attemptRef.current = 0;
            setState("ended");
            return;
          }
          if (status === 400 || status === 404) {
            attemptRef.current = 0;
            setState("unsupported");
            retryTimerRef.current = setTimeout(() => connect(), UNSUPPORTED_RETRY_MS);
            return;
          }
          attemptRef.current += 1;
          const delay = Math.min(BACKOFF_BASE_MS * 2 ** (attemptRef.current - 1), BACKOFF_MAX_MS);
          setState("reconnecting");
          retryTimerRef.current = setTimeout(() => connect(), delay);
        });
    });

    eventSourceRef.current = es;
  }, [closeSource, fetchRecent, prependEvent]);

  useEffect(() => {
    disposedRef.current = false;
    if (!hostId || !hostKnown) {
      clearTimers();
      closeSource();
      setState("idle");
      setRecent([]);
      attemptRef.current = 0;
      return;
    }
    attemptRef.current = 0;
    gapRef.current = false;
    setRecent([]);
    void fetchRecent(hostId);
    connect();
    return () => {
      disposedRef.current = true;
      clearTimers();
      closeSource();
    };
  }, [hostId, hostKnown, connect, clearTimers, closeSource, fetchRecent]);

  return { state, recent };
}
