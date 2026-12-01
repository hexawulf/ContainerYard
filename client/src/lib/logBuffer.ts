export const MAX_LOG_BUFFER_LINES = 5000;

/**
 * Append incoming log lines to an immutable ring buffer capped at `maxLines`.
 * Returns the original array reference when `incoming` is empty so React can
 * skip redundant state updates.
 */
export function appendLogLines(
  prev: string[],
  incoming: readonly string[],
  maxLines: number = MAX_LOG_BUFFER_LINES,
): string[] {
  if (incoming.length === 0) return prev;
  const limit = Math.max(1, maxLines);

  if (incoming.length >= limit) {
    return incoming.slice(incoming.length - limit);
  }

  const total = prev.length + incoming.length;
  if (total <= limit) {
    return [...prev, ...incoming];
  }

  const keepFromPrev = limit - incoming.length;
  return [...prev.slice(prev.length - keepFromPrev), ...incoming];
}

export interface LogBatcher {
  push: (line: string) => void;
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
  let frameId: number | null = null;
  let disposed = false;

  const flush = () => {
    frameId = null;
    if (disposed || pending.length === 0) return;
    const batch = pending;
    pending = [];
    onFlush(batch);
  };

  const clear = () => {
    pending = [];
    if (frameId !== null) {
      cancel(frameId);
      frameId = null;
    }
  };

  return {
    push(line: string) {
      if (disposed) return;
      pending.push(line);
      if (pending.length > maxPending) {
        pending = pending.slice(pending.length - maxPending);
      }
      if (frameId === null) {
        frameId = schedule(flush);
      }
    },
    clear,
    dispose() {
      disposed = true;
      clear();
    },
  };
}
