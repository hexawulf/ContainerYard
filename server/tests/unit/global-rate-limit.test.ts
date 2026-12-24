import "./_testEnv";
import test from "node:test";
import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import express from "express";
import { globalRateLimiter } from "../../src/middleware/auth";

/**
 * The global limiter allows more requests for signed-in sessions. Both kinds
 * come from the same address, so each needs its own counter: dashboard polling
 * must not use up what the same client may request anonymously after logout.
 * Signed-in requests are counted per account.
 */

test("signed-in requests do not use up the anonymous allowance of the same address", async (t) => {
  const app = express();
  app.use((req, _res, next) => {
    const user = req.get("x-test-user");
    (req as unknown as { session: unknown }).session = user ? { user: { id: user } } : {};
    next();
  });
  app.use(globalRateLimiter);
  app.get("/", (_req, res) => {
    res.end("ok");
  });
  const server = app.listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  t.after(() => server.close());
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
  const limits = async (user?: string) => {
    const res = await fetch(url, { headers: user ? { "x-test-user": user } : {} });
    await res.text();
    const m = /limit=(\d+), remaining=(\d+)/.exec(res.headers.get("ratelimit") ?? "");
    assert.ok(m, "the limiter answers with a RateLimit header");
    return { limit: Number(m[1]), remaining: Number(m[2]) };
  };

  for (let i = 1; i <= 3; i++) {
    assert.deepEqual(await limits("u1"), { limit: 10000, remaining: 10000 - i });
  }
  assert.deepEqual(await limits(), { limit: 1000, remaining: 999 });
  assert.deepEqual(await limits(), { limit: 1000, remaining: 998 });
  // A second account on the same address has a counter of its own: one user must not lock out another.
  assert.deepEqual(await limits("u2"), { limit: 10000, remaining: 9999 });
});
