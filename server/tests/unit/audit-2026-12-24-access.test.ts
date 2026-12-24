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

});

describe("first administrator", () => {
  /** Runs seed.js on a new database in the temp folder; returns its output and the stored accounts. */
  async function seed(env: Record<string, string>) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cy-seed-"));
    const url = `file:${dir}/app.db`;
    const options = { cwd: dir, encoding: "utf8" as const, env: { PATH: process.env.PATH, HOME: dir, DATABASE_URL: url, ...env } };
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

});
