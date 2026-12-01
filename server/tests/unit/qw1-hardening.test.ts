import "./_testEnv";
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import express from "express";
import { buildCsp } from "../../src/lib/csp";
import { validateWebhookUrl, WebhookBlockedError } from "../../src/lib/safeWebhook";
import { actionRateLimiter } from "../../src/routes/actions";
import { nonApiErrorTextHandler } from "../../src/lib/httpError";

const ENV_MODULE = pathToFileURL(
  path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../src/config/env.ts"),
).href;

test("CSP includes form-action 'self' and script-src-attr 'none' in both Firebase off and on modes", () => {
  const off = buildCsp({ NODE_ENV: "production" });
  assert.ok(off && typeof off === "object");
  assert.deepEqual(off.directives.formAction, ["'self'"]);
  assert.deepEqual(off.directives.scriptSrcAttr, ["'none'"]);

  const on = buildCsp({
    NODE_ENV: "production",
    FIREBASE_ENABLED: "true",
    FIREBASE_PROJECT_ID: "cy-test",
    FIREBASE_CLIENT_API_KEY: "test-key",
    FIREBASE_CLIENT_AUTH_DOMAIN: "cy-test.firebaseapp.com",
    FIREBASE_CLIENT_APP_ID: "1:123:web:abc",
    FIREBASE_ALLOWED_EMAILS: "ops@example.com",
  });
  assert.ok(on && typeof on === "object");
  assert.deepEqual(on.directives.formAction, ["'self'"]);
  assert.deepEqual(on.directives.scriptSrcAttr, ["'none'"]);
});

test("safeWebhook blocks NAT64, 6to4, IPv4-compatible IPv6, and hex IPv4-mapped metadata addresses", () => {
  const strict = { allowPrivate: false, allowedHosts: new Set<string>() };
  const allowPriv = { allowPrivate: true, allowedHosts: new Set<string>() };

  const alwaysBlockedUrls = [
    "http://[64:ff9b::a9fe:a9fe]/latest/meta-data/",
    "http://[64:ff9b:1::10.0.0.1]/",
    "http://[2002:a9fe:a9fe::]/",
    "http://[::169.254.169.254]/",
    "http://[::127.0.0.1]/",
    "http://[::ffff:a9fe:a9fe]/",
  ];

  for (const raw of alwaysBlockedUrls) {
    assert.throws(
      () => validateWebhookUrl(raw, strict),
      WebhookBlockedError,
      `strict policy must block ${raw}`,
    );
    assert.throws(
      () => validateWebhookUrl(raw, allowPriv),
      WebhookBlockedError,
      `allowPrivate policy must still block ${raw}`,
    );
  }
});

test("actionRateLimiter buckets IPv6 addresses by /64 prefix", async () => {
  const app = express();
  app.set("trust proxy", 1);
  app.post("/act", actionRateLimiter, (_req, res) => res.json({ ok: true }));

  const server = app.listen(0, "127.0.0.1");
  await new Promise<void>((r) => server.once("listening", r));
  const { port } = server.address() as { port: number };
  try {
    // 30 requests from 2001:db8:cafe:1234::1 should succeed
    for (let i = 0; i < 30; i++) {
      const res = await fetch(`http://127.0.0.1:${port}/act`, {
        method: "POST",
        headers: { "X-Forwarded-For": "2001:db8:cafe:1234::1" },
      });
      assert.equal(res.status, 200, `request ${i + 1} expected 200`);
    }
    // 31st request from a DIFFERENT host in the SAME /64 must hit 429
    const blocked = await fetch(`http://127.0.0.1:${port}/act`, {
      method: "POST",
      headers: { "X-Forwarded-For": "2001:db8:cafe:1234::dead:beef" },
    });
    assert.equal(blocked.status, 429);
  } finally {
    server.close();
  }
});

test("nonApiErrorTextHandler responds with text/plain rather than text/html", async () => {
  const app = express();
  app.get("/boom", () => {
    throw new Error("<img src=x onerror=alert(1)>");
  });
  app.use(nonApiErrorTextHandler);

  const server = app.listen(0, "127.0.0.1");
  await new Promise<void>((r) => server.once("listening", r));
  const { port } = server.address() as { port: number };
  try {
    const res = await fetch(`http://127.0.0.1:${port}/boom`);
    assert.equal(res.status, 500);
    assert.match(res.headers.get("content-type") ?? "", /^text\/plain\b/i);
  } finally {
    server.close();
  }
});

test("env.ts defaults COOKIE_SAMESITE to 'lax' when omitted", () => {
  const r = spawnSync(
    process.execPath,
    [
      "--import",
      "tsx",
      "--input-type=module",
      "-e",
      `const { env } = await import(${JSON.stringify(ENV_MODULE)}); console.log("SAMESITE=" + env.COOKIE_SAMESITE);`,
    ],
    {
      env: {
        PATH: process.env.PATH ?? "",
        HOME: process.env.HOME ?? "",
        SESSION_SECRET: "x".repeat(40),
        ALLOWED_ORIGINS: "https://example.com",
        REDIS_URL: "redis://:dummy-pass@redis:6379/0",
        ADMIN_EMAIL: "admin@example.com",
      },
      encoding: "utf8",
      timeout: 30_000,
    },
  );
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /SAMESITE=lax/);
});
