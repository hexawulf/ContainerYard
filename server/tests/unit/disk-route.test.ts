/**
 * Disk usage and image clean-up, end to end: Express router → role check →
 * diskUsage.ts → real dockerode → fake Docker Engine on a Unix socket. No test
 * here talks to the Docker of the machine it runs on.
 */
import "./_testEnv";
import { after, before, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";
import express, { type NextFunction, type Request, type Response } from "express";
import type { DanglingImages, DiskUsage, ImageCleanupResult } from "@shared/monitoring";
import { errorInfo } from "../../src/lib/httpError";
import { startFakeDockerEngine, type FakeEngine, type FakeImage } from "./_fakeDockerEngine";

const id = (c: string) => `sha256:${c.repeat(64)}`;
const [OLD, NEW, USED, NAMED, PARENT] = ["a", "b", "c", "d", "e"].map(id);

interface AuditRow {
  action: string;
  outcome: string;
  hostId: string | null;
  target: string | null;
  detail: string | null;
}

let engine: FakeEngine;
let server: http.Server;
let base: string;
const audits: AuditRow[] = [];

before(async () => {
  engine = await startFakeDockerEngine([{ id: "c1", name: "stopped-job", image: USED, state: "exited" }]);
  process.env.DOCKER_HOST = `unix://${engine.socketPath}`;
  process.env.CY_LOCAL_HOST_ID = "local";
  process.env.CY_REMOTE_HOSTS = JSON.stringify([{ id: "nas", name: "NAS", cadvisorUrl: "http://192.0.2.10:8080" }]);
  const { diskRouter } = await import("../../src/routes/disk");
  const { prisma } = await import("../../src/db/client");
  assert.ok(prisma);
  Object.assign(prisma.auditLog, {
    create: async ({ data }: { data: AuditRow }) => {
      audits.push(data);
      return { ...data, id: audits.length };
    },
    update: async ({ where, data }: { where: { id: number }; data: Partial<AuditRow> }) =>
      Object.assign(audits[where.id - 1], data),
  });
  Object.assign(prisma.user, {
    findUnique: async ({ where }: { where: { id: string } }) => ({
      id: where.id,
      email: "x@example.invalid",
      role: where.id.split("-")[1],
      sessionVersion: 0,
    }),
  });
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    const role = req.headers["x-test-role"];
    Object.assign(req, {
      // The limits count per account: one account per caller address.
      session: role
        ? { user: { id: `u-${String(role)}-${req.ip}`, email: "x@example.invalid", role, sessionVersion: 0 } }
        : {},
    });
    next();
  });
  app.set("trust proxy", true);
  app.use("/api/hosts", diskRouter);
  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    const info = errorInfo(err);
    res.status(info.status ?? 500).json({ error: info.message });
  });
  server = http.createServer(app);
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/hosts`;
});

after(async () => {
  await new Promise<void>((r) => server.close(() => r()));
  await engine.close();
});

const IMAGES: FakeImage[] = [
  { id: NEW, created: 2_000, size: 500, sharedSize: 100, parentId: PARENT },
  { id: OLD, created: 1_000, size: 300, sharedSize: 300 },
  { id: USED, created: 500, size: 900 },
  { id: NAMED, created: 400, size: 900, tags: ["app:1"] },
];

beforeEach(() => {
  audits.length = 0;
  engine.requests.length = 0;
  engine.images.clear();
  for (const image of IMAGES) engine.images.set(image.id, { ...image });
});

// A new client address per request keeps the rate limit out of the other tests.
let address = 0;
async function call(method: "GET" | "POST", path: string, role?: "ADMIN" | "VIEWER", body?: unknown, ip?: string) {
  address += 1;
  const res = await fetch(`${base}${path}`, {
    method,
    headers: {
      "Content-Type": "application/json",
      "X-Forwarded-For": ip ?? `198.51.100.${address}`,
      ...(role ? { "x-test-role": role } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: res.status, body: (await res.json()) as unknown };
}
const cleanup = async (ids: string[]) => {
  const res = await call("POST", "/local/images/cleanup", "ADMIN", { ids });
  assert.equal(res.status, 200);
  return (res.body as { results: ImageCleanupResult[] }).results;
};

test("the preview lists images without a name and without a container, oldest first", async () => {
  const { status, body } = await call("GET", "/local/images/dangling", "ADMIN");
  assert.equal(status, 200);
  const preview = body as DanglingImages;
  assert.equal(preview.total, 2);
  assert.deepEqual(preview.images, [
    { id: OLD, createdAt: new Date(1_000_000).toISOString(), size: 300, uniqueSize: 0 },
    { id: NEW, createdAt: new Date(2_000_000).toISOString(), size: 500, uniqueSize: 400 },
  ]);
});

test("the clean-up removes exactly the ids of the request: no other image, no parent, no prune, no volume", async () => {
  engine.images.set(PARENT, { id: PARENT, created: 100 });
  assert.deepEqual(await cleanup([NEW]), [{ id: NEW, outcome: "removed" }]);
  assert.deepEqual(Array.from(engine.images.keys()).sort(), [OLD, USED, NAMED, PARENT].sort());

  const writes = engine.requests.filter((r) => r.method !== "GET");
  assert.deepEqual(
    writes.map((r) => `${r.method} ${decodeURIComponent(r.path)}`),
    [`DELETE /images/${NEW}`],
  );
  assert.notEqual(writes[0].query.get("force"), "true");
  assert.equal(
    engine.requests.some((r) => /prune|volumes/.test(r.path)),
    false,
  );
  assert.deepEqual(
    audits.map((a) => [a.action, a.outcome, a.hostId, a.target]),
    [["image.remove", "success", "local", NEW]],
  );
});

test("an image that changed since the preview stays, and the answer says why", async () => {
  engine.images.set(OLD, { id: OLD, tags: ["rescued:1"] });
  engine.images.set(NEW, { id: NEW, removeStatus: 409 });
  const gone = id("f");
  const results = await cleanup([OLD, USED, gone, NEW]);
  assert.deepEqual(
    results.map((r) => r.outcome),
    ["skipped", "skipped", "skipped", "skipped"],
  );
  assert.match(results[0].reason!, /has a name/);
  assert.match(results[1].reason!, /container uses it/);
  assert.match(results[2].reason!, /already gone/);
  assert.match(results[3].reason!, /in use/);
  assert.ok(engine.images.has(OLD) && engine.images.has(USED) && engine.images.has(NEW));
  // Only the conflict got as far as a DELETE.
  assert.equal(engine.requests.filter((r) => r.method === "DELETE").length, 1);
  assert.deepEqual(
    audits.map((a) => a.outcome),
    ["failure", "failure", "failure", "failure"],
  );
});

test("a Docker error on one image does not stop the others", async () => {
  engine.images.set(OLD, { id: OLD, removeStatus: 500 });
  assert.deepEqual(
    (await cleanup([OLD, NEW])).map((r) => r.outcome),
    ["failed", "removed"],
  );
});

test("names, prefixes, duplicates, empty and oversized lists are refused before Docker is asked", async () => {
  const many = Array.from({ length: 101 }, (_, i) => `sha256:${i.toString(16).padStart(64, "0")}`);
  for (const body of [
    {},
    { ids: [] },
    { ids: ["app:1"] },
    { ids: ["sha256:aaaa"] },
    { ids: [`${OLD}/json`] },
    { ids: [OLD, OLD] },
    { ids: many },
    { ids: [OLD], force: true },
  ]) {
    const res = await call("POST", "/local/images/cleanup", "ADMIN", body);
    assert.equal(res.status, 400, JSON.stringify(body).slice(0, 80));
  }
  assert.equal(engine.requests.length, 0);
});

test("only an ADMIN gets in; a refused clean-up is audited", async () => {
  for (const path of ["/local/disk", "/local/images/dangling"]) {
    assert.equal((await call("GET", path)).status, 401);
    assert.equal((await call("GET", path, "VIEWER")).status, 403);
  }
  assert.equal((await call("POST", "/local/images/cleanup", undefined, { ids: [OLD] })).status, 401);
  assert.equal((await call("POST", "/local/images/cleanup", "VIEWER", { ids: [OLD] })).status, 403);
  assert.equal(engine.requests.length, 0);
  assert.deepEqual(
    audits.map((a) => [a.action, a.outcome]),
    [["image.remove", "denied"]],
  );
});

test("hosts without a Docker socket answer 501, unknown hosts 404", async () => {
  assert.equal((await call("GET", "/nas/disk", "ADMIN")).status, 501);
  assert.equal((await call("GET", "/nas/images/dangling", "ADMIN")).status, 501);
  assert.equal((await call("POST", "/nas/images/cleanup", "ADMIN", { ids: [OLD] })).status, 501);
  assert.equal((await call("GET", "/nope/disk", "ADMIN")).status, 404);
});

test("the clean-up is limited to ten requests a minute", async () => {
  const codes: number[] = [];
  for (let i = 0; i < 11; i++)
    codes.push((await call("POST", "/local/images/cleanup", "ADMIN", {}, "203.0.113.9")).status);
  assert.deepEqual(codes, [...Array<number>(10).fill(400), 429]);
});

test("disk usage: totals from a new engine and sums from an old one give the same shape", async () => {
  engine.diskUsage = {
    ImageUsage: { ActiveCount: 6, TotalCount: 18, TotalSize: 1000, Reclaimable: 700 },
    ContainerUsage: { TotalCount: 3, TotalSize: 80, Reclaimable: 50 },
    VolumeUsage: { ActiveCount: 1, TotalCount: 2, TotalSize: 40, Reclaimable: 30 },
    BuildCacheUsage: { TotalCount: 9, TotalSize: 200, Reclaimable: 150 },
    Containers: [{ State: "running" }, { State: "exited" }, { State: "paused" }],
  };
  const { status, body } = await call("GET", "/local/disk", "ADMIN");
  assert.equal(status, 200);
  assert.deepEqual(body as DiskUsage, {
    images: { total: 18, active: 6, size: 1000, reclaimable: 700 },
    containers: { total: 3, active: 2, size: 80, reclaimable: 50 },
    volumes: { total: 2, active: 1, size: 40, reclaimable: 30 },
    buildCache: { total: 9, active: null, size: 200, reclaimable: 150 },
  });

  const { normalizeDiskUsage } = await import("../../src/services/diskUsage");
  assert.deepEqual(
    normalizeDiskUsage({
      LayersSize: 1000,
      Images: [
        { Size: 600, SharedSize: 200, Containers: 1 },
        { Size: 600, SharedSize: 200, Containers: 0 },
      ],
      Containers: [{ State: "running", SizeRw: 30 }, { State: "exited", SizeRw: 50 }, { State: "exited" }],
      Volumes: [
        { UsageData: { Size: 10, RefCount: 1 } },
        { UsageData: { Size: 30, RefCount: 0 } },
        { UsageData: { Size: -1, RefCount: -1 } },
      ],
      BuildCache: [{ Size: 50, InUse: true }, { Size: 150 }, { Size: 70, Shared: true }],
    }),
    {
      images: { total: 2, active: 1, size: 1000, reclaimable: 600 },
      containers: { total: 3, active: 1, size: 80, reclaimable: 50 },
      volumes: { total: 3, active: 1, size: 40, reclaimable: 30 },
      buildCache: { total: 3, active: 1, size: 200, reclaimable: 150 },
    },
  );
  // An engine without anything on it.
  assert.deepEqual(normalizeDiskUsage({ Images: null, Containers: null, Volumes: null, BuildCache: null }).images, {
    total: 0,
    active: 0,
    size: 0,
    reclaimable: 0,
  });
});
