// client/src/demo/streams.ts
// The demo's event streams. Each stream owns its timers and clears them on
// close(). The fake offers the small part of EventSource the app uses
// (addEventListener/close); frames are real MessageEvents, so the hooks see
// exactly what they see from the server.

import { hostLog, hostLogTail, lineCount, lineFilter, logLine, logSnapshot } from "./logs";
import { findContainer } from "./derive";
import type { Clock, DemoWorld } from "./types";

type Listener = (event: Event | MessageEvent) => void;

/**
 * Introspection for the E2E stream-limit tests: how many demo streams were
 * opened and closed, and the peak number of concurrently open ones.
 */
export const demoStreamStats = {
  opened: 0,
  closed: 0,
  openNow: 0,
  maxConcurrent: 0,
};

export class DemoEventSource {
  private listeners = new Map<string, Set<Listener>>();
  private timers: ReturnType<typeof setInterval | typeof setTimeout>[] = [];
  private closed = false;

  constructor() {
    demoStreamStats.opened += 1;
    demoStreamStats.openNow += 1;
    if (demoStreamStats.openNow > demoStreamStats.maxConcurrent) demoStreamStats.maxConcurrent = demoStreamStats.openNow;
  }

  addEventListener(type: string, listener: Listener): void {
    const set = this.listeners.get(type) ?? new Set<Listener>();
    set.add(listener);
    this.listeners.set(type, set);
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    demoStreamStats.closed += 1;
    demoStreamStats.openNow -= 1;
    for (const t of this.timers) {
      clearInterval(t as ReturnType<typeof setInterval>);
      clearTimeout(t as ReturnType<typeof setTimeout>);
    }
    this.timers = [];
    this.listeners.clear();
  }

  /** Dispatch a data frame (MessageEvent) or a plain event (open/error without data). */
  dispatch(type: string, data?: string): void {
    if (this.closed) return;
    const event = data === undefined ? new Event(type) : new MessageEvent(type, { data });
    const set = this.listeners.get(type);
    if (!set) return;
    for (const fn of Array.from(set)) fn(event);
  }

  after(ms: number, fn: () => void): void {
    const t = setTimeout(() => {
      this.timers = this.timers.filter((x) => x !== t);
      fn();
    }, ms);
    this.timers.push(t);
  }

  every(ms: number, fn: () => void): void {
    const t = setInterval(fn, ms);
    this.timers.push(t);
  }
}

export interface DemoEnv {
  world: DemoWorld;
  now: Clock;
}

/**
 * Open the demo's event stream for a host:
 * `event: connection` first (like the server), then `event: event` for every
 * new event in the world. A cAdvisor-only host never gets a stream (the hook
 * does not open one), but if it does, it answers like the server's 400.
 */
export function openEventStream(env: DemoEnv, url: string): DemoEventSource {
  const es = new DemoEventSource();
  const u = new URL(url, "https://demo.invalid");
  const hostId = decodeURIComponent(u.pathname.split("/")[3] ?? "");
  es.after(0, () => {
    es.dispatch("open");
    if (hostId !== "local") {
      es.dispatch("connection", JSON.stringify({ connected: false }));
      es.dispatch("error");
      es.close();
      return;
    }
    es.dispatch("connection", JSON.stringify({ connected: true }));
    let seen = env.world.eventSeq;
    es.every(400, () => {
      const events = env.world.events.filter((e) => e.id > seen);
      for (const e of events) {
        seen = Math.max(seen, e.id);
        es.dispatch("event", JSON.stringify(e));
      }
    });
  });
  return es;
}

/** Like the server (docker.ts streamContainerLogs, hostLogFollowLocal.ts). */
const CONTAINER_TAIL = 100;
const HOST_LOG_TAIL_MAX = 500;
/** A tab that slept for hours does not replay every line it missed. */
const MAX_CATCH_UP = 500;

/**
 * Open a demo log stream: the end of the log at once, then every new line at
 * the time it is printed. The lines come from the same generator as the
 * snapshot, so both agree.
 */
export function openLogStream(env: DemoEnv, url: string): DemoEventSource {
  const u = new URL(url, "https://demo.invalid");
  const parts = u.pathname.split("/"); // "" api hosts :hostId (containers :id logs stream | logs :name)
  const hostId = decodeURIComponent(parts[3] ?? "");
  const id = decodeURIComponent(parts[5] ?? "");
  return parts[4] === "logs" ? followHostLog(env, hostId, id, u.searchParams) : followContainer(env, hostId, id, u.searchParams);
}

/**
 * A stopped or paused container simply prints nothing; after a start the lines
 * of the new run follow. A removed container ends the stream with the same
 * error frame the server sends for a 404.
 */
function followContainer(env: DemoEnv, hostId: string, containerId: string, q: URLSearchParams): DemoEventSource {
  const es = new DemoEventSource();
  const opts = { grep: q.get("grep") ?? undefined, stdout: q.get("stdout") !== "false", stderr: q.get("stderr") !== "false" };
  const keep = lineFilter(opts);
  let run: string | null = null;
  let cursor = 0;
  const step = () => {
    const now = env.now();
    const c = findContainer(env.world, hostId, containerId);
    if (!c) {
      es.dispatch("error", `Container ${containerId} not found`);
      es.close();
      return;
    }
    const count = lineCount(c, now);
    if (run === null) {
      for (const line of logSnapshot(env.world, now, c, { ...opts, tail: CONTAINER_TAIL })) es.dispatch("line", line);
      cursor = count;
    } else if (run !== c.runStartedAt) {
      cursor = 0;
    }
    run = c.runStartedAt;
    for (let i = Math.max(cursor, count - MAX_CATCH_UP); i < count; i++) {
      const line = logLine(env.world, c, i);
      if (keep(line)) es.dispatch("line", line);
    }
    cursor = count;
  };
  es.after(0, () => {
    es.dispatch("open");
    es.every(500, step);
    step();
  });
  return es;
}

function followHostLog(env: DemoEnv, hostId: string, name: string, q: URLSearchParams): DemoEventSource {
  const es = new DemoEventSource();
  const grep = q.get("grep") ?? undefined;
  let cursor: number | null = null;
  const step = () => {
    const now = env.now();
    const log = hostId === "local" ? hostLog(env.world, name) : null;
    if (!log) {
      es.dispatch("error", JSON.stringify({ message: `Log ${name} is not available` }));
      es.close();
      return;
    }
    const count = log.count(now);
    const wanted = cursor === null ? Math.min(Number(q.get("tail")) || HOST_LOG_TAIL_MAX, HOST_LOG_TAIL_MAX) : Math.min(count - cursor, MAX_CATCH_UP);
    // A restart of the app container starts its log again.
    for (const line of hostLogTail(log, now, wanted < 0 ? count : wanted, grep)) es.dispatch("line", line);
    cursor = count;
  };
  es.after(0, () => {
    es.dispatch("open");
    es.every(500, step);
    step();
  });
  return es;
}
