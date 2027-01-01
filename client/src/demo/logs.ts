// client/src/demo/logs.ts
// Made-up log lines, generated deterministically per (container, index) so a
// snapshot and a stream agree and a reload resets. Lines go through the same
// viewer as real logs: ANSI colours, JSON lines, warnings and errors, at a
// natural pace (one line per ~1.3 s per container, not a wall of noise). Every
// line has its own fixed time inside the run of its container: nothing is
// logged while it is stopped or paused.

import { randAt } from "./rng";
import type { DemoContainer, DemoWorld } from "./types";

const API_PATHS = [
  "/api/products?page=2",
  "/api/cart",
  "/api/orders/18342",
  "/api/products/771",
  "/api/session",
  "/api/search?q=teapot",
];
const AGENTS = [
  "Mozilla/5.0 (X11; Linux x86_64)",
  "Mozilla/5.0 (iPhone; CPU iPhone OS 19_1 like Mac OS X)",
  "curl/8.16.0",
];

/** A start prints a short burst of lines, then one line per interval. */
const BURST_LINES = 30;
const BURST_STEP_MS = 40;
const LOG_INTERVAL_MS = 1300;
/** The migration job prints a fixed number of lines and ends. */
const MIGRATE_LINES = 42;
const MIGRATE_STEP_MS = 280;

/** How long the current (or last) run has really been running: pauses do not count, a stop ends it. */
export function runtimeMs(c: DemoContainer, now: number): number {
  const end = c.exitedAt ? Date.parse(c.exitedAt) : now;
  const paused = c.pauses.reduce((sum, p) => sum + Math.max(0, Math.min(p.to ?? end, end) - p.from), 0);
  return Math.max(0, end - Date.parse(c.runStartedAt) - paused);
}

/** How many lines the current (or last) run has printed up to `now`. */
export function lineCount(c: DemoContainer, now: number): number {
  const ms = runtimeMs(c, now);
  if (c.kind === "migrate") return Math.min(MIGRATE_LINES, Math.floor(ms / MIGRATE_STEP_MS) + 1);
  return Math.min(BURST_LINES, Math.floor(ms / BURST_STEP_MS) + 1) + Math.floor(ms / LOG_INTERVAL_MS);
}

/** When line i of this run was printed (ms). */
export function lineTime(c: DemoContainer, i: number): number {
  let offset: number;
  if (c.kind === "migrate") offset = i * MIGRATE_STEP_MS;
  else offset = i < BURST_LINES ? i * BURST_STEP_MS : (i - BURST_LINES + 1) * LOG_INTERVAL_MS;
  let t = Date.parse(c.runStartedAt) + offset;
  for (const p of c.pauses) if (p.to !== null && t > p.from) t += p.to - p.from;
  return t;
}

/** Index of the first line printed at or after `sinceMs` (the line count when there is none). */
export function firstLineSince(c: DemoContainer, now: number, sinceMs: number): number {
  let lo = 0;
  let hi = lineCount(c, now);
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (lineTime(c, mid) >= sinceMs) hi = mid;
    else lo = mid + 1;
  }
  return lo;
}

function ts(c: DemoContainer, i: number): string {
  return new Date(lineTime(c, i)).toISOString().replace("Z", "417Z");
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** One nginx access log line in the combined format. */
function accessLine(i: number, t: number, paths: readonly string[]): string {
  const d = new Date(t);
  const p = (x: number) => String(x).padStart(2, "0");
  const when = `${p(d.getUTCDate())}/${MONTHS[d.getUTCMonth()]}/${d.getUTCFullYear()}:${p(d.getUTCHours())}:${p(d.getUTCMinutes())}:${p(d.getUTCSeconds())} +0000`;
  const st = i % 23 === 11 ? 502 : i % 13 === 5 ? 404 : i % 7 === 3 ? 304 : 200;
  return `203.0.113.${10 + ((i * 7) % 40)} - - [${when}] "GET ${st === 404 ? "/favicon-old.ico" : paths[i % paths.length]} HTTP/2.0" ${st} ${st === 304 ? 0 : 420 + ((i * 137) % 9000)} "-" "${AGENTS[i % 3]}"`;
}

/** Errors (red) go to stderr, everything else to stdout. */
function isStderr(line: string): boolean {
  return line.includes("\u001b[31m");
}

/** The i-th log line of a container. Pure: same (world, container, i) => same line. */
export function logLine(world: DemoWorld, c: DemoContainer, i: number): string {
  const t = ts(c, i);
  const seed = world.seed;
  switch (c.kind) {
    case "api": {
      if (i % 17 === 9)
        return `${t} \u001b[31mERROR\u001b[0m payment provider timeout after 5000ms order=${18342 + (i % 7)} retry=1/3`;
      if (i % 17 === 10) return `${t} \u001b[32mINFO\u001b[0m payment confirmed order=${18342 + (i % 7)} attempt=2`;
      if (i % 11 === 4) return `${t} \u001b[33mWARN\u001b[0m slow query 412ms table=orders rows=1840`;
      if (i % 8 === 6)
        return `${t} {"level":"info","msg":"order created","order":${18340 + (i % 60)},"total":"42.50","items":3}`;
      return `${t} \u001b[32mINFO\u001b[0m ${i % 5 === 0 ? "POST" : "GET"} ${API_PATHS[i % API_PATHS.length]} ${i % 5 === 0 ? 201 : 200} ${8 + ((i * 13) % 47)}ms`;
    }
    case "web":
      return accessLine(i, lineTime(c, i), API_PATHS);
    case "worker": {
      if (i % 29 === 20)
        return `${t} \u001b[33mWARN\u001b[0m queue depth 812, oldest job ${40 + (i % 90)}s (cpu ${Math.round(60 + randAt(seed, i) * 35)}%)`;
      if (i % 41 === 30)
        return `${t} \u001b[31mERROR\u001b[0m job ${5100 + (i % 40)} failed: upstream 203.0.113.20:8443 unreachable`;
      return `${t} \u001b[32mINFO\u001b[0m job=sync_metrics duration_ms=${9 + ((i * 7) % 40)} ok=true`;
    }
    case "db":
      return i % 37 === 12
        ? `${t} \u001b[33mWARNING\u001b[0m there is no transaction in progress`
        : `${t} \u001b[32mINFO\u001b[0m ${i % 3 === 0 ? "checkpoint complete" : "connection received"} ${i % 2 ? "client=192.0.2.15" : "duration=0.4ms"}`;
    case "cache":
      return `${t} ${i % 19 === 5 ? "\u001b[33m[WARN]\u001b[0m memory usage ${82 + (i % 9)}% above threshold" : `${i % 2 ? "1" : "5"} ${t.slice(11, 19)} \u001b[32m+\u001b[0m GET shop:cart:${i % 300} (hit)`}`;
    case "grafana":
      return `${t} \u001b[32minfo\u001b[0m logger=rendering job=${i % 2 ? "render" : "query"} path=${API_PATHS[i % API_PATHS.length]} status=200`;
    case "prometheus": {
      if (i % 31 === 8)
        return `${t} \u001b[31merror\u001b[0m tsdb: head GC failed: cannot compact beyond ${30 + (i % 20)} days`;
      if (i % 13 === 4)
        return `${t} \u001b[33mwarn\u001b[0m Healthcheck failed for target http://203.0.113.30:9090/-/healthy`;
      return `${t} \u001b[32minfo\u001b[0m Completed loading of configuration file=prometheus.yml`;
    }
    case "migrate":
      return i === 41
        ? `${t} \u001b[32mINFO\u001b[0m Migration 20261219_003 complete (312ms)`
        : `${t} \u001b[32mINFO\u001b[0m Applying migration 20261219_00${(i % 9) + 1} … ${i}ms`;
    default:
      return `${t} \u001b[32mINFO\u001b[0m heartbeat ok pid=${1000 + (i % 50)}`;
  }
}

export interface LogSnapshotOptions {
  tail: number;
  since?: string;
  grep?: string;
  stdout: boolean;
  stderr: boolean;
}

/** Start of the window in ms: seconds, "15m"-style or a date, like docker.ts parseSince. */
function sinceMs(since: string | undefined, now: number): number | null {
  const s = (since ?? "").trim();
  const m = /^(\d+)\s*([smhd]?)$/i.exec(s);
  if (m) {
    const n =
      Number(m[1]) * { "": 1, s: 1, m: 60, h: 3600, d: 86400 }[m[2].toLowerCase() as "" | "s" | "m" | "h" | "d"];
    return n > 0 ? now - n * 1000 : null;
  }
  const t = Date.parse(s);
  return Number.isNaN(t) ? null : Math.floor(t / 1000) * 1000;
}

/** Keeps a line for the given grep text and stdout/stderr switches. */
export function lineFilter(opts: { grep?: string; stdout?: boolean; stderr?: boolean }): (line: string) => boolean {
  const grep = opts.grep?.toLowerCase();
  return (line) =>
    (isStderr(line) ? opts.stderr !== false : opts.stdout !== false) && (!grep || line.toLowerCase().includes(grep));
}

/** The last `tail` lines of a container up to now, with grep applied like the server does. */
export function logSnapshot(world: DemoWorld, now: number, c: DemoContainer, opts: LogSnapshotOptions): string[] {
  const count = lineCount(c, now);
  const since = sinceMs(opts.since, now);
  const from = Math.max(0, count - opts.tail, since === null ? 0 : firstLineSince(c, now, since));
  const keep = lineFilter(opts);
  const lines: string[] = [];
  for (let i = from; i < count; i++) {
    const line = logLine(world, c, i);
    if (keep(line)) lines.push(line);
  }
  return lines;
}

const NGINX_ACCESS_PATHS = ["/", "/api/products", "/api/cart", "/healthz", "/favicon.ico", "/assets/app.js"];

interface HostLog {
  /** Number of lines up to `now`. */
  count(now: number): number;
  line(i: number): string;
}

/** A made-up log file: `old` lines before the page load, then one line per interval. */
function hostFile(bootedAt: number, everyMs: number, old: number, line: (i: number, t: number) => string): HostLog {
  return {
    count: (now) => old + Math.max(0, Math.floor((now - bootedAt) / everyMs)),
    line: (i) => line(i, bootedAt + (i - old + 1) * everyMs),
  };
}

/** One host log of the local host; null when there is none (unknown name, or the app container was removed). */
export function hostLog(world: DemoWorld, name: string): HostLog | null {
  if (name === "nginx_access")
    return hostFile(world.bootedAt, 2100, 5000, (i, t) => accessLine(i, t, NGINX_ACCESS_PATHS));
  if (name === "nginx_error") {
    return hostFile(world.bootedAt, 9000, 800, (i, t) => {
      const when = new Date(t).toISOString().slice(0, 19).replace(/-/g, "/").replace("T", " ");
      if (i % 11 === 4)
        return `${when} [error] 2417#2417: *${i} upstream timed out (110: Connection timed out) while connecting to upstream, client: 203.0.113.${10 + (i % 40)}, request: "GET /api/orders/18342 HTTP/2.0"`;
      return `${when} [warn] 2417#2417: *${i} open socket #${i} left in connection 12, upstream: "http://192.0.2.20:3000"`;
    });
  }
  const app = name === "app" ? world.containers.find((c) => c.kind === "api") : undefined;
  return app ? { count: (now) => lineCount(app, now), line: (i) => logLine(world, app, i) } : null;
}

/** The last `tail` lines of a host log, then grep, like `tail | grep` on the server. */
export function hostLogTail(log: HostLog, now: number, tail: number, grep?: string): string[] {
  const count = log.count(now);
  const keep = lineFilter({ grep });
  const lines: string[] = [];
  for (let i = Math.max(0, count - tail); i < count; i++) {
    const line = log.line(i);
    if (keep(line)) lines.push(line);
  }
  return lines;
}
