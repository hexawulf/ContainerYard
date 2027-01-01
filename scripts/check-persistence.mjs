// Author:      0xWulf <dev@0xwulf.dev>
// Description: Proves that data and sign-ins outlive the containers. "before" signs in and stores a
//              bookmark and a saved search; then the containers are made again; "after" reads both
//              back with the same session cookie and removes them.
// Usage:       CY_BASE_URL=... ADMIN_EMAIL=... ADMIN_PASSWORD=... node scripts/check-persistence.mjs before|after <state file>
// Modified:    2027-01-01
import console from "node:console";
import fs from "node:fs";
import process from "node:process";

const { fetch } = globalThis;

const [phase, file] = process.argv.slice(2);
if (!["before", "after"].includes(phase) || !file)
  throw new Error("usage: check-persistence.mjs before|after <state file>");
const base = process.env.CY_BASE_URL ?? "http://127.0.0.1:5008";
const state = phase === "after" ? JSON.parse(fs.readFileSync(file, "utf8")) : { cookies: {} };

async function call(path, method = "GET", json) {
  // First: this request may bring the cookie that belongs to the token.
  const token = method === "GET" ? undefined : (await call("/api/auth/csrf")).csrfToken;
  const headers = {
    "X-Forwarded-Proto": "https",
    "Content-Type": "application/json",
    Cookie: Object.entries(state.cookies)
      .map((c) => c.join("="))
      .join("; "),
  };
  if (token) headers["x-csrf-token"] = token;
  const res = await fetch(base + path, { method, headers, body: json && JSON.stringify(json) });
  for (const cookie of res.headers.getSetCookie()) {
    const [, name, value] = /^([^=]+)=([^;]*)/.exec(cookie);
    state.cookies[name] = value;
  }
  if (!res.ok) throw new Error(`${method} ${path}: HTTP ${res.status}`);
  return res.json();
}

const name = "persistence-check";
if (phase === "before") {
  await call("/api/auth/login", "POST", { email: process.env.ADMIN_EMAIL, password: process.env.ADMIN_PASSWORD });
  state.bookmark = (
    await call("/api/bookmarks", "POST", { containerId: name, timestamp: new Date().toISOString(), note: name })
  ).id;
  state.search = (await call("/api/saved-searches", "POST", { name, query: "level:error" })).id;
  fs.writeFileSync(file, JSON.stringify(state), { mode: 0o600 });
  console.log("stored a bookmark and a saved search");
} else {
  const me = await call("/api/auth/me"); // the session is in Redis
  const bookmarks = await call(`/api/bookmarks?containerId=${name}`);
  const searches = await call("/api/saved-searches");
  if (!bookmarks.some((b) => b.id === state.bookmark && b.note === name)) throw new Error("the bookmark is gone");
  if (!searches.some((s) => s.id === state.search && s.name === name)) throw new Error("the saved search is gone");
  await call(`/api/bookmarks/${state.bookmark}`, "DELETE");
  await call(`/api/saved-searches/${state.search}`, "DELETE");
  fs.rmSync(file);
  console.log(`session of ${me.user?.role ?? me.role}, bookmark and saved search are still there`);
}
