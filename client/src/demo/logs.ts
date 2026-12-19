// client/src/demo/logs.ts
// Made-up log lines, generated deterministically per (container, index) so a
// snapshot and a stream agree and a reload resets. Lines go through the same
// viewer as real logs: ANSI colours, JSON lines, warnings and errors, at a
// natural pace (one line per ~1.3 s per container, not a wall of noise).

import { randAt } from "./rng";
import type { DemoContainer, DemoWorld } from "./types";

const API_PATHS = ["/api/products?page=2", "/api/cart", "/api/orders/18342", "/api/products/771", "/api/session", "/api/search?q=teapot"];
const AGENTS = ["Mozilla/5.0 (X11; Linux x86_64)", "Mozilla/5.0 (iPhone; CPU iPhone OS 19_1 like Mac OS X)", "curl/8.16.0"];

/** Milliseconds between two log lines of one container. */
const LOG_INTERVAL_MS = 1300;
/** How many lines exist per container up to `now`. */
export function lineCount(world: DemoWorld, now: number, c: DemoContainer): number {
  if (c.state === "exited") {
    // A finished migration produced a fixed number of lines.
    return 42;
  }
  const started = c.startedAt ? Date.parse(c.startedAt) : world.bootedAt;
  return Math.max(30, Math.floor((now - started) / LOG_INTERVAL_MS) + 7);
}

function ts(index: number, c: DemoContainer, world: DemoWorld): string {
  const base = (c.startedAt ? Date.parse(c.startedAt) : world.bootedAt) + index * LOG_INTERVAL_MS;
  return new Date(base).toISOString().replace("Z", "417Z");
}

/** The i-th log line of a container. Pure: same (world, container, i) => same line. */
export function logLine(world: DemoWorld, c: DemoContainer, i: number): string {
  const t = ts(i, c, world);
  const seed = world.seed;
  switch (c.kind) {
    case "api": {
      if (i % 17 === 9) return `${t} \u001b[31mERROR\u001b[0m payment provider timeout after 5000ms order=${18342 + (i % 7)} retry=1/3`;
      if (i % 17 === 10) return `${t} \u001b[32mINFO\u001b[0m payment confirmed order=${18342 + (i % 7)} attempt=2`;
      if (i % 11 === 4) return `${t} \u001b[33mWARN\u001b[0m slow query 412ms table=orders rows=1840`;
      if (i % 8 === 6) return `${t} {"level":"info","msg":"order created","order":${18340 + (i % 60)},"total":"42.50","items":3}`;
      return `${t} \u001b[32mINFO\u001b[0m ${i % 5 === 0 ? "POST" : "GET"} ${API_PATHS[i % API_PATHS.length]} ${i % 5 === 0 ? 201 : 200} ${8 + ((i * 13) % 47)}ms`;
    }
    case "web": {
      const st = i % 23 === 11 ? 502 : i % 13 === 5 ? 404 : i % 7 === 3 ? 304 : 200;
      return `203.0.113.${10 + ((i * 7) % 40)} - - [${new Date(Date.parse(t)).toUTCString().slice(5, 25)} +0000] "GET ${st === 404 ? "/favicon-old.ico" : API_PATHS[i % API_PATHS.length]} HTTP/2.0" ${st} ${st === 304 ? 0 : 420 + ((i * 137) % 9000)} "-" "${AGENTS[i % 3]}"`;
    }
    case "worker": {
      if (i % 29 === 20) return `${t} \u001b[33mWARN\u001b[0m queue depth 812, oldest job ${40 + (i % 90)}s (cpu ${Math.round(60 + randAt(seed, i) * 35)}%)`;
      if (i % 41 === 30) return `${t} \u001b[31mERROR\u001b[0m job ${5100 + (i % 40)} failed: upstream 203.0.113.20:8443 unreachable`;
      return `${t} \u001b[32mINFO\u001b[0m job=sync_metrics duration_ms=${9 + ((i * 7) % 40)} ok=true`;
    }
    case "db":
      return i % 37 === 12
        ? `${t} \u001b[33mWARNING\u001b[0m there is no transaction in progress`
        : `${t} \u001b[32mINFO\u001b[0m ${i % 3 === 0 ? "checkpoint complete" : "connection received"} ${i % 2 ? "client=192.0.2.15" : "duration=0.4ms"}`;
    case "cache":
      return `${t} ${i % 19 === 5 ? "\u001b[33m[WARN]\u001b[0m memory usage ${82 + (i % 9)}% above threshold" : `${i % 2 ? "1" : "5"} ${new Date(Date.parse(t)).toISOString().slice(11, 19)} \u001b[32m+\u001b[0m GET shop:cart:${i % 300} (hit)`}`;
    case "grafana":
      return `${t} \u001b[32minfo\u001b[0m logger=rendering job=${i % 2 ? "render" : "query"} path=${API_PATHS[i % API_PATHS.length]} status=200`;
    case "prometheus": {
      if (i % 31 === 8) return `${t} \u001b[31merror\u001b[0m tsdb: head GC failed: cannot compact beyond ${30 + (i % 20)} days`;
      if (i % 13 === 4) return `${t} \u001b[33mwarn\u001b[0m Healthcheck failed for target http://203.0.113.30:9090/-/healthy`;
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
  since?: string | number;
  grep?: string;
  stdout: boolean;
  stderr: boolean;
}

/** The last `tail` lines of a container up to now, with grep applied like the server does. */
export function logSnapshot(world: DemoWorld, now: number, c: DemoContainer, opts: LogSnapshotOptions): string[] {
  const count = lineCount(world, now, c);
  const pattern = opts.grep ? safeRegExp(opts.grep) : null;
  let from = Math.max(0, count - opts.tail);
  if (opts.since !== undefined && opts.since !== "") {
    const sinceMs = typeof opts.since === "number" ? now - opts.since * 1000 : Date.parse(String(opts.since));
    if (!Number.isNaN(sinceMs)) {
      const started = c.startedAt ? Date.parse(c.startedAt) : world.bootedAt;
      const idx = Math.max(0, Math.floor((sinceMs - started) / LOG_INTERVAL_MS));
      from = Math.max(from, idx);
    }
  }
  const lines: string[] = [];
  for (let i = from; i < count; i++) {
    const line = logLine(world, c, i);
    if (pattern && !pattern.test(line)) continue;
    lines.push(line);
  }
  return lines.slice(-opts.tail);
}

function safeRegExp(grep: string): RegExp | null {
  try {
    return new RegExp(grep.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i");
  } catch {
    return null;
  }
}

const HOST_LOG_MAX_LINES = 5000;

const NGINX_ACCESS_PATHS = ["/", "/api/products", "/api/cart", "/healthz", "/favicon.ico", "/assets/app.js"];

/** Host log files of the local host: nginx access, nginx error, app. */
export function hostLogLines(world: DemoWorld, now: number, name: string): string[] {
  const seed = world.seed;
  if (name === "nginx_access") {
    const n = Math.floor((now - world.bootedAt) / 2100) + 160;
    // Only the tail is ever read (tail <= 5000): generate at most that window.
    const start = Math.max(0, n - HOST_LOG_MAX_LINES);
    return Array.from({ length: n - start }, (_, j) => {
      const i = start + j;
      const d = new Date(now - (n - i) * 2100);
      const p = (x: number) => String(x).padStart(2, "0");
      const st = i % 23 === 11 ? 502 : i % 13 === 5 ? 404 : i % 7 === 3 ? 304 : 200;
      return `203.0.113.${10 + ((i * 7) % 40)} - - [${p(d.getUTCDate())}/Dec/${d.getUTCFullYear()}:${p(d.getUTCHours())}:${p(d.getUTCMinutes())}:${p(d.getUTCSeconds())} +0000] "GET ${st === 404 ? "/favicon-old.ico" : NGINX_ACCESS_PATHS[i % NGINX_ACCESS_PATHS.length]} HTTP/2.0" ${st} ${st === 304 ? 0 : 420 + ((i * 137) % 9000)} "-" "${AGENTS[i % 3]}"`;
    });
  }
  if (name === "nginx_error") {
    const n = Math.floor((now - world.bootedAt) / 9000) + 30;
    const start = Math.max(0, n - HOST_LOG_MAX_LINES);
    return Array.from({ length: n - start }, (_, j) => {
      const i = start + j;
      const d = new Date(now - (n - i) * 9000);
      if (i % 11 === 4) return `${d.toISOString()} [error] 2417#2417: *${i} upstream timed out (110: Connection timed out) while connecting to upstream, client: 203.0.113.${10 + (i % 40)}, request: "GET /api/orders/18342 HTTP/2.0"`;
      return `${d.toISOString()} [warn] 2417#2417: *${i} open socket #${i} left in connection 12, upstream: "http://192.0.2.20:3000"`;
    });
  }
  if (name === "app") {
    const c = world.containers.find((x) => x.kind === "api")!;
    const count = lineCount(world, now, c);
    return Array.from({ length: Math.min(count, 400) }, (_, i) => logLine(world, c, Math.max(0, count - 400 + i)));
  }
  return [];
}

