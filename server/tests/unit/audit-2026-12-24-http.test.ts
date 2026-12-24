/** Regression tests for the security audit of 2026-12-24: requests, sessions, streams, routes. */
import "./_testEnv";
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import zlib from "node:zlib";
import express from "express";
import { createExpressErrorHandler } from "../../src/lib/httpError";
import { listen } from "./_http";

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
    fetch(url, { method: "POST", body, headers: { "content-type": "application/json", "x-csrf-token": "t", ...headers } });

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
