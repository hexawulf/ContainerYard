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

const SKIPPED_MAX_MS = 10 * 60_000;

/**
 * "For N minutes" means the condition held at every check for at least N
 * minutes. Only the start of the current streak is stored, so the length of a
 * rule's window is not limited by how many samples are kept.
 */
export class HoldTimer {
  private readonly streaks = new Map<string, { since: number; last: number; read: number }>();

  /** maxGapMs: a longer pause between two checks starts the streak again. A slow check may raise it. */
  constructor(public maxGapMs: number) {}

  /** Record one check; true when the condition has now held for durationMs. */
  held(key: string, ok: boolean, now: number, durationMs: number): boolean {
    if (!ok) {
      this.streaks.delete(key);
      return false;
    }
    const streak = this.streaks.get(key);
    const since = streak && now - streak.last <= this.maxGapMs ? streak.since : now;
    this.streaks.set(key, { since, last: now, read: now });
    return now - since >= durationMs;
  }

  /** This check had no time to read the value: the streak goes on, for ten minutes at most. */
  skipped(key: string, now: number): void {
    const streak = this.streaks.get(key);
    if (streak && now - streak.last <= this.maxGapMs && now - streak.read <= SKIPPED_MAX_MS) streak.last = now;
  }

  /** Drop streaks that were not checked within the allowed gap. */
  prune(now: number): void {
    for (const [key, streak] of Array.from(this.streaks)) {
      if (now - streak.last > this.maxGapMs) this.streaks.delete(key);
    }
  }
}

/** Bounds for log-pattern rules: read only new lines, limited in size and time. */
export const LOG_PATTERN_MAX_LINES = 5000;
const LOG_PATTERN_MAX_AGE_MS = 10 * 60 * 1000;

/**
 * Cursor for one container's log-pattern reads. Only lines newer than the
 * cursor are read, never more than LOG_PATTERN_MAX_AGE_MS back, and never
 * more than LOG_PATTERN_MAX_LINES per check.
 */
export class LogReadCursor {
  private newest: number;
  /** Where the last read ended. It counts only once the rules have used its lines. */
  private readTo: number;

  /** startMs: lines up to this time were already looked at, before a restart of the app. */
  constructor(startMs = 0) {
    this.newest = startMs;
    this.readTo = startMs;
  }

  /** Epoch milliseconds to pass as "since" for the next read. */
  sinceMs(now: number): number {
    return Math.max(this.newest, now - LOG_PATTERN_MAX_AGE_MS);
  }

  /**
   * The lines of freshly read log text (each with an RFC3339 timestamp prefix)
   * that are newer than the cursor. It moves only with done(), so lines whose
   * alert could not be stored come again with the next read.
   * Docker's "since" has a resolution of one second, so it returns lines that
   * were already seen. One cursor serves every log rule of a container: read
   * once per check, then count per rule with countMatches.
   */
  takeNew(text: string): string[] {
    const prev = this.newest;
    this.readTo = prev;
    const fresh: string[] = [];
    for (const line of text
      .split("\n")
      .filter((l) => l.trim().length > 0)
      .slice(-LOG_PATTERN_MAX_LINES)) {
      const m = /^(\S+)\s/.exec(line);
      const t = m ? Date.parse(m[1]) : NaN;
      if (Number.isFinite(t)) {
        if (t > this.readTo) this.readTo = t;
        if (t <= prev) continue;
      }
      fresh.push(line);
    }
    return fresh;
  }

  /** The lines of the last read have been used. */
  done(): void {
    this.newest = this.readTo;
  }
}

export function countMatches(lines: readonly string[], pattern: string): number {
  return lines.filter((line) => line.includes(pattern)).length;
}
