// Author:      0xWulf
// Description: Backs up a SQLite database that is in use. SQLite makes the copy itself, so it waits
//              for a write in progress; a plain `cp` can catch a write half way and give a damaged
//              file. The copy must pass integrity_check, otherwise it is removed and the exit code
//              is 1. Runs inside the ContainerYard image, which has Node but no sqlite3 command.
// Usage:       node --input-type=module - <database> <new-file> [--stdout] < scripts/sqlite-backup.mjs
//              --stdout sends the copy to the standard output, removes the file and reports the
//              checksum, so the caller can tell that everything arrived.
// Modified:    2027-01-01
import console from "node:console";
import { createHash } from "node:crypto";
import fs from "node:fs";
import process from "node:process";
import { DatabaseSync } from "node:sqlite";
import { Writable } from "node:stream";
import { pipeline } from "node:stream/promises";

const [from, to, mode] = process.argv.slice(2);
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
  // The standard output may carry the copy, so messages go to the other one.
  console.error(`${to}: integrity_check ok, ${fs.statSync(to).size} bytes`);
  if (mode === "--stdout") {
    const hash = createHash("sha256");
    const write = (chunk, _encoding, done) => {
      hash.update(chunk);
      process.stdout.write(chunk, done);
    };
    await pipeline(fs.createReadStream(to), new Writable({ write }));
    fs.rmSync(to);
    console.error(`sha256 ${hash.digest("hex")}`);
  }
} catch (error) {
  fs.rmSync(to, { force: true });
  console.error(`Backup of ${from} failed: ${error.message}`);
  process.exitCode = 1;
}
