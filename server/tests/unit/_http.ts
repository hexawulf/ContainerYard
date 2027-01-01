/** Small HTTP helpers for the route and stream tests. */
import http from "node:http";
import type { AddressInfo } from "node:net";
import { after } from "node:test";
import assert from "node:assert/strict";
import express from "express";

const closers: Array<() => void> = [];
after(() => closers.forEach((close) => close()));

/** Starts a server on a free port; it is closed when the test file ends. */
export async function listen(handler: http.RequestListener): Promise<string> {
  const server = http.createServer(handler);
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  closers.push(() => {
    server.closeAllConnections();
    server.close();
  });
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

export async function until(done: () => boolean, what = "condition", ms = 5000): Promise<void> {
  const end = Date.now() + ms;
  while (!done() && Date.now() < end) await new Promise((r) => setTimeout(r, 5));
  assert.ok(done(), `${what}: not met within ${ms} ms`);
}

export interface TestUser {
  id: string;
  role: "ADMIN" | "VIEWER";
  email?: string;
}

/** An app with a signed-in user, as the routers expect it. */
export function appAs(user: TestUser) {
  const app = express();
  app.use(express.json({ limit: "1mb" }));
  app.use((req, res, next) => {
    Object.assign(req, { session: { user: { email: `${user.id}@example.invalid`, ...user } } });
    res.locals.sessionVerified = true;
    next();
  });
  return app;
}

/** Runs `fn` with some methods of an object replaced, and puts them back. */
export async function withPatched<T extends object>(
  target: T,
  patch: Record<string, unknown>,
  fn: () => Promise<void>,
): Promise<void> {
  const record = target as Record<string, unknown>;
  const own = Object.keys(patch).map((k) => [k, Object.hasOwn(record, k), record[k]] as const);
  Object.assign(record, patch);
  try {
    await fn();
  } finally {
    for (const [k, had, value] of own) {
      if (had) record[k] = value;
      else delete record[k];
    }
  }
}
