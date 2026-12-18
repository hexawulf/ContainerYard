import "./_testEnv";
import test from "node:test";
import assert from "node:assert/strict";
import type { Application, Request, Response } from "express";
import { registerMetrics } from "../../src/metrics";
import { env } from "../../src/config/env";

/**
 * Runbook §5.2: /metrics without METRICS_TOKEN answers 404 instead of being
 * public. With the token set, the x-metrics-token header is still required.
 */

type Handler = (req: Request, res: Response) => Promise<void>;

function captureHandler(): Handler {
  let handler: Handler | null = null;
  const fakeApp = {
    get: (path: string, h: Handler) => {
      if (path === "/metrics") handler = h;
    },
  } as unknown as Application;
  registerMetrics(fakeApp);
  assert.ok(handler, "registerMetrics must mount /metrics");
  return handler;
}

function fakeRes() {
  const res = {
    statusCode: 200,
    body: undefined as unknown,
    headers: {} as Record<string, string>,
    status(code: number) {
      this.statusCode = code;
      return this;
    },
    json(payload: unknown) {
      this.body = payload;
      return this;
    },
    set(key: string, value: string) {
      this.headers[key] = value;
      return this;
    },
    send(payload: unknown) {
      this.body = payload;
      return this;
    },
  };
  return res;
}

function fakeReq(token?: string): Request {
  return { get: (name: string) => (name.toLowerCase() === "x-metrics-token" ? token : undefined) } as unknown as Request;
}

test("metrics: without METRICS_TOKEN the endpoint answers 404", async () => {
  const saved = env.METRICS_TOKEN;
  delete env.METRICS_TOKEN;
  try {
    const handler = captureHandler();
    const res = fakeRes();
    await handler(fakeReq(), res as unknown as Response);
    assert.equal(res.statusCode, 404);
  } finally {
    if (saved !== undefined) env.METRICS_TOKEN = saved;
  }
});

test("metrics: with METRICS_TOKEN a wrong or missing header is refused", async () => {
  const saved = env.METRICS_TOKEN;
  env.METRICS_TOKEN = "test-secret-token";
  try {
    const handler = captureHandler();
    const noHeader = fakeRes();
    await handler(fakeReq(), noHeader as unknown as Response);
    assert.notEqual(noHeader.statusCode, 200);
    const wrong = fakeRes();
    await handler(fakeReq("wrong-token"), wrong as unknown as Response);
    assert.notEqual(wrong.statusCode, 200);
  } finally {
    if (saved === undefined) delete env.METRICS_TOKEN;
    else env.METRICS_TOKEN = saved;
  }
});

test("metrics: with METRICS_TOKEN the right header serves metrics", async () => {
  const saved = env.METRICS_TOKEN;
  env.METRICS_TOKEN = "test-secret-token";
  try {
    const handler = captureHandler();
    const res = fakeRes();
    await handler(fakeReq("test-secret-token"), res as unknown as Response);
    assert.equal(res.statusCode, 200);
    assert.ok(typeof res.body === "string" && res.body.length > 0);
  } finally {
    if (saved === undefined) delete env.METRICS_TOKEN;
    else env.METRICS_TOKEN = saved;
  }
});
