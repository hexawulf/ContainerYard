/** docker/entrypoint.mjs: what it refuses, what it runs, and what it prints. */
import { test, describe, after } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const SECRET = "s3cret-value-that-must-not-show-".padEnd(48, "x");
const good: Record<string, string> = {
  SESSION_SECRET: SECRET,
  DATABASE_URL: "file:./data/app.db?connection_limit=1",
  REDIS_URL: `redis://:${SECRET}@redis:6379/0`,
  REDIS_PASSWORD: SECRET,
  ALLOWED_ORIGINS: "https://example.com",
  ADMIN_EMAIL: "admin@example.com",
  ADMIN_PASSWORD: SECRET,
};

const temp: string[] = [];
after(() => temp.forEach((dir) => fs.rmSync(dir, { recursive: true })));

/** Runs the entrypoint in a folder where Prisma, the seed and the server only say that they ran. */
function start(change: Record<string, string | undefined> = {}, broken = "") {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cy-entrypoint-"));
  temp.push(dir);
  const say = (file: string, name: string) => {
    fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    fs.writeFileSync(
      path.join(dir, file),
      `console.log("RAN ${name}", ...process.argv.slice(2)); ${name === broken ? "process.exit(3)" : ""}`,
    );
  };
  say("node_modules/prisma/build/index.js", "prisma");
  say("server/prisma/seed.js", "seed");
  say("dist/index.js", "server");
  fs.writeFileSync(path.join(dir, "package.json"), '{"type":"module"}');
  fs.mkdirSync(path.join(dir, "docker"));
  fs.copyFileSync(path.resolve("docker/entrypoint.mjs"), path.join(dir, "docker/entrypoint.mjs"));
  const env = Object.fromEntries(Object.entries({ ...good, ...change }).filter(([, v]) => v !== undefined)) as Record<
    string,
    string
  >;
  const r = spawnSync(process.execPath, ["docker/entrypoint.mjs"], {
    cwd: dir,
    env,
    encoding: "utf8",
    timeout: 20_000,
  });
  const out = r.stdout + r.stderr;
  assert.ok(!out.includes("s3cret-value"), `a secret was printed:\n${out}`);
  return { status: r.status, out, ran: Array.from(out.matchAll(/^RAN (\w+)/gm), (m) => m[1]), dir };
}

describe("entrypoint", () => {
  test("pushes the schema, seeds and starts the server, in this order", () => {
    const r = start();
    assert.equal(r.status, 0, r.out);
    assert.deepEqual(r.ran, ["prisma", "seed", "server"]);
    assert.match(r.out, /RAN prisma db push --skip-generate --schema=server\/prisma\/schema\.prisma/);
    assert.ok(fs.existsSync(path.join(r.dir, "data")), "the database directory is made, without the query part");
  });

  test("CY_SKIP_DB_PUSH=1 starts the server only", () => {
    assert.deepEqual(start({ CY_SKIP_DB_PUSH: "1" }).ran, ["server"]);
  });

  test("a failed schema push or seed stops the start", () => {
    const push = start({}, "prisma");
    assert.deepEqual([push.status, push.ran], [1, ["prisma"]]);
    assert.match(push.out, /prisma db push failed \(exit code 3\)/);
    const seed = start({}, "seed");
    assert.deepEqual([seed.status, seed.ran], [1, ["prisma", "seed"]]);
  });

  test("ADMIN_PASSWORD may be missing after the first start", () => {
    assert.equal(start({ ADMIN_PASSWORD: undefined }).status, 0);
  });

  const refused: Array<[string, Record<string, string | undefined>, RegExp]> = [
    [
      "a missing variable",
      { SESSION_SECRET: undefined, ADMIN_EMAIL: "" },
      /Missing required environment variable\(s\): SESSION_SECRET ADMIN_EMAIL\./,
    ],
    ["a short SESSION_SECRET", { SESSION_SECRET: "s3cret-value" }, /SESSION_SECRET must be at least 32 characters/],
    ["a short ADMIN_PASSWORD", { ADMIN_PASSWORD: "s3cret" }, /ADMIN_PASSWORD must be at least 12 characters/],
    [
      "the example SESSION_SECRET",
      { SESSION_SECRET: "Change-Me-to-a-random-string-of-at-least-32" },
      /SESSION_SECRET is still set to the \.env\.example placeholder/,
    ],
    [
      "the example ADMIN_PASSWORD",
      { ADMIN_PASSWORD: "change-me-please" },
      /ADMIN_PASSWORD is still set to the \.env\.example placeholder/,
    ],
    [
      "the example REDIS_PASSWORD",
      { REDIS_PASSWORD: "change-me-redis-password" },
      /REDIS_PASSWORD is still set to the \.env\.example placeholder/,
    ],
    [
      "the example password in REDIS_URL",
      { REDIS_URL: "redis://:CHANGE-ME-x@redis:6379/0" },
      /REDIS_URL still contains the \.env\.example placeholder/,
    ],
  ];
  for (const [name, change, message] of refused) {
    test(`refuses ${name}`, () => {
      const r = start(change);
      assert.equal(r.status, 1);
      assert.deepEqual(r.ran, [], "nothing may run before the checks");
      assert.match(r.out, message);
    });
  }
});
