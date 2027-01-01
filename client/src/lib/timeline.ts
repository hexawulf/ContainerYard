import { counterRate } from "@shared/rates";
import type { ContainerStats } from "@shared/monitoring";

/** One point of a graph; null means that there is no value for this time. */
export interface TimelinePoint {
  ts: number;
  value: number | null;
  /** Questions before this sample stayed without an answer. */
  afterFailure?: boolean;
}

/** The shortest time a graph shows, so that the first samples do not fill its whole width. */
const MIN_WINDOW_MS = 60_000;
const MIN_GAP_MS = 15_000;
/** cAdvisor looks at an idle container only once a minute. */
const MIN_GAP_CADVISOR_MS = 75_000;
const MAX_GAP_MS = 120_000;

/** Time from which two neighbouring samples are not joined: 2.5 times the usual distance. */
export function gapLimit(times: number[], sampledByHost = false): number {
  const steps = times
    .slice(1)
    .map((t, i) => t - times[i])
    .sort((a, b) => a - b);
  const median = steps.length ? steps[Math.floor((steps.length - 1) / 2)] : 0;
  return Math.min(MAX_GAP_MS, Math.max(sampledByHost ? MIN_GAP_CADVISOR_MS : MIN_GAP_MS, median * 2.5));
}

/** The points as pieces of line. A piece ends where a value or a sample is missing. */
export function lineSegments(points: TimelinePoint[], maxStepMs: number): Array<Array<{ ts: number; value: number }>> {
  const segments: Array<Array<{ ts: number; value: number }>> = [];
  let last: number | null = null;
  for (const { ts, value, afterFailure } of points) {
    if (value === null) {
      last = null;
      continue;
    }
    if (last === null || afterFailure || ts - last > maxStepMs) segments.push([]);
    segments[segments.length - 1].push({ ts, value });
    last = ts;
  }
  return segments;
}

/**
 * The time span of the graphs: from the first to the last sample, at least one
 * minute. An event newer than the last sample extends it, because the event
 * arrives at once and the next sample some seconds later.
 */
export function timelineSpan(sampleTimes: number[], eventTimes: number[]): { start: number; end: number } {
  const lastSample = sampleTimes[sampleTimes.length - 1];
  const fresh = eventTimes.filter((t) => t > lastSample && t - lastSample <= MIN_WINDOW_MS);
  const end = Math.max(lastSample, ...fresh);
  return { start: Math.min(sampleTimes[0], end - MIN_WINDOW_MS), end };
}

const STEPS = [1, 2, 2.5, 5, 10, 20, 25, 50, 100, 200, 250, 500, 1000];

function roundUp(value: number): number {
  const small = value < 1 ? 10 ** Math.floor(Math.log10(value)) : 1;
  const step = STEPS.find((s) => s * small >= value);
  if (step !== undefined) return step * small;
  const power = 10 ** Math.floor(Math.log10(value));
  return Math.ceil(value / power) * power;
}

/** Top of the scale: the largest value rounded up, and not less than `least`. */
export function scaleMax(values: number[], least: number): number {
  return roundUp(Math.max(least, ...values));
}

/** The same for bytes, rounded in the unit in which they are shown (250 KB, not 256,000 bytes). */
export function scaleMaxBytes(values: number[], least = 1024): number {
  const top = Math.max(least, ...values);
  const unit = 1024 ** Math.max(0, Math.floor(Math.log(top) / Math.log(1024)));
  const inUnit = roundUp(top / unit);
  return inUnit >= 1000 ? unit * 1024 : inUnit * unit;
}

export type TimelineSample = Pick<
  ContainerStats,
  "timestamp" | "cpuPercent" | "memoryPercent" | "memoryUsage" | "memoryLimit" | "networkRx" | "networkTx" | "stopped"
> & {
  /** When the last question before this sample stayed without an answer. */
  failedAt?: number;
};

/** Whether a question between this sample and the one before it stayed without an answer. */
export const afterFailure = (samples: TimelineSample[], i: number): boolean =>
  i > 0 && (samples[i].failedAt ?? 0) > (samples[i - 1].failedAt ?? 0);

/** Received plus sent bytes per second at each sample; the first one has no rate. */
export function networkRates(samples: TimelineSample[]): Array<number | null> {
  return samples.map((sample, i) => {
    const previous = samples[i - 1];
    if (!previous || previous.stopped || sample.stopped) return null;
    const rate = (key: "networkRx" | "networkTx") =>
      counterRate({ ts: previous.timestamp, value: previous[key] }, { ts: sample.timestamp, value: sample[key] });
    const rx = rate("networkRx");
    const tx = rate("networkTx");
    return rx === null || tx === null ? null : rx + tx;
  });
}

const IO_COUNTERS = ["networkRx", "networkTx", "blockRead", "blockWrite"] as const;

/** Bytes per second at the newest sample. Without two running samples there is no rate: null. */
export function ioRates(samples: ContainerStats[]): Record<(typeof IO_COUNTERS)[number], number | null> {
  const [previous, latest] = [samples.at(-2), samples.at(-1)];
  const known = previous && latest && !previous.stopped && !latest.stopped;
  const rate = (key: (typeof IO_COUNTERS)[number]) =>
    known
      ? counterRate({ ts: previous.timestamp, value: previous[key] }, { ts: latest.timestamp, value: latest[key] })
      : null;
  return {
    networkRx: rate("networkRx"),
    networkTx: rate("networkTx"),
    blockRead: rate("blockRead"),
    blockWrite: rate("blockWrite"),
  };
}

/**
 * The history with one more sample. The same sample can arrive twice (after a
 * change of container), and a clock that was set back starts a new history.
 */
export function appendSample<T>(history: T[], sample: T, timeOf: (sample: T) => string, most: number): T[] {
  const time = Date.parse(timeOf(sample));
  if (!Number.isFinite(time)) return history;
  const last = history.length ? Date.parse(timeOf(history[history.length - 1])) : -Infinity;
  if (time === last) return history;
  return time < last ? [sample] : [...history, sample].slice(-most);
}
