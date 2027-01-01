import test from "node:test";
import assert from "node:assert/strict";
import { counterRate } from "@shared/rates";
import { formatMemory, formatRate } from "../../src/lib/utils";
import {
  afterFailure,
  appendSample,
  gapLimit,
  lineSegments,
  networkRates,
  scaleMax,
  scaleMaxBytes,
  timelineSpan,
  type TimelineSample,
} from "../../src/lib/timeline";
import { pickContainerId } from "../../src/features/monitoring/dashboardFilters";

const at = (seconds: number) => new Date(Date.UTC(2026, 11, 24) + seconds * 1000).toISOString();
const MB = 1024 * 1024;
const sample = (seconds: number, over: Partial<TimelineSample> = {}): TimelineSample => ({
  timestamp: at(seconds),
  cpuPercent: 1,
  memoryPercent: 1,
  memoryUsage: MB,
  memoryLimit: 100 * MB,
  networkRx: 0,
  networkTx: 0,
  ...over,
});

test("1 MB in 5 seconds is 205 KB/s", () => {
  assert.equal(formatRate(counterRate({ ts: at(0), value: 7 * MB }, { ts: at(5), value: 8 * MB })), "205 KB/s");
  const rates = networkRates([sample(0), sample(5, { networkRx: MB / 2, networkTx: MB / 2 })]);
  assert.equal(formatRate(rates[1]), "205 KB/s");
});

test("a counter reset gives 0, and the first sample gives no value", () => {
  assert.equal(counterRate({ ts: at(0), value: 500 }, { ts: at(5), value: 10 }), 0);
  assert.equal(counterRate(undefined, { ts: at(5), value: 10 }), null);
  assert.equal(counterRate({ ts: at(5), value: 1 }, { ts: at(5), value: 10 }), null, "no time between them");
  assert.deepEqual(networkRates([sample(0, { networkRx: 9 * MB })]), [null]);
  assert.equal(formatRate(null), "—");
  assert.equal(formatRate(0.4), "0 B/s");
});

test("the scale fits the values: idle is visible, 250 % is not cut off", () => {
  assert.equal(scaleMax([0.3, 0.8], 5), 5);
  assert.equal(scaleMax([], 5), 5);
  assert.equal(scaleMax([12, 250], 5), 250);
  assert.equal(scaleMax([251], 5), 500);
  assert.equal(scaleMax([1234], 5), 2000);
  assert.equal(scaleMaxBytes([205 * 1024]), 250 * 1024);
  assert.equal(scaleMaxBytes([900 * 1024]), MB);
  assert.equal(scaleMaxBytes([]), 1024);
});

test("a line stops where samples are missing, and one sample stays as a dot", () => {
  const times = [0, 5000, 10000, 60000, 65000];
  assert.equal(gapLimit(times), 15000);
  const parts = lineSegments(
    times.map((ts) => ({ ts, value: 1 })),
    gapLimit(times),
  );
  assert.deepEqual(
    parts.map((p) => p.length),
    [3, 2],
  );
  assert.deepEqual(
    lineSegments([{ ts: 0, value: 1 }], 15000).map((p) => p.length),
    [1],
  );
  assert.deepEqual(
    lineSegments(
      [
        { ts: 0, value: 1 },
        { ts: 5, value: null },
        { ts: 9, value: 1 },
      ],
      15000,
    ).length,
    2,
  );
});

test("the time span holds a new event and leaves an old one out", () => {
  assert.deepEqual(timelineSpan([100_000], []), { start: 40_000, end: 100_000 });
  assert.deepEqual(timelineSpan([0, 90_000], [-5000, 93_000]), { start: 0, end: 93_000 });
});

test("the history takes each sample once, and starts again when the clock went back", () => {
  const time = (s: string) => s;
  assert.deepEqual(appendSample([at(1)], at(1), time, 3), [at(1)]);
  assert.deepEqual(appendSample([at(1), at(2), at(3)], at(4), time, 3), [at(2), at(3), at(4)]);
  assert.deepEqual(appendSample([at(9)], at(4), time, 3), [at(4)]);
  assert.deepEqual(appendSample([at(9)], "never", time, 3), [at(9)]);
});

test("a running container is shown first, and a chosen one stays", () => {
  const list = [
    { id: "a", state: "exited" },
    { id: "b", state: "running" },
  ];
  assert.equal(pickContainerId(list, null), "b");
  assert.equal(pickContainerId(list, "a"), "a");
  assert.equal(pickContainerId(list, "gone"), "b");
  assert.equal(pickContainerId([list[0]], null), "a");
  assert.equal(pickContainerId([], "a"), null);
});

test("memory without a known limit is shown in bytes", () => {
  assert.equal(formatMemory({ memPct: 0, memBytes: 50 * MB, memLimitBytes: 0 }), "50 MB");
  assert.equal(formatMemory({ memPct: 12.34, memBytes: 50 * MB, memLimitBytes: 400 * MB }), "12.3%");
});

test("cAdvisor samples a minute apart are one line, and a failed question still leaves a gap", () => {
  const seconds = [0, 10, 20, 30, 90, 150];
  const pieces = (failed: number[] = []) => {
    const samples = seconds.map((s, i) => sample(s, { failedAt: failed.filter((f) => f <= i).length }));
    const times = samples.map((s) => Date.parse(s.timestamp));
    return lineSegments(
      times.map((ts, i) => ({ ts, value: 1, afterFailure: afterFailure(samples, i) })),
      gapLimit(times, true),
    ).map((p) => p.length);
  };
  assert.deepEqual(pieces(), [6]);
  assert.deepEqual(pieces([2]), [2, 4]);
});
