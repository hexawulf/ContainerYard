#!/usr/bin/env node
/**
 * Zero-dependency static server for the visual reference tests (B8).
 *
 * Serves dist/public (the client build) with an SPA fallback to index.html so
 * client-side routes (/dashboard, /alerts, ...) answer when opened directly.
 * Runs inside the pinned Playwright image next to the browser, so it needs no
 * native modules from the host node_modules. No caching headers: every run
 * serves exactly the files on disk.
 *
 * Usage: node scripts/visual-server.mjs [port]   (default 4173, 127.0.0.1)
 */
import console from "node:console";
import http from "node:http";
import { createReadStream, existsSync, statSync } from "node:fs";
import path from "node:path";
import process from "node:process";
import { URL, fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../dist/public");
const port = Number(process.argv[2] || process.env.PORT || 4173);

const TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".map": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
  ".txt": "text/plain; charset=utf-8",
  ".webmanifest": "application/manifest+json",
};

const server = http.createServer((req, res) => {
  const url = new URL(req.url || "/", "http://127.0.0.1");
  let file = path.join(root, decodeURIComponent(url.pathname));
  if (!file.startsWith(root)) {
    res.writeHead(403).end("forbidden");
    return;
  }
  if (!existsSync(file) || !statSync(file).isFile()) {
    // SPA fallback: client-side routes get index.html.
    file = path.join(root, "index.html");
  }
  const type = TYPES[path.extname(file).toLowerCase()] || "application/octet-stream";
  res.writeHead(200, {
    "content-type": type,
    "cache-control": "no-store",
    "content-length": statSync(file).size,
  });
  createReadStream(file).pipe(res);
});

server.listen(port, "127.0.0.1", () => {
  console.log(`visual-server: serving ${root} on http://127.0.0.1:${port}`);
});
