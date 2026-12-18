import { parseContainerFilter } from "@shared/schema";
import type { ContainerSummary } from "../models/containers";

/**
 * Pure helpers for the alert worker, extracted so the D12 fixes are unit
 * testable without a database or a Docker socket.
 */

/**
 * Does a container match a rule's containerFilter?
 * An unreadable filter matches NOTHING (D12: it used to match every
 * container). An empty filter matches everything.
 */
export function matchesContainerFilter(container: ContainerSummary, raw: string | null | undefined): boolean {
  if (raw === null || raw === undefined || raw.trim() === "") return true;
  const filter = parseContainerFilter(raw);
  if (filter === null) return false;
  if (filter.names && !filter.names.includes(container.name)) return false;
  if (filter.images && !filter.images.some((img) => container.image.includes(img))) return false;
  if (filter.labels) {
    for (const [key, value] of Object.entries(filter.labels)) {
      if (container.labels[key] !== value) return false;
    }
  }
  return true;
}

/**
 * "For N minutes" means the condition held continuously for the whole
 * window, not that one sample satisfied it (D12). Samples arrive once per
 * worker cycle, so the oldest sample in the window may sit up to one cycle
 * after the window start and still count as covering it.
 */
export function heldForDuration(
  samples: Array<{ t: number; ok: boolean }>,
  durationMs: number,
  now: number,
  cycleMs: number,
): boolean {
  if (durationMs <= 0) return samples.length > 0 && samples.every((s) => s.ok);
  const windowStart = now - durationMs;
  const inWindow = samples
    .filter((s) => s.t >= windowStart - cycleMs)
    .sort((a, b) => a.t - b.t);
  if (inWindow.length === 0) return false;
  // The window must be covered: a sample at or before its start (within one
  // cycle of tolerance), and every sample inside it satisfying.
  const covered = inWindow[0].t <= windowStart + cycleMs;
  return covered && inWindow.every((s) => s.ok);
}

/**
 * Fires once, resolves once (D12: the old code re-fired every 5 minutes
 * because it had no resolved state). Pure state machine; the worker maps the
 * returned actions to history rows and notifications.
 */
export class AlertFireTracker {
  private readonly active = new Set<string>();

  constructor(initialActive: Iterable<string> = []) {
    for (const key of Array.from(initialActive)) this.active.add(key);
  }

  isActive(key: string): boolean {
    return this.active.has(key);
  }

  /** "fire" when the key newly started triggering; null when already active. */
  triggered(key: string): "fire" | null {
    if (this.active.has(key)) return null;
    this.active.add(key);
    return "fire";
  }

  /** "resolve" when the key was active and is now clear; null otherwise. */
  cleared(key: string): "resolve" | null {
    if (!this.active.has(key)) return null;
    this.active.delete(key);
    return "resolve";
  }
}

/** Bounds for log-pattern rules: read only new lines, limited in size and time. */
export const LOG_PATTERN_MAX_LINES = 200;
const LOG_PATTERN_MAX_AGE_MS = 10 * 60 * 1000;

/**
 * Cursor for one container's log-pattern reads. Only lines newer than the
 * cursor are read, never more than LOG_PATTERN_MAX_AGE_MS back, and never
 * more than LOG_PATTERN_MAX_LINES per check.
 */
export class LogReadCursor {
  private newest = 0;

  constructor(private readonly key: string) {}

  get cacheKey(): string {
    return this.key;
  }

  /** Epoch milliseconds to pass as "since" for the next read. */
  sinceMs(now: number): number {
    return Math.max(this.newest, now - LOG_PATTERN_MAX_AGE_MS);
  }

  /**
   * Count matches in freshly read log text (lines carry an RFC3339 timestamp
   * prefix) and advance the cursor to the newest line seen. Lines at or
   * before the previous cursor are not counted again: Docker's "since" can
   * re-return lines from the same second.
   */
  absorb(text: string, pattern: string): number {
    const prev = this.newest;
    const lines = text.split("\n").filter((l) => l.trim().length > 0).slice(-LOG_PATTERN_MAX_LINES);
    let count = 0;
    for (const line of lines) {
      const m = /^(\S+)\s/.exec(line);
      const t = m ? Date.parse(m[1]) : NaN;
      if (Number.isFinite(t)) {
        if (t > this.newest) this.newest = t;
        if (t <= prev) continue;
      }
      if (line.includes(pattern)) count += 1;
    }
    return count;
  }
}
