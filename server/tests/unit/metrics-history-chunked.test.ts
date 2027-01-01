/**
 * The history endpoint reads one day at a time, like the exports, so many
 * parallel 90-day requests never hold a whole window in memory at once —
 * and the answer stays byte-identical to the old single-query answer.
 */
import "./_testEnv";
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";
import express from "express";
import type { ContainerMetricsHourly } from "@prisma/client";

const DAY_MS = 24 * 60 * 60 * 1000;
const HOUR_MS = 60 * 60 * 1000;

interface Call {
  gte: number;
  lt: number | null;
}

const calls: Call[] = [];

/** Rows the fake database holds: one per hour, for the last 90 days. */
function rowsBetween(gte: Date, lt: Date | null): ContainerMetricsHourly[] {
  const out: ContainerMetricsHourly[] = [];
  const end = lt ?? new Date(Date.now() + DAY_MS);
  for (let t = gte.getTime(); t < end.getTime(); t += HOUR_MS) {
    out.push({
      id: Math.floor(t / HOUR_MS),
      hostId: "local",
      containerId: "c1",
      aggregatedAt: new Date(t),
      containerName: "c1",
      avgCpuPercent: String(Math.floor(t / HOUR_MS) % 100),
      maxCpuPercent: String(Math.floor(t / HOUR_MS) % 100),
      avgMemoryPercent: "1",
      maxMemoryPercent: "2",
      avgMemoryBytes: "3",
      maxMemoryBytes: "4",
      createdAt: new Date(t),
      totalNetworkRx: null,
      totalNetworkTx: null,
      totalBlockRead: null,
      totalBlockWrite: null,
      sampleCount: 1,
    } as unknown as ContainerMetricsHourly);
  }
  return out;
}

let server: http.Server;
let base: string;

before(async () => {
  const { prisma } = await import("../../src/db/client");
  assert.ok(prisma);
  Object.assign(prisma.containerMetricsHourly, {
    findMany: async ({
      where,
    }: {
      where: { hostId: string; containerId: string; aggregatedAt: { gte: Date; lt?: Date } };
    }) => {
      const gte = where.aggregatedAt.gte.getTime();
      const lt = where.aggregatedAt.lt ? where.aggregatedAt.lt.getTime() : null;
      calls.push({ gte, lt });
      return rowsBetween(new Date(gte), lt ? new Date(lt) : null);
    },
  });
  const { metricsRouter } = await import("../../src/routes/metrics");
  const app = express();
  app.use("/api/hosts", metricsRouter);
  server = http.createServer(app);
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

after(async () => {
  await new Promise<void>((r) => server.close(() => r()));
});

test("GET metrics/history answers 90 days day by day, with the identical answer", async () => {
  calls.length = 0;
  const res = await fetch(`${base}/api/hosts/local/containers/c1/metrics/history?days=90`);
  assert.equal(res.status, 200);
  assert.match(res.headers.get("content-type") ?? "", /application\/json/);
  const body = (await res.json()) as ContainerMetricsHourly[];

  // The old behaviour loaded the whole window with one query. The fix must
  // read one day per query: ~90 calls, each bounded to a single day.
  assert.ok(calls.length > 30, `history is read in day-sized chunks, saw ${calls.length} query/queries`);
  for (const c of calls) {
    assert.ok(c.gte >= 0);
    if (c.lt !== null)
      assert.ok(c.lt - c.gte <= DAY_MS, `each query spans at most one day (saw ${(c.lt - c.gte) / HOUR_MS}h)`);
  }

  // The answer is identical to reading the window in one go: same rows, same
  // order (hourly rows are unique per (host, container, hour)). The expected
  // window starts at the cutoff the route actually used.
  assert.ok(calls.length > 0);
  const expected = rowsBetween(new Date(calls[0].gte), null);
  assert.equal(body.length, expected.length);
  assert.deepEqual(
    body.map((r) => [r.id, String(r.aggregatedAt), r.avgCpuPercent]),
    expected.map((r) => [r.id, r.aggregatedAt.toISOString(), r.avgCpuPercent]),
  );
});

test("a database error on the first chunk answers 500, not a 200 with a truncated body", async () => {
  const { prisma } = await import("../../src/db/client");
  const original = prisma!.containerMetricsHourly.findMany;
  Object.assign(prisma!.containerMetricsHourly, {
    findMany: async () => {
      throw new Error("database is gone");
    },
  });
  try {
    const res = await fetch(`${base}/api/hosts/local/containers/c1/metrics/history?days=7`);
    assert.equal(res.status, 500, "the old single-query code answered 500 via next(error)");
    const body = await res.text();
    assert.ok(!body.startsWith("["), `no truncated JSON body, got: ${JSON.stringify(body.slice(0, 60))}`);
  } finally {
    Object.assign(prisma!.containerMetricsHourly, { findMany: original });
  }
});

test("a database error half way cuts the answer off instead of ending it as if it were complete", async () => {
  const { prisma } = await import("../../src/db/client");
  const original = prisma!.containerMetricsHourly.findMany;
  let n = 0;
  Object.assign(prisma!.containerMetricsHourly, {
    findMany: async (args: Parameters<typeof original>[0]) => {
      n += 1;
      if (n === 3) throw new Error("database is gone");
      return original(args);
    },
  });
  try {
    const res = await fetch(`${base}/api/hosts/local/containers/c1/metrics/history?days=7`);
    await assert.rejects(res.text(), "the connection breaks, so the client sees a failed request");
  } finally {
    Object.assign(prisma!.containerMetricsHourly, { findMany: original });
  }
});

test("the reading stops when the client leaves", async () => {
  calls.length = 0;
  const { prisma } = await import("../../src/db/client");
  const original = prisma!.containerMetricsHourly.findMany;
  Object.assign(prisma!.containerMetricsHourly, {
    findMany: async (args: Parameters<typeof original>[0]) => {
      await new Promise((r) => setTimeout(r, 20));
      return original(args);
    },
  });
  try {
    const gone = new AbortController();
    const res = await fetch(`${base}/api/hosts/local/containers/c1/metrics/history?days=90`, { signal: gone.signal });
    assert.equal(res.status, 200);
    gone.abort();
    await new Promise((r) => setTimeout(r, 300));
    const seen = calls.length;
    assert.ok(seen < 60, `stopped early, saw ${seen} of about 91 queries`);
    await new Promise((r) => setTimeout(r, 300));
    assert.equal(calls.length, seen, "no query after the client left");
  } finally {
    Object.assign(prisma!.containerMetricsHourly, { findMany: original });
  }
});
