/**
 * docs/API.md must match the code in both directions: every route the server
 * registers is documented, and every documented endpoint exists.
 *
 * The route list is derived from the source, not from a copied manifest:
 * - router mounts are parsed out of the app.use(...) calls in
 *   server/src/index.ts (prefix + imported router), and the real router
 *   objects are walked in a child process (api-docs-child.ts) so that
 *   importing the route modules does not pull their handler bodies into this
 *   process's coverage denominator;
 * - routes registered directly on the app are parsed out of every
 *   server/src file (app.get("...", handler) and friends).
 *
 * A newly mounted router, a changed prefix or a new direct route therefore
 * fails this test until docs/API.md is updated.
 */
import "./_testEnv";
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { CHILD_ENTRY, type Mount } from "./api-docs-child";

const repoRoot = path.resolve(
  path.dirname(new URL(import.meta.url).pathname),
  "../../..",
);
const serverSrc = path.join(repoRoot, "server/src");

/** Extract the argument text of every `name(...)` call, balancing parens and strings. */
function extractCalls(src: string, name: string): string[] {
  const out: string[] = [];
  let i = 0;
  while ((i = src.indexOf(`${name}(`, i)) !== -1) {
    if (i > 0 && /[\w$]/.test(src[i - 1])) {
      i += name.length + 1;
      continue;
    }
    let j = i + name.length + 1;
    let depth = 1;
    let quote: string | null = null;
    const start = j;
    while (j < src.length && depth > 0) {
      const ch = src[j];
      if (quote) {
        if (ch === "\\") j++;
        else if (ch === quote) quote = null;
      } else if (ch === '"' || ch === "'" || ch === "`") quote = ch;
      else if (ch === "(") depth++;
      else if (ch === ")") depth--;
      j++;
    }
    if (depth === 0) out.push(src.slice(start, j - 1));
    i = j;
  }
  return out;
}

/** Split a call's arguments on top-level commas. */
function splitArgs(s: string): string[] {
  const args: string[] = [];
  let depth = 0;
  let cur = "";
  let quote: string | null = null;
  for (let k = 0; k < s.length; k++) {
    const ch = s[k];
    if (quote) {
      cur += ch;
      if (ch === "\\") cur += s[++k] ?? "";
      else if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === "`") {
      quote = ch;
      cur += ch;
    } else if (ch === "(" || ch === "{" || ch === "[") {
      depth++;
      cur += ch;
    } else if (ch === ")" || ch === "}" || ch === "]") {
      depth--;
      cur += ch;
    } else if (ch === "," && depth === 0) {
      args.push(cur);
      cur = "";
    } else cur += ch;
  }
  args.push(cur);
  return args.map((a) => a.trim()).filter(Boolean);
}

interface ImportInfo {
  modulePath: string;
  exportedName: string;
}

/** local identifier -> module path + exported name, from a file's imports. */
function parseImports(src: string): Map<string, ImportInfo> {
  const map = new Map<string, ImportInfo>();
  for (const m of Array.from(
    src.matchAll(/import\s+(?:{([^}]+)}|([A-Za-z_$][\w$]*))\s+from\s+"(\.[^"]+)"/g),
  )) {
    const modulePath = m[3];
    if (m[2]) map.set(m[2], { modulePath, exportedName: "default" });
    else
      for (const part of m[1].split(",")) {
        const bits = part.trim().split(/\s+as\s+/);
        const exportedName = bits[0].trim();
        const local = (bits[1] ?? bits[0]).trim();
        if (local) map.set(local, { modulePath, exportedName });
      }
  }
  return map;
}

/** Normalize a route or documented endpoint to "METHOD /path/:param". */
function normalize(entry: string): string {
  const [method, rawPath] = entry.split(" ");
  let p = rawPath.split(/[?[]/)[0].replace(/\/+$/, "") || "/";
  p = p.replace(/:[^/]+/g, ":");
  return `${method} ${p}`;
}

function listSourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name !== "tests") out.push(...listSourceFiles(full));
    } else if (entry.name.endsWith(".ts")) out.push(full);
  }
  return out;
}

/**
 * Router mounts in index.ts: app.use(["prefix",] [middleware...,] identifier)
 * where the identifier is imported from ./routes/. Middleware mounts
 * (./middleware/, ./lib/, ...) are skipped; only routers live in ./routes/.
 */
function parseMounts(indexSrc: string): Mount[] {
  const imports = parseImports(indexSrc);
  const mounts: Mount[] = [];
  for (const call of extractCalls(indexSrc, "app.use")) {
    const args = splitArgs(call);
    const last = args[args.length - 1];
    if (!/^[A-Za-z_$][\w$]*$/.test(last)) continue;
    const info = imports.get(last);
    if (!info || !info.modulePath.startsWith("./routes/")) continue;
    const first = args[0];
    const prefix = /^"([^"]*)"$/.test(first) ? first.slice(1, -1) : "";
    mounts.push({ prefix, modulePath: info.modulePath, exportedName: info.exportedName });
  }
  return mounts;
}

/**
 * Walk the real router objects in a child process (see api-docs-child.ts).
 *
 * Node re-injects NODE_V8_COVERAGE into the environment of every child
 * process it spawns (so V8 coverage spans process trees), and the test runner
 * merges every coverage file written to its directory. A grandchild that
 * loaded the route modules would therefore leak them into the coverage
 * report. The child is instead pointed at its own throwaway coverage
 * directory, which the runner never reads; it is removed after the walk.
 */
function walkedRoutes(mounts: Mount[]): string[] {
  const child = path.join(repoRoot, "server/tests/unit", CHILD_ENTRY);
  const covDir = fs.mkdtempSync(path.join(os.tmpdir(), "cy-route-walk-cov-"));
  try {
    const result = spawnSync(
      process.execPath,
      ["--import", "tsx", child, JSON.stringify(mounts), serverSrc],
      {
        cwd: repoRoot,
        encoding: "utf8",
        env: { ...process.env, NODE_V8_COVERAGE: covDir },
      },
    );
    assert.strictEqual(
      result.status,
      0,
      `route-walk child failed (status ${result.status}):\n${result.stderr}`,
    );
    const line = (result.stdout ?? "")
      .split("\n")
      .find((l) => l.startsWith("ROUTES_JSON:"));
    assert.ok(line, `route-walk child printed no ROUTES_JSON line:\n${result.stdout}`);
    const routes = JSON.parse(line.slice("ROUTES_JSON:".length)) as string[];
    assert.ok(routes.length > 0, "route-walk child returned zero routes");
    return routes;
  } finally {
    fs.rmSync(covDir, { recursive: true, force: true });
  }
}

function actualRoutes(): Set<string> {
  const out = new Set<string>();
  const indexSrc = fs.readFileSync(path.join(serverSrc, "index.ts"), "utf8");
  for (const r of walkedRoutes(parseMounts(indexSrc))) out.add(r);

  // Routes registered directly on the app: app.get("/path", handler) etc.
  // The second argument (a handler) distinguishes them from app.get("env").
  for (const file of listSourceFiles(serverSrc)) {
    const src = fs.readFileSync(file, "utf8");
    for (const m of Array.from(
      src.matchAll(/\bapp\.(get|post|put|patch|delete)\(\s*"([^"]+)"\s*,/g),
    )) {
      out.add(`${m[1].toUpperCase()} ${m[2]}`);
    }
  }
  return new Set(Array.from(out).map(normalize));
}

function documentedRoutes(): Set<string> {
  // Strip fenced code blocks first: their triple backticks would otherwise
  // swallow everything between them into one giant "span".
  const md = fs
    .readFileSync(path.join(repoRoot, "docs/API.md"), "utf8")
    .replace(/```[\s\S]*?```/g, "");
  const out = new Set<string>();
  // Backtick spans hold the endpoint signatures; a span may combine methods
  // ("GET/POST /api/alerts/channels") and carry a query string.
  for (const span of Array.from(md.matchAll(/`([^`]+)`/g))) {
    const text = span[1];
    const m = text.match(
      /^(GET|POST|PATCH|PUT|DELETE)((?:\/(?:GET|POST|PATCH|PUT|DELETE))*)\s+(\/[^\s|]+)$/,
    );
    if (!m) continue;
    const methods = [m[1], ...m[2].split("/").filter(Boolean)];
    for (const method of methods) out.add(normalize(`${method} ${m[3]}`));
  }
  return out;
}

test("every registered route is documented in docs/API.md", () => {
  const actual = actualRoutes();
  const documented = documentedRoutes();
  const undocumented = Array.from(actual)
    .filter((r) => !documented.has(r))
    .sort();
  assert.deepEqual(
    undocumented,
    [],
    `routes missing from docs/API.md:\n${undocumented.join("\n")}`,
  );
});

test("every endpoint documented in docs/API.md exists", () => {
  const actual = actualRoutes();
  const documented = documentedRoutes();
  const stale = Array.from(documented)
    .filter((r) => !actual.has(r))
    .sort();
  assert.deepEqual(
    stale,
    [],
    `documented endpoints that do not exist:\n${stale.join("\n")}`,
  );
});
