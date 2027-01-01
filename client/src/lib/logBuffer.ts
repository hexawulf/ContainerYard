export const MAX_LOG_BUFFER_LINES = 5000;

/** Most text in the buffer. 5000 lines can be 80 million characters, and each part of it is read and drawn. */
const MAX_LOG_BUFFER_CHARS = 8_000_000;

/**
 * Append incoming log lines to an immutable ring buffer capped at `maxLines`
 * and `maxChars`. Returns the original array reference when `incoming` is empty
 * so React can skip redundant state updates.
 */
export function appendLogLines(
  prev: string[],
  incoming: readonly string[],
  maxLines: number = MAX_LOG_BUFFER_LINES,
  maxChars: number = MAX_LOG_BUFFER_CHARS,
): string[] {
  if (incoming.length === 0) return prev;
  const all = [...prev, ...incoming].slice(-Math.max(1, maxLines));
  let chars = 0;
  let first = all.length;
  // The newest line stays, however long it is.
  while (first > 0 && (chars += all[first - 1].length) <= maxChars) first--;
  return first === 0 ? all : all.slice(Math.min(first, all.length - 1));
}

export interface LogBatcher {
  push: (line: string) => void;
  /** Deliver what is waiting now, without waiting for the next frame. */
  flush: () => void;
  clear: () => void;
  dispose: () => void;
}

type ScheduleFn = (cb: () => void) => number;
type CancelFn = (id: number) => void;

const defaultSchedule: ScheduleFn = (cb) => {
  if (typeof requestAnimationFrame === "function") {
    return requestAnimationFrame(cb);
  }
  return Number(setTimeout(cb, 16));
};

const defaultCancel: CancelFn = (id) => {
  if (typeof cancelAnimationFrame === "function") {
    cancelAnimationFrame(id);
    return;
  }
  clearTimeout(id);
};

/**
 * Coalesces rapid SSE log lines into a single flush per animation frame so
 * bursty containers do not trigger one React render and O(N) array copy per line.
 */
export function createLogBatcher(
  onFlush: (batch: string[]) => void,
  schedule: ScheduleFn = defaultSchedule,
  cancel: CancelFn = defaultCancel,
  maxPending: number = MAX_LOG_BUFFER_LINES,
): LogBatcher {
  let pending: string[] = [];
  let chars = 0;
  let frameId: number | null = null;
  let disposed = false;

  const flush = () => {
    frameId = null;
    if (disposed || pending.length === 0) return;
    const batch = pending;
    pending = [];
    chars = 0;
    onFlush(batch);
  };

  const clear = () => {
    pending = [];
    chars = 0;
    if (frameId !== null) {
      cancel(frameId);
      frameId = null;
    }
  };

  return {
    push(line: string) {
      if (disposed) return;
      pending.push(line);
      chars += line.length;
      // A hidden tab draws no frames, so this can grow for hours.
      if (pending.length > maxPending || chars > 2 * MAX_LOG_BUFFER_CHARS) {
        pending = appendLogLines([], pending, maxPending);
        chars = pending.reduce((sum, text) => sum + text.length, 0);
      }
      if (frameId === null) {
        frameId = schedule(flush);
      }
    },
    flush() {
      if (frameId !== null) cancel(frameId);
      flush();
    },
    clear,
    dispose() {
      disposed = true;
      clear();
    },
  };
}

const REPLAY_MEMORY_LINES = 500;
const REPLAY_WINDOW_MS = 2000;

/**
 * After a reconnect the server sends the end of the log again. This filter drops
 * that repeated block and nothing else: equal lines are normal in a log without
 * timestamps, so a line is only skipped directly after a reconnect, only as often
 * as it was received before, and only until the first line that is new.
 */
export function createReplayFilter(now: () => number = Date.now) {
  let received: string[] = [];
  let replay: { counts: Map<string, number>; until: number | null } | null = null;

  return {
    /** Call when a connection is opened again after a failure. */
    reconnected(): void {
      received = received.slice(-REPLAY_MEMORY_LINES);
      const counts = new Map<string, number>();
      for (const line of received) counts.set(line, (counts.get(line) ?? 0) + 1);
      replay = { counts, until: null };
    },
    /** True when the line is new and should be shown. */
    accept(line: string): boolean {
      if (replay) {
        replay.until ??= now() + REPLAY_WINDOW_MS;
        const left = now() <= replay.until ? (replay.counts.get(line) ?? 0) : 0;
        if (left > 0) {
          replay.counts.set(line, left - 1);
          return false;
        }
        replay = null;
      }
      received.push(line);
      if (received.length > 2 * REPLAY_MEMORY_LINES) received = received.slice(-REPLAY_MEMORY_LINES);
      return true;
    },
  };
}
