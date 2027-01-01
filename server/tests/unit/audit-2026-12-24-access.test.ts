/** Findings of the audit of 2026-12-24 in caching, new sessions, development mode and the first account. */
import "./_testEnv";
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import express from "express";
import { listen } from "./_http";

const root = path.resolve(import.meta.dirname, "../../..");

describe("browser and proxy", () => {
  test("WEB-005: API answers may not be stored", async () => {
    const { applyRequestPipeline } = await import("../../src/middleware/requestPipeline");
    const app = express();
    applyRequestPipeline(app, (req, _res, next) => {
      Object.assign(req, { session: {} });
      next();
    });
    app.get("/api/x", (_req, res) => void res.json({}));
    app.get("/page", (_req, res) => void res.json({}));
    app.get("/api/stream", (_req, res) => void res.setHeader("Cache-Control", "no-cache, no-transform").end());
    const url = await listen(app);
    assert.equal((await fetch(`${url}/api/x`)).headers.get("cache-control"), "private, no-store");
    assert.equal((await fetch(`${url}/api/stream`)).headers.get("cache-control"), "no-cache, no-transform");
    assert.equal((await fetch(`${url}/page`)).headers.get("cache-control"), null);
  });

  test("INFRA-002: one network can open 300 new sessions, and a known session is not limited", async () => {
    const { createAuthRouter } = await import("../../src/routes/auth");
    const app = express();
    app.set("trust proxy", true);
    app.use((req, _res, next) => {
      Object.assign(req, { session: { csrfToken: req.get("x-known"), cookie: {} } });
      next();
    });
    app.use("/auth", createAuthRouter());
    const url = await listen(app);
    const csrf = async (ip: string, headers: Record<string, string> = {}) =>
      (await fetch(`${url}/auth/csrf`, { headers: { "x-forwarded-for": ip, ...headers } })).status;
    let stored = 0;
    for (let i = 0; i < 400; i++) if ((await csrf(`2001:db8:1:${i.toString(16)}::1`)) === 200) stored++;
    assert.equal(stored, 300);
    assert.equal(await csrf("2001:db8:1::1", { "x-known": "1" }), 200);
    assert.equal(await csrf("2001:db8:2::1"), 200);
  });
});

describe("development mode", () => {
  test("AUTHN-005: only client code is served, not what lies next to it", async (t) => {
    const { createServer } = await import("vite");
    const vite = await createServer({
      configFile: path.join(root, "vite.config.ts"),
      logLevel: "silent",
      server: { middlewareMode: true, hmr: false, ws: false },
      appType: "custom",
      optimizeDeps: { noDiscovery: true, include: [] },
      cacheDir: fs.mkdtempSync(path.join(os.tmpdir(), "cy-vite-")),
    });
    t.after(() => vite.close());
    const url = await listen(vite.middlewares);
    const status = async (file: string) => (await fetch(`${url}/@fs${path.join(root, file)}?raw`)).status;
    assert.equal(await status("server/prisma/schema.prisma"), 403, "a file next to the database");
    assert.equal(await status("package.json"), 403);
    assert.equal(await status("shared/schema.ts"), 200);
    assert.equal((await fetch(`${url}/src/lib/utils.ts`)).status, 200);
    const deny = vite.config.server.fs.deny.join(" ");
    for (const pattern of ["crt", "pem", "key", "*.db", "**/.*"]) assert.ok(deny.includes(pattern), pattern);
  });
});

describe("first administrator", () => {
  /** Runs seed.js on a new database in the temp folder; returns its output and the stored accounts. */
  async function seed(env: Record<string, string>) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cy-seed-"));
    const url = `file:${dir}/app.db`;
    const options = {
      cwd: dir,
      encoding: "utf8" as const,
      env: { PATH: process.env.PATH, HOME: dir, DATABASE_URL: url, ...env },
    };
    const prisma = path.join(root, "node_modules/prisma/build/index.js");
    const schema = path.join(root, "server/prisma/schema.prisma");
    const push = spawnSync(process.execPath, [prisma, "db", "push", "--skip-generate", "--schema", schema], options);
    assert.equal(push.status, 0, push.stderr);
    const run = spawnSync(process.execPath, [path.join(root, "server/prisma/seed.js")], options);
    const { PrismaClient } = await import("@prisma/client");
    const client = new PrismaClient({ datasourceUrl: url });
    const users = await client.user.findMany();
    await client.$disconnect();
    return { status: run.status, output: run.stdout + run.stderr, users };
  }

  test("CRYPTO-001: the published example password is refused before it is stored", async () => {
    const example = /^ADMIN_PASSWORD=(\S+)/m.exec(fs.readFileSync(path.join(root, ".env.example"), "utf8"));
    assert.ok(example);
    const { isPlaceholderSecret } = await import("../../src/lib/placeholderSecrets");
    assert.ok(isPlaceholderSecret(example[1]), "the server refuses the same value");
    for (const ADMIN_PASSWORD of [example[1], "short"]) {
      const { status, users } = await seed({ ADMIN_EMAIL: "admin@example.invalid", ADMIN_PASSWORD });
      assert.equal(status, 1);
      assert.equal(users.length, 0);
    }
  });

  test("AUTHN-007: the address is stored in lower case, and the log does not show it", async () => {
    const { status, output, users } = await seed({
      ADMIN_EMAIL: "Admin@Example.invalid",
      ADMIN_PASSWORD: "long-enough-password-1",
    });
    assert.equal(status, 0, output);
    assert.equal(users[0].email, "admin@example.invalid");
    assert.doesNotMatch(output, /@/);
  });
});
