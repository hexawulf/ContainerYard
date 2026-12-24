// Author:      0xWulf
// Description: Backs up a SQLite database that is in use. SQLite makes the copy itself, so it waits
//              for a write in progress; a plain `cp` can catch a write half way and give a damaged
//              file. The copy must pass integrity_check, otherwise it is removed and the exit code
//              is 1. Runs inside the ContainerYard image, which has Node but no sqlite3 command.
// Usage:       node --input-type=module - <database> <new-file> < scripts/sqlite-backup.mjs
// Modified:    2026-12-24
import console from "node:console";
import fs from "node:fs";
import process from "node:process";
import { DatabaseSync } from "node:sqlite";

const [from, to] = process.argv.slice(2);
if (!from || !to) throw new Error("usage: node --input-type=module - <database> <new-file>");
if (fs.existsSync(to)) throw new Error(`${to} exists already`);

// The copy holds password hashes: owner only, from the first byte.
process.umask(0o077);
try {
  const live = new DatabaseSync(from, { readOnly: true });
  live.exec("PRAGMA busy_timeout = 30000");
  live.prepare("VACUUM INTO ?").run(to);
  live.close();

  const copy = new DatabaseSync(to, { readOnly: true });
  const result = copy.prepare("PRAGMA integrity_check").get().integrity_check;
  const users = copy.prepare("SELECT count(*) AS n FROM sqlite_master WHERE type = 'table' AND name = 'User'").get().n;
  copy.close();
  if (users !== 1) throw new Error("this is not a ContainerYard database: it has no User table");
  if (result !== "ok") throw new Error(`integrity_check: ${result}`);
  console.log(`${to}: integrity_check ok, ${fs.statSync(to).size} bytes`);
} catch (error) {
  fs.rmSync(to, { force: true });
  console.error(`Backup of ${from} failed: ${error.message}`);
  process.exitCode = 1;
}
