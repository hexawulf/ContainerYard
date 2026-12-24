/** One reading of a counter that only grows, such as received bytes. */
export interface CounterReading {
  ts: string;
  value: number;
}

/**
 * Change per second between two readings. A counter that went down was reset
 * (the container restarted): 0. Without an earlier reading, or without time
 * between the two, there is no rate: null.
 */
export function counterRate(previous: CounterReading | undefined, current: CounterReading): number | null {
  if (!previous) return null;
  const seconds = (Date.parse(current.ts) - Date.parse(previous.ts)) / 1000;
  if (!(seconds > 0)) return null;
  return Math.max(0, current.value - previous.value) / seconds;
}
