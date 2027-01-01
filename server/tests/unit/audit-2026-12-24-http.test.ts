/** Regression tests for the security audit of 2026-12-24: requests, sessions, streams, routes. */
import "./_testEnv";
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import express, { type Request } from "express";
import { createExpressErrorHandler } from "../../src/lib/httpError";
import type { FollowContext } from "../../src/routes/hostLogShared";
import { appAs, listen, until, withPatched } from "./_http";

describe("request pipeline", () => {
  async function pipelineApp(csrfToken = "t") {
    const { applyRequestPipeline } = await import("../../src/middleware/requestPipeline");
    const app = express();
    applyRequestPipeline(app, (req, _res, next) => {
      Object.assign(req, { session: { csrfToken } });
      next();
    });
    let parsed = 0;
    app.post("/api/echo", (req, res) => {
      parsed++;
      res.json({ keys: Object.keys(req.body ?? {}).length });
    });
    app.use(createExpressErrorHandler());
    return { url: await listen(app), parsed: () => parsed };
  }
  const post = (url: string, body: BodyInit, headers: Record<string, string> = {}) =>
    fetch(url, {
      method: "POST",
      body,
      headers: { "content-type": "application/json", "x-csrf-token": "t", ...headers },
    });

  test("API-001: a compressed body is refused before it is unpacked", async () => {
    const { url, parsed } = await pipelineApp();
    const bomb = zlib.gzipSync(`[${"[],".repeat(300_000)}0]`);
    assert.ok(bomb.length < 2000);
    const res = await post(`${url}/api/echo`, bomb, { "content-encoding": "gzip" });
    assert.equal(res.status, 415);
    assert.equal(parsed(), 0);
  });

  test("API-001: a large body gets 413, a normal one is read", async () => {
    const { url } = await pipelineApp();
    assert.equal((await post(`${url}/api/echo`, JSON.stringify({ a: "x".repeat(70_000) }))).status, 413);
    const ids = Array.from({ length: 100 }, (_, i) => `sha256:${String(i).padStart(64, "0")}`);
    assert.deepEqual(await (await post(`${url}/api/echo`, JSON.stringify({ ids }))).json(), { keys: 1 });
  });

  test("API-001: a request over its limit or without a CSRF token costs no parsing", async () => {
    const { url } = await pipelineApp();
    // Broken JSON: a 400 would mean the parser ran first.
    assert.equal((await post(`${url}/api/echo`, "{", { "x-csrf-token": "wrong" })).status, 403);
    assert.equal((await post(`${url}/`, "{")).status, 404);
    let last = await post(`${url}/api/echo`, "{");
    assert.equal(last.status, 400);
    assert.match(last.headers.get("ratelimit") ?? "", /remaining=\d+/, "a broken body is counted");
    for (let i = 0; i < 1000 && last.status !== 429; i++) last = await post(`${url}/api/echo`, "{");
    assert.equal(last.status, 429);
  });
});

async function db() {
  const { prisma } = await import("../../src/db/client");
  assert.ok(prisma);
  return prisma;
}

describe("sign-in", () => {
  /** The real auth router and limiters behind a proxy header, without accounts. */
  async function authApp(session: () => Record<string, unknown> = () => ({})) {
    const { createAuthRouter } = await import("../../src/routes/auth");
    const app = express();
    app.set("trust proxy", 1);
    app.use(express.json());
    app.use((req, _res, next) => {
      Object.assign(req, { session: session() });
      next();
    });
    app.use("/api/auth", createAuthRouter());
    app.use(createExpressErrorHandler());
    return listen(app);
  }

  test("AUTHN-001: a login flood from one IPv6 /48 is cut off", async () => {
    const prisma = await db();
    const url = await authApp();
    await withPatched(prisma.user, { findUnique: async () => null }, () =>
      withPatched(prisma.auditLog, { create: async () => ({}) }, async () => {
        const answers = await Promise.all(
          Array.from({ length: 60 }, async (_, i) => {
            const res = await fetch(`${url}/api/auth/login`, {
              method: "POST",
              headers: { "content-type": "application/json", "x-forwarded-for": `2001:db8:7:${i.toString(16)}::1` },
              body: JSON.stringify({ email: "a@example.invalid", password: "wrong-password" }),
            });
            await res.text();
            return res.status;
          }),
        );
        const count = (status: number) => answers.filter((s) => s === status).length;
        assert.equal(count(429), 10, "the /48 has a limit of 50");
        assert.ok(count(503) > 0, "more than a few at once are told to wait");
        assert.ok(count(401) >= 2 && count(401) <= 25, `only a few reach bcrypt, got ${count(401)}`);
      }),
    );
  });

  test("AUTHN-002: a login ends after seven days, however much it is used", async () => {
    const prisma = await db();
    const { sessionStillStored } = await import("../../src/lib/sseGuard");
    const user = { id: "age", email: "age@example.invalid", role: "VIEWER", sessionVersion: 0 };
    const day = 24 * 60 * 60 * 1000;
    const stored: Record<string, unknown> = { user, loginAt: Date.now() - 6 * day };
    let destroyed = 0;
    const url = await authApp(() => Object.assign(stored, { destroy: (cb: () => void) => (destroyed++, cb()) }));
    await withPatched(prisma.user, { findUnique: async () => user }, async () => {
      assert.equal((await fetch(`${url}/api/auth/me`)).status, 200);
      stored.loginAt = Date.now() - 8 * day;
      assert.equal((await fetch(`${url}/api/auth/me`)).status, 401);
      assert.equal(destroyed, 1);
      delete stored.loginAt; // signed in before this version
      assert.equal((await fetch(`${url}/api/auth/me`)).status, 200);
      assert.ok(Date.now() - (stored.loginAt as unknown as number) < 5000);
    });
    const req = {
      sessionID: "s",
      sessionStore: {
        get: (_: string, cb: (e: null, d: unknown) => void) => cb(null, { loginAt: Date.now() - 8 * day }),
      },
    };
    assert.equal(await sessionStillStored(req as unknown as Request), false, "an open stream ends too");
  });

  test("AUTHN-006: signing out removes the cookie from the browser", async () => {
    const prisma = await db();
    const user = { id: "out", email: "out@example.invalid", role: "VIEWER", sessionVersion: 0 };
    const url = await authApp(() => ({ user, destroy: (cb: () => void) => cb() }));
    await withPatched(prisma.user, { findUnique: async () => user }, async () => {
      const res = await fetch(`${url}/api/auth/logout`, { method: "POST" });
      assert.equal(res.status, 200);
      assert.match(res.headers.get("set-cookie") ?? "", /Expires=Thu, 01 Jan 1970.*; Secure/);
    });
  });
});

describe("live streams", () => {
  test("AUTHN-003: a stream opened by a GET with a body frees its slot when the client leaves", async () => {
    const { followLocalFile } = await import("../../src/routes/hostLogFollowLocal");
    const { getActiveSseStreamCount } = await import("../../src/lib/sseGuard");
    const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "cy-audit-")), "a.log");
    fs.writeFileSync(file, "line\n");
    const app = appAs({ id: "body", role: "ADMIN" });
    app.get("/", (req, res) =>
      followLocalFile(
        {
          req,
          res,
          hostId: "local",
          name: "a",
          options: { tail: 5 },
          keep: () => true,
          heartbeatMs: 60_000,
          checkSseSession: async () => true,
        } as unknown as FollowContext,
        file,
      ),
    );
    const url = await listen(app);
    const request = http.request(url, {
      method: "GET",
      headers: { "content-type": "application/json", "content-length": 2 },
    });
    request.on("error", () => undefined);
    request.end("{}");
    await until(() => getActiveSseStreamCount("body") === 1, "the stream is open");
    await new Promise((r) => setTimeout(r, 50));
    request.destroy();
    await until(() => getActiveSseStreamCount("body") === 0, "the slot is free");
  });

  test("AUTHN-004: a session store that does not answer ends the stream", async () => {
    const { sessionStillStored } = await import("../../src/lib/sseGuard");
    const req = { sessionID: "s", sessionStore: { get: () => undefined } } as unknown as Request;
    const answer = await Promise.race([
      sessionStillStored(req, 50),
      new Promise((r) => setTimeout(() => r("no answer"), 1000)),
    ]);
    assert.equal(answer, false);
  });
});
