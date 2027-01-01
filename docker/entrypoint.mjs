// Author: 0xWulf <dev@0xwulf.dev>
// Description: ContainerYard Docker entrypoint. Checks the required env vars,
//              prepares the SQLite directory, runs the Prisma schema push and the
//              bootstrap admin seed, and then starts the production server in this
//              process. It is a Node script because the image has no shell.
// Created: 2027-01-01
import { execFileSync } from "node:child_process";
import console from "node:console";
import fs from "node:fs";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const env = process.env;

const log = (text) => console.log(`[containeryard-entrypoint] ${text}`);

/** Never pass the value of a variable to this function, only its name. */
function fail(text) {
  console.error(`[containeryard-entrypoint] ERROR: ${text}`);
  process.exit(1);
}

const required = ["SESSION_SECRET", "DATABASE_URL", "REDIS_URL", "ALLOWED_ORIGINS", "ADMIN_EMAIL"];
const missing = required.filter((name) => !env[name]);
if (missing.length > 0) {
  fail(`Missing required environment variable(s): ${missing.join(" ")}. See .env.example.`);
}

if (env.SESSION_SECRET.length < 32) {
  fail("SESSION_SECRET must be at least 32 characters long.");
}

// ADMIN_PASSWORD is only required for the first boot (empty User table, see
// server/prisma/seed.js). When it is set, it must still be a real password.
if (env.ADMIN_PASSWORD && env.ADMIN_PASSWORD.length < 12) {
  fail("ADMIN_PASSWORD must be at least 12 characters long.");
}

// The .env.example values are public; refuse to boot with any of them.
// Keep in step with server/src/lib/placeholderSecrets.ts.
const isPlaceholder = (value) => (value ?? "").trim().toLowerCase().startsWith("change-me");
for (const name of ["SESSION_SECRET", "ADMIN_PASSWORD", "REDIS_PASSWORD"]) {
  if (isPlaceholder(env[name])) {
    fail(`${name} is still set to the .env.example placeholder. Generate a real value.`);
  }
}
if (/:\/\/[^@/]*:change-me/i.test(env.REDIS_URL)) {
  fail("REDIS_URL still contains the .env.example placeholder password.");
}

// Ensure the parent directory exists when using SQLite (DATABASE_URL=file:/path/to/app.db),
// without the optional query parameters (e.g. ?connection_limit=1).
if (env.DATABASE_URL.startsWith("file:")) {
  const dir = path.dirname(env.DATABASE_URL.slice("file:".length).split("?")[0]);
  try {
    fs.mkdirSync(dir, { recursive: true });
  } catch (error) {
    fail(`Cannot create the database directory ${dir} (${error.code}).`);
  }
}

/** Runs a script with this Node and shows its output; a failure ends the start. */
function run(what, script, ...args) {
  try {
    execFileSync(process.execPath, [path.join(root, script), ...args], { cwd: root, stdio: "inherit" });
  } catch (error) {
    fail(`${what} failed (${error.signal ?? `exit code ${error.status}`}).`);
  }
}

if (env.CY_SKIP_DB_PUSH === "1") {
  log("CY_SKIP_DB_PUSH=1 set; skipping prisma db push and seed.");
} else {
  log("Syncing database schema (prisma db push)...");
  run(
    "prisma db push",
    "node_modules/prisma/build/index.js",
    "db",
    "push",
    "--skip-generate",
    "--schema=server/prisma/schema.prisma",
  );
  log("Running bootstrap admin seed...");
  run("The bootstrap admin seed", "server/prisma/seed.js");
}

log(`Starting ContainerYard on port ${env.PORT || 5008}...`);
await import("../dist/index.js");
