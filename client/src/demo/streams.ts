// client/src/demo/streams.ts
// The demo's event streams. Each stream owns its timers and clears them on
// close(). The fake offers the small part of EventSource the app uses
// (addEventListener/close); frames are real MessageEvents, so the hooks see
// exactly what they see from the server.

import { lineCount, logLine } from "./logs";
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

/**
 * Open the demo's container log stream. Lines are produced at a natural pace
 * from the same generator as the snapshot, so a restart continues without
 * doubled lines. A stopped container simply stops producing lines (like the
 * real follow stream); a removed container ends the stream with the same
 * error frame the server sends for a 404.
 */
export function openLogStream(env: DemoEnv, url: string): DemoEventSource {
  const es = new DemoEventSource();
  const u = new URL(url, "https://demo.invalid");
  const parts = u.pathname.split("/"); // "" api hosts :hostId containers :id logs stream
  const hostId = decodeURIComponent(parts[3] ?? "");
  const containerId = decodeURIComponent(parts[5] ?? "");
  const grep = u.searchParams.get("grep") ?? undefined;
  const stdout = u.searchParams.get("stdout") !== "false";
  const stderr = u.searchParams.get("stderr") !== "false";
  void stdout;
  void stderr;

  es.after(0, () => {
    es.dispatch("open");
    let pattern: RegExp | null = null;
    if (grep) {
      try { pattern = new RegExp(grep.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i"); } catch { pattern = null; }
    }
    es.every(700, () => {
      const now = env.now();
      const c = findContainer(env.world, hostId, containerId);
      if (!c) {
        es.dispatch("error", `Container ${containerId} not found`);
        es.close();
        return;
      }
      const cursor = env.world.logCursor[containerId] ?? 0;
      const count = lineCount(env.world, now, c);
      if (c.state !== "running" && cursor >= count) {
        // Stopped: the follow stream is silent, like the real one.
        return;
      }
      const end = Math.min(count, cursor + 2);
      for (let i = cursor; i < end; i++) {
        const line = logLine(env.world, c, i);
        if (pattern && !pattern.test(line)) continue;
        es.dispatch("line", line);
      }
      env.world.logCursor[containerId] = end;
    });
  });
  return es;
}
