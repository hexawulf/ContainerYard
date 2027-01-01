/** The SQLite database is used through one connection. */
import { test, after, before } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cy-db-client-"));
process.env.DATABASE_URL = `file:${path.join(dir, "app.db")}`;
let db: typeof import("../../src/db/client");
before(async () => {
  db = await import("../../src/db/client"); // reads DATABASE_URL when it loads
});
after(async () => {
  await db.prisma!.$disconnect();
  fs.rmSync(dir, { recursive: true });
});

test("queries at the same time share one connection", async () => {
  // Only the connection that made a temporary table can see it.
  await db.prisma!.$executeRawUnsafe("CREATE TEMP TABLE seen (id INTEGER)");
  await Promise.all(Array.from({ length: 40 }, () => db.prisma!.$queryRawUnsafe("SELECT * FROM seen")));
});

test("the limit is added to SQLite addresses only, and a limit that is set stays", () => {
  assert.equal(db.withOneConnection("file:/data/app.db"), "file:/data/app.db?connection_limit=1");
  assert.equal(
    db.withOneConnection("file:/data/app.db?socket_timeout=9"),
    "file:/data/app.db?socket_timeout=9&connection_limit=1",
  );
  assert.equal(db.withOneConnection("file:/data/app.db?connection_limit=4"), "file:/data/app.db?connection_limit=4");
  assert.equal(db.withOneConnection("postgresql://db/app"), "postgresql://db/app");
});
