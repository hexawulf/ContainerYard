/**
 * Integration tests against a running ContainerYard instance.
 * (Replaces the old Jest specs, which targeted removed routes and predated auth/CSRF.)
 *
 *   CY_BASE_URL=http://127.0.0.1:5098 \
 *   CY_TEST_EMAIL=admin@example.com CY_TEST_PASSWORD=... \
 *   CY_TEST_HOST=local CY_TEST_CONTAINER=cy-test-busybox \
 *   CY_TEST_ALLOW_ACTIONS=1 \
 *   npm run test:integration
 *
 * Without CY_TEST_EMAIL/CY_TEST_PASSWORD every test is skipped. Container
 * actions only run with CY_TEST_ALLOW_ACTIONS=1 AND a container whose name
 * starts with "cy-test", so the suite can never stop a real workload.
 * A throwaway container: docker run -d --name cy-test-busybox busybox \
 *   sh -c 'i=0; while true; do echo "tick $i ☃"; i=$((i+1)); sleep 1; done'
 */
import { test, before } from "node:test";
import assert from "node:assert/strict";
import dotenv from "dotenv";
import http from "node:http";
import type { AddressInfo } from "node:net";

if (process.env.CY_USE_ENV_ADMIN === "1") {
  dotenv.config();
}

const BASE = (process.env.CY_BASE_URL ?? "http://127.0.0.1:5008").replace(/\/+$/, "");
const EMAIL = process.env.CY_TEST_EMAIL ?? (process.env.CY_USE_ENV_ADMIN === "1" ? process.env.ADMIN_EMAIL : undefined);
const PASSWORD =
  process.env.CY_TEST_PASSWORD ?? (process.env.CY_USE_ENV_ADMIN === "1" ? process.env.ADMIN_PASSWORD : undefined);
const HOST = process.env.CY_TEST_HOST ?? "local";
const CONTAINER = process.env.CY_TEST_CONTAINER;
const ALLOW_ACTIONS = process.env.CY_TEST_ALLOW_ACTIONS === "1" && !!CONTAINER?.startsWith("cy-test");

const skipAll = !EMAIL || !PASSWORD ? "set CY_TEST_EMAIL and CY_TEST_PASSWORD" : false;
// Notification receivers. When the app runs as a host process the receiver
// is an in-process http server on 127.0.0.1. When the app runs in a container
// (this machine and CI both do) its loopback is the container itself and the
// host firewall drops container-to-host traffic, so the receiver is a
// throwaway container on the app's own docker network — container-to-container
// traffic never leaves the machine. The kit and CI pass the network and image
// via CY_TEST_RECEIVER_NETWORK / CY_TEST_RECEIVER_IMAGE.
const RECEIVER_NETWORK = process.env.CY_TEST_RECEIVER_NETWORK ?? "";
const RECEIVER_IMAGE = process.env.CY_TEST_RECEIVER_IMAGE ?? "";

interface ReceiverHit {
  path: string;
  body: string;
}

interface Receiver {
  /** URL the app should deliver to. */
  sendUrl: (path: string) => string;
  readHits: () => Promise<ReceiverHit[]>;
  stop: () => Promise<void>;
}

async function startReceiver(): Promise<Receiver> {
  if (RECEIVER_NETWORK && RECEIVER_IMAGE) {
    const { execFileSync } = await import("node:child_process");
    const name = `cy7-receiver-${process.pid}`;
    const script =
      "require('http').createServer((req,res)=>{let b='';req.on('data',c=>b+=c);req.on('end',()=>{" +
      "console.log('HIT '+req.url+' '+JSON.stringify(b));res.writeHead(200).end('ok');});}).listen(8080,'0.0.0.0');";
    execFileSync("docker", [
      "run",
      "-d",
      "--rm",
      "--name",
      name,
      "--network",
      RECEIVER_NETWORK,
      "--entrypoint",
      "node",
      RECEIVER_IMAGE,
      "-e",
      script,
    ]);
    // Give the receiver a moment to bind.
    await new Promise((r) => setTimeout(r, 1500));
    return {
      sendUrl: (path) => `http://${name}:8080${path}`,
      readHits: async () => {
        const out = execFileSync("docker", ["logs", name], { encoding: "utf-8" });
        return out
          .split("\n")
          .filter((l) => l.startsWith("HIT "))
          .map((l) => {
            const m = /^HIT (\S+) (.*)$/.exec(l)!;
            return { path: m[1], body: JSON.parse(m[2]) as string };
          });
      },
      stop: async () => {
        try {
          execFileSync("docker", ["rm", "-f", name], { stdio: "pipe" });
        } catch {
          /* already gone */
        }
      },
    };
  }

  const hits: ReceiverHit[] = [];
  const server = http.createServer((req, res) => {
    let raw = "";
    req.on("data", (c) => (raw += c));
    req.on("end", () => {
      hits.push({ path: req.url ?? "", body: raw });
      res.writeHead(200).end("ok");
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const port = (server.address() as AddressInfo).port;
  return {
    sendUrl: (path) => `http://127.0.0.1:${port}${path}`,
    readHits: async () => hits,
    stop: async () => {
      await new Promise<void>((r) => server.close(() => r()));
    },
  };
}
const skipContainer = skipAll || (!CONTAINER ? "set CY_TEST_CONTAINER" : false);
const skipActions =
  skipContainer || (!ALLOW_ACTIONS ? "set CY_TEST_ALLOW_ACTIONS=1 and use a cy-test* container" : false);

/** Minimal cookie-jar client. Secure cookies over plain http need X-Forwarded-Proto. */
class Client {
  private cookies = new Map<string, string>();
  csrf = "";

  async req(path: string, init: RequestInit & { json?: unknown } = {}) {
    const headers = new Headers(init.headers);
    headers.set("X-Forwarded-Proto", "https");
    if (this.cookies.size)
      headers.set(
        "Cookie",
        Array.from(this.cookies)
          .map(([k, v]) => `${k}=${v}`)
          .join("; "),
      );
    let body = init.body;
    if (init.json !== undefined) {
      headers.set("Content-Type", "application/json");
      body = JSON.stringify(init.json);
    }
    const res = await fetch(BASE + path, { ...init, headers, body, redirect: "manual" });
    for (const c of res.headers.getSetCookie()) {
      const [pair] = c.split(";");
      const i = pair.indexOf("=");
      this.cookies.set(pair.slice(0, i), pair.slice(i + 1));
    }
    return res;
  }

  async refreshCsrf() {
    this.csrf = ((await (await this.req("/api/auth/csrf")).json()) as { csrfToken: string }).csrfToken;
  }

  mutate(path: string, method: string, json?: unknown, csrf = this.csrf) {
    return this.req(path, { method, json, headers: csrf ? { "x-csrf-token": csrf } : {} });
  }
}

const admin = new Client();
let containerId = "";

before(async () => {
  if (skipAll) return;
  await admin.refreshCsrf();
  const res = await admin.mutate("/api/auth/login", "POST", { email: EMAIL, password: PASSWORD });
  assert.equal(res.status, 200, "login failed: check CY_TEST_EMAIL / CY_TEST_PASSWORD");
  await admin.refreshCsrf(); // the session is regenerated on login
  if (CONTAINER) {
    const list = (await (await admin.req(`/api/hosts/${HOST}/containers`)).json()) as Array<{
      id: string;
      name: string;
    }>;
    containerId = list.find((c) => c.name === CONTAINER)?.id ?? "";
  }
});

// ---------- public / auth ----------

test("health is public", { skip: skipAll }, async () => {
  const res = await fetch(`${BASE}/health`);
  assert.equal(res.status, 200);
  assert.equal(((await res.json()) as { ok: boolean }).ok, true);
});

test("favicons are served as images, not the SPA fallback", { skip: skipAll }, async () => {
  for (const [path, type] of [
    ["/favicon.ico", /^image\/(x-icon|vnd\.microsoft\.icon)/],
    ["/favicon.svg", /^image\/svg\+xml/],
    ["/apple-touch-icon.png", /^image\/png/],
  ] as const) {
    const res = await fetch(`${BASE}${path}`);
    assert.equal(res.status, 200, path);
    assert.match(res.headers.get("content-type") ?? "", type, path);
    assert.ok((await res.arrayBuffer()).byteLength > 0, path);
  }
  const html = await (await fetch(`${BASE}/`)).text();
  assert.match(html, /<link rel="icon" href="\/favicon\.svg"/);
});

test("CSRF: mutating request without a token is rejected", { skip: skipAll }, async () => {
  const anon = new Client();
  const res = await anon.mutate("/api/auth/login", "POST", { email: "x@y.z", password: "x".repeat(12) }, "");
  assert.equal(res.status, 403);
});

test("protected routes need a session", { skip: skipAll }, async () => {
  const anon = new Client();
  for (const p of [
    "/api/hosts",
    `/api/hosts/${HOST}/containers`,
    "/api/bookmarks",
    "/api/saved-searches",
    "/api/audit",
    `/api/hosts/${HOST}/logs`,
    `/api/hosts/${HOST}/disk`,
    `/api/hosts/${HOST}/images/dangling`,
  ]) {
    assert.equal((await anon.req(p)).status, 401, p);
  }
});

test("runtime-config omits hosts and authenticated GET /api/hosts returns list", { skip: skipAll }, async () => {
  const anon = new Client();
  const hostsRes = await admin.req("/api/hosts");
  assert.equal(hostsRes.status, 200);
  const hosts = (await hostsRes.json()) as Array<{ id: string; name: string }>;
  assert.ok(Array.isArray(hosts) && hosts.length > 0);

  const rcRes = await anon.req("/api/runtime-config");
  assert.equal(rcRes.status, 200);
  const rcText = await rcRes.text();
  const rcJson = JSON.parse(rcText) as Record<string, unknown>;
  assert.equal("hosts" in rcJson, false, "runtime-config must not include hosts");
  for (const h of hosts) {
    assert.equal(rcText.includes(h.id), false, `runtime-config leaked host id ${h.id}`);
    assert.equal(rcText.includes(h.name), false, `runtime-config leaked host name ${h.name}`);
  }
});

test("GET /api/auth/me returns the admin", { skip: skipAll }, async () => {
  const me = (await (await admin.req("/api/auth/me")).json()) as { user: { role: string } };
  assert.equal(me.user.role, "ADMIN");
});

// ---------- container logs / stats ----------

test("container logs snapshot (tail, since, grep)", { skip: skipContainer }, async () => {
  assert.ok(containerId, `container ${CONTAINER} not found on ${HOST}`);
  const base = `/api/hosts/${HOST}/containers/${containerId}/logs`;
  const all = (await (await admin.req(`${base}?tail=5000&since=3600s`)).json()) as { content: string };
  assert.equal(typeof all.content, "string");
  assert.ok(all.content.length > 0);
  // eslint-disable-next-line no-control-regex -- deliberately looking for Docker frame-header bytes
  assert.doesNotMatch(all.content, /[\x00-\x08]/, "demux leaked header bytes");
  const recent = (await (await admin.req(`${base}?tail=5000&since=5s`)).json()) as { content: string };
  assert.ok(recent.content.split("\n").length < all.content.split("\n").length, "since filter had no effect");
  const grep = (await (await admin.req(`${base}?tail=200&grep=tick`)).json()) as { content: string };
  for (const line of grep.content.split("\n").filter(Boolean)) assert.match(line, /tick/i);
});

test("container stats are numeric", { skip: skipContainer }, async () => {
  const res = await admin.req(`/api/hosts/${HOST}/containers/${containerId}/stats`);
  assert.equal(res.status, 200);
  const s = (await res.json()) as Record<string, unknown>;
  for (const k of ["cpuPct", "memPct", "memBytes", "netRx", "netTx"]) assert.equal(typeof s[k], "number", k);
});

async function readSse(path: string, ms = 3000): Promise<string> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), ms);
  let text = "";
  try {
    const res = await admin.req(path, { signal: ctrl.signal });
    assert.match(res.headers.get("content-type") ?? "", /text\/event-stream/);
    const reader = res.body!.getReader();
    const dec = new TextDecoder();
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      text += dec.decode(value, { stream: true });
    }
  } catch (e) {
    if ((e as Error).name !== "AbortError") throw e;
  } finally {
    clearTimeout(timer);
  }
  return text;
}

test("container live log stream (SSE)", { skip: skipContainer }, async () => {
  const text = await readSse(`/api/hosts/${HOST}/containers/${containerId}/logs/stream`);
  assert.match(text, /event: line\ndata: .+/);
});

test("log download (ADMIN)", { skip: skipContainer }, async () => {
  const res = await admin.req(
    `/api/logs/download?scope=container&hostId=${HOST}&containerId=${containerId}&tail=50&since=3600`,
  );
  assert.equal(res.status, 200);
  assert.match(res.headers.get("content-disposition") ?? "", /attachment/);
});

// ---------- host logs ----------

test("host logs list, snapshot and follow", { skip: skipAll }, async () => {
  const list = (await (await admin.req(`/api/hosts/${HOST}/logs`)).json()) as {
    logs: Array<{ name: string; exists: boolean }>;
  };
  const readable = list.logs.find((l) => l.exists);
  if (!readable) return; // non-local host: nothing to read
  const snap = await admin.req(`/api/hosts/${HOST}/logs/${readable.name}?tail=5`);
  assert.equal(snap.status, 200);
  assert.ok((await snap.text()).split("\n").filter(Boolean).length <= 5);
  const sse = await readSse(`/api/hosts/${HOST}/logs/${readable.name}?follow=1&follow=1&tail=3`);
  assert.match(sse, /event: line/);
  assert.equal((await admin.req(`/api/hosts/${HOST}/logs/../../etc/passwd`)).status, 404);
});

// ---------- bookmarks / saved searches / audit ----------

test("bookmarks CRUD", { skip: skipAll }, async () => {
  const created = await admin.mutate("/api/bookmarks", "POST", {
    containerId: "it-test",
    timestamp: new Date().toISOString(),
    note: "integration",
  });
  assert.equal(created.status, 201);
  const { id } = (await created.json()) as { id: number };
  const list = (await (await admin.req("/api/bookmarks?containerId=it-test")).json()) as Array<{ id: number }>;
  assert.ok(list.some((b) => b.id === id));
  assert.equal((await admin.mutate(`/api/bookmarks/${id}`, "DELETE")).status, 200);
});

test("saved searches CRUD", { skip: skipAll }, async () => {
  const created = await admin.mutate("/api/saved-searches", "POST", { name: "it-test", query: "level:error" });
  assert.equal(created.status, 201);
  const { id } = (await created.json()) as { id: number };
  assert.equal((await admin.mutate(`/api/saved-searches/${id}`, "DELETE")).status, 200);
});

test("audit log is readable by ADMIN", { skip: skipAll }, async () => {
  const res = await admin.req("/api/audit?limit=5&action=auth.");
  assert.equal(res.status, 200);
  const { entries } = (await res.json()) as { entries: Array<{ action: string }> };
  assert.ok(entries.some((e) => e.action === "auth.login"));
});

// Read-only, or refused before Docker is asked: this server uses the Docker of the
// machine it runs on. The removal itself is tested in unit/disk-route.test.ts.
test(
  "disk usage and the dangling image preview answer; a clean-up needs full image ids",
  { skip: skipContainer },
  async () => {
    const usage = (await (await admin.req(`/api/hosts/${HOST}/disk`)).json()) as Record<
      string,
      { total: number; size: number; reclaimable: number }
    >;
    assert.deepEqual(Object.keys(usage), ["images", "containers", "volumes", "buildCache"]);
    assert.ok(usage.images.total > 0 && usage.images.size > 0);
    assert.ok(usage.containers.total > 0);
    for (const entry of Object.values(usage)) assert.ok(entry.reclaimable <= entry.size);

    const preview = (await (await admin.req(`/api/hosts/${HOST}/images/dangling`)).json()) as {
      total: number;
      images: Array<{ id: string }>;
    };
    assert.equal(preview.images.length, Math.min(preview.total, 100));
    for (const image of preview.images) assert.match(image.id, /^sha256:[a-f0-9]{64}$/);

    for (const ids of [undefined, [], ["busybox:latest"], ["sha256:abc"]]) {
      assert.equal((await admin.mutate(`/api/hosts/${HOST}/images/cleanup`, "POST", { ids })).status, 400);
    }
  },
);

// ---------- user admin, password change & session revocation ----------

test(
  "user lifecycle: create viewer, RBAC, password change + session revocation, role change, reset, guards, delete & audit",
  { skip: skipAll },
  async () => {
    const testEmail = "cy-test-viewer@example.invalid";
    const initialPassword = "CyTestInitial_Pass_01!";
    const updatedPassword = "CyTestUpdated_Pass_02!";
    const resetPassword = "CyTestReset_Pass_03!";
    let createdUserId = "";

    // Clean up any leftover test user from an interrupted run before starting
    const initialUsers = (await (await admin.req("/api/users")).json()) as Array<{ id: string; email: string }>;
    const leftover = initialUsers.find((u) => u.email === testEmail);
    if (leftover) {
      await admin.mutate(`/api/users/${leftover.id}`, "DELETE");
    }

    try {
      // 1. Admin creates a cy-test VIEWER (and verify no password/totpSecret in response)
      const createRes = await admin.mutate("/api/users", "POST", {
        email: testEmail,
        role: "VIEWER",
        password: initialPassword,
      });
      assert.equal(createRes.status, 201);
      const createdUser = (await createRes.json()) as Record<string, unknown>;
      assert.equal(createdUser.email, testEmail);
      assert.equal(createdUser.role, "VIEWER");
      assert.equal("password" in createdUser, false, "password hash must never be returned");
      assert.equal("totpSecret" in createdUser, false, "totpSecret must never be returned");
      createdUserId = String(createdUser.id);

      // Duplicate email -> 409
      const dupRes = await admin.mutate("/api/users", "POST", {
        email: testEmail,
        role: "VIEWER",
        password: initialPassword,
      });
      assert.equal(dupRes.status, 409);

      // 2. Log in as VIEWER in two separate cookie jars (two active sessions)
      const viewerSessionA = new Client();
      await viewerSessionA.refreshCsrf();
      assert.equal(
        (await viewerSessionA.mutate("/api/auth/login", "POST", { email: testEmail, password: initialPassword }))
          .status,
        200,
      );
      await viewerSessionA.refreshCsrf();

      const viewerSessionB = new Client();
      await viewerSessionB.refreshCsrf();
      assert.equal(
        (await viewerSessionB.mutate("/api/auth/login", "POST", { email: testEmail, password: initialPassword }))
          .status,
        200,
      );
      await viewerSessionB.refreshCsrf();

      // Create a bookmark & saved search as VIEWER so we can verify cascade delete later
      assert.equal(
        (
          await viewerSessionA.mutate("/api/bookmarks", "POST", {
            containerId: "cy-test-container",
            timestamp: new Date().toISOString(),
            note: "viewer-bookmark",
          })
        ).status,
        201,
      );
      assert.equal(
        (
          await viewerSessionA.mutate("/api/saved-searches", "POST", {
            name: "viewer-search",
            query: "level:error",
          })
        ).status,
        201,
      );

      // 3. VIEWER gets 403 on /api/users
      assert.equal((await viewerSessionA.req("/api/users")).status, 403);
      assert.equal(
        (
          await viewerSessionA.mutate("/api/users", "POST", {
            email: "another@example.invalid",
            role: "VIEWER",
            password: initialPassword,
          })
        ).status,
        403,
      );

      // 4. VIEWER changes own password: wrong current = 401, short = 400, same = 400, >72B = 400, ok = 200
      assert.equal(
        (
          await viewerSessionA.mutate("/api/auth/change-password", "POST", {
            currentPassword: "WrongCurrentPassword_99!",
            newPassword: updatedPassword,
          })
        ).status,
        401,
      );
      assert.equal(
        (
          await viewerSessionA.mutate("/api/auth/change-password", "POST", {
            currentPassword: initialPassword,
            newPassword: "short",
          })
        ).status,
        400,
      );
      assert.equal(
        (
          await viewerSessionA.mutate("/api/auth/change-password", "POST", {
            currentPassword: initialPassword,
            newPassword: initialPassword,
          })
        ).status,
        400,
      );
      assert.equal(
        (
          await viewerSessionA.mutate("/api/auth/change-password", "POST", {
            currentPassword: initialPassword,
            newPassword: "🐳".repeat(19), // 76 UTF-8 bytes
          })
        ).status,
        400,
      );

      const changeOk = await viewerSessionA.mutate("/api/auth/change-password", "POST", {
        currentPassword: initialPassword,
        newPassword: updatedPassword,
      });
      assert.equal(changeOk.status, 200);
      await viewerSessionA.refreshCsrf();

      // Old session in second cookie jar (viewerSessionB) is now revoked (401)
      assert.equal((await viewerSessionB.req("/api/auth/me")).status, 401);
      assert.equal((await viewerSessionB.req("/api/bookmarks")).status, 401);

      // Caller's own session (viewerSessionA) remains authenticated (200)
      assert.equal((await viewerSessionA.req("/api/auth/me")).status, 200);
      assert.equal((await viewerSessionA.req("/api/bookmarks")).status, 200);

      // 5. Admin promotes VIEWER -> ADMIN and demotes ADMIN -> VIEWER (bumps sessionVersion)
      const promoteRes = await admin.mutate(`/api/users/${createdUserId}`, "PATCH", { role: "ADMIN" });
      assert.equal(promoteRes.status, 200);
      assert.equal(((await promoteRes.json()) as { role: string }).role, "ADMIN");

      // Role change bumped sessionVersion, so viewerSessionA is revoked (401)
      assert.equal((await viewerSessionA.req("/api/auth/me")).status, 401);

      const demoteRes = await admin.mutate(`/api/users/${createdUserId}`, "PATCH", { role: "VIEWER" });
      assert.equal(demoteRes.status, 200);
      assert.equal(((await demoteRes.json()) as { role: string }).role, "VIEWER");

      // 6. Admin resets password for test user
      const resetRes = await admin.mutate(`/api/users/${createdUserId}/reset-password`, "POST", {
        newPassword: resetPassword,
      });
      assert.equal(resetRes.status, 200);

      // Test user can log in with the reset password
      const viewerSessionC = new Client();
      await viewerSessionC.refreshCsrf();
      assert.equal(
        (await viewerSessionC.mutate("/api/auth/login", "POST", { email: testEmail, password: resetPassword })).status,
        200,
      );

      // 7. Self-delete & self-demote guards (403) and last-admin guards
      const adminMe = (await (await admin.req("/api/auth/me")).json()) as { user: { id: string; email: string } };
      assert.equal((await admin.mutate(`/api/users/${adminMe.user.id}`, "DELETE")).status, 403);
      assert.equal((await admin.mutate(`/api/users/${adminMe.user.id}`, "PATCH", { role: "VIEWER" })).status, 403);

      // 8. Delete test user cleans up user + bookmarks + saved searches
      const delRes = await admin.mutate(`/api/users/${createdUserId}`, "DELETE");
      assert.equal(delRes.status, 200);
      createdUserId = "";

      // Revoked session after delete returns 401
      assert.equal((await viewerSessionC.req("/api/auth/me")).status, 401);

      // 9. Verify audit log entries for all mutations
      const auditRes = await admin.req("/api/audit?limit=50");
      assert.equal(auditRes.status, 200);
      const { entries } = (await auditRes.json()) as {
        entries: Array<{ action: string; outcome: string; target: string | null }>;
      };
      for (const expectedAction of [
        "auth.password_change",
        "user.create",
        "user.role_change",
        "user.password_reset",
        "user.delete",
      ]) {
        assert.ok(
          entries.some((e) => e.action === expectedAction && e.target === testEmail),
          `missing audit entry for ${expectedAction} on ${testEmail}`,
        );
      }
    } finally {
      if (createdUserId) {
        await admin.mutate(`/api/users/${createdUserId}`, "DELETE");
      }
    }
  },
);

// ---------- Prisma-backed alerts & historical metrics (SQLite) ----------

test("alerts CRUD and historical metrics endpoints work on SQLite", async () => {
  // 1. Runtime config advertises alerts, historicalMetrics, and restartTracking enabled
  const cfgRes = await admin.req("/api/runtime-config");
  assert.equal(cfgRes.status, 200);
  const cfg = (await cfgRes.json()) as {
    database?: { type: string; isSQLite: boolean };
    features?: { alerts: boolean; historicalMetrics: boolean; restartTracking: boolean };
  };
  assert.equal(cfg.database?.isSQLite, true);
  assert.equal(cfg.features?.alerts, true);
  assert.equal(cfg.features?.historicalMetrics, true);
  assert.equal(cfg.features?.restartTracking, true);

  // 2. Notification channel + alert rule CRUD round-trip
  let channelId = 0;
  let ruleId = 0;
  try {
    // Changed assertion (was: type "browser" with empty config, expecting 201):
    // 7.0 no longer accepts the browser type on save (major-version rule), so the
    // round-trip now uses a webhook channel. The CRUD intent — create, list,
    // patch, delete — is unchanged and equally strong. Documented in
    // evidence/b5-assertions.md.
    const chRes = await admin.mutate("/api/alerts/channels", "POST", {
      name: "ci-webhook-channel",
      type: "webhook",
      config: JSON.stringify({ url: "https://hooks.example.invalid/ci" }),
      enabled: "true",
    });
    assert.equal(chRes.status, 201);
    const ch = (await chRes.json()) as { id: number; name: string };
    channelId = ch.id;
    assert.ok(channelId > 0);

    const ruleRes = await admin.mutate("/api/alerts/rules", "POST", {
      name: "ci-high-cpu",
      conditionType: "cpu_percent",
      operator: ">",
      threshold: "95",
      durationMinutes: 5,
      channelId,
      enabled: "true",
    });
    assert.equal(ruleRes.status, 201);
    const rule = (await ruleRes.json()) as { id: number; name: string };
    ruleId = rule.id;
    assert.ok(ruleId > 0);

    const listRules = await admin.req("/api/alerts/rules");
    assert.equal(listRules.status, 200);
    const rules = (await listRules.json()) as Array<{ id: number }>;
    assert.ok(rules.some((r) => r.id === ruleId));

    const patchRule = await admin.mutate(`/api/alerts/rules/${ruleId}`, "PATCH", { enabled: "false" });
    assert.equal(patchRule.status, 200);
    assert.equal(((await patchRule.json()) as { enabled: string }).enabled, "false");

    // Partial PATCH must preserve omitted fields (enabled, durationMinutes)
    const patchName = await admin.mutate(`/api/alerts/rules/${ruleId}`, "PATCH", { name: "ci-high-cpu-renamed" });
    assert.equal(patchName.status, 200);
    const renamed = (await patchName.json()) as { name: string; enabled: string; durationMinutes: number };
    assert.equal(renamed.name, "ci-high-cpu-renamed");
    assert.equal(renamed.enabled, "false");
    assert.equal(renamed.durationMinutes, 5);

    const histRes = await admin.req("/api/alerts/history?limit=10");
    assert.equal(histRes.status, 200);
    assert.ok(Array.isArray(await histRes.json()));

    // 3. Historical metrics export answers 200 CSV without 503
    const csvRes = await admin.req(`/api/hosts/${HOST}/metrics/export/csv?days=7`);
    assert.equal(csvRes.status, 200);
    assert.match(csvRes.headers.get("content-type") ?? "", /text\/csv/);
  } finally {
    if (ruleId) await admin.mutate(`/api/alerts/rules/${ruleId}`, "DELETE");
    if (channelId) await admin.mutate(`/api/alerts/channels/${channelId}`, "DELETE");
  }
});

test("B7: the first hourly row endpoint answers for the empty history chart", { skip: skipContainer }, async () => {
  assert.ok(containerId, `container ${CONTAINER} not found on ${HOST}`);
  const res = await admin.req(`/api/hosts/${HOST}/containers/${containerId}/metrics/history/first`);
  assert.equal(res.status, 200);
  const body = (await res.json()) as { firstAggregatedAt: string | null };
  assert.ok(
    body.firstAggregatedAt === null || typeof body.firstAggregatedAt === "string",
    "firstAggregatedAt is an ISO string or null",
  );
  // A container that never existed answers null, not an error: the chart can
  // always render its empty state.
  const none = await admin.req(`/api/hosts/${HOST}/containers/does-not-exist/metrics/history/first`);
  assert.equal(none.status, 200);
  assert.equal(((await none.json()) as { firstAggregatedAt: string | null }).firstAggregatedAt, null);
});

// ---------- container actions (opt-in, cy-test* only) ----------

test("container lifecycle actions", { skip: skipActions }, async () => {
  const act = async (action: string) => {
    const res = await admin.mutate(`/api/hosts/${HOST}/containers/${containerId}/actions`, "POST", { action });
    return { status: res.status, body: (await res.json()) as { state?: string; noop?: boolean } };
  };
  assert.equal((await act("explode")).status, 400);
  let r = await act("pause");
  assert.equal(r.body.state, "paused");
  assert.equal((await act("pause")).status, 409);
  r = await act("unpause");
  assert.equal(r.body.state, "running");
  r = await act("stop");
  assert.equal(r.body.state, "exited");
  r = await act("stop");
  assert.equal(r.body.noop, true);
  r = await act("start");
  assert.equal(r.body.state, "running");
  r = await act("restart");
  assert.equal(r.body.state, "running");
});

// ---------- B4/F2 container events ----------

interface EventJson {
  id: number;
  hostId: string;
  containerId: string;
  containerName: string | null;
  action: string;
  attributes: Record<string, string> | null;
  createdAt: string;
}

/** Persistent SSE frame reader: frames are parsed once, awaited many times. */
class SseFrames {
  private reader: ReadableStreamDefaultReader<Uint8Array>;
  private decoder = new TextDecoder();
  private buffer = "";
  private queue: EventJson[] = [];
  private waiters: Array<() => void> = [];
  private done = false;

  constructor(res: Response) {
    assert.equal(res.status, 200, "stream must open");
    assert.match(res.headers.get("content-type") ?? "", /text\/event-stream/);
    this.reader = res.body!.getReader();
    void this.pump();
  }

  private async pump() {
    try {
      for (;;) {
        const { done, value } = await this.reader.read();
        if (done) break;
        this.buffer += this.decoder.decode(value, { stream: true });
        let idx = this.buffer.indexOf("\n\n");
        while (idx !== -1) {
          const frame = this.buffer.slice(0, idx);
          this.buffer = this.buffer.slice(idx + 2);
          if (frame.startsWith("event: event")) {
            const dataLine = frame.split("\n").find((l) => l.startsWith("data: "));
            if (dataLine) this.queue.push(JSON.parse(dataLine.slice(6)) as EventJson);
          }
          idx = this.buffer.indexOf("\n\n");
        }
        this.waiters.splice(0).forEach((w) => w());
      }
    } catch {
      // Stream closed or cancelled.
    } finally {
      this.done = true;
      this.waiters.splice(0).forEach((w) => w());
    }
  }

  /** Next queued event matching `pick`, or null when the timeout wins. */
  async next(pick: (e: EventJson) => boolean, timeoutMs: number): Promise<EventJson | null> {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      const idx = this.queue.findIndex(pick);
      if (idx !== -1) return this.queue.splice(idx, 1)[0];
      if (this.done || Date.now() >= deadline) return null;
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, Math.max(1, deadline - Date.now()));
        this.waiters.push(() => {
          clearTimeout(timer);
          resolve();
        });
      });
    }
  }

  isDone(): boolean {
    return this.done;
  }

  /** Drop queued frames (used to separate measurement phases). */
  clear() {
    this.queue.length = 0;
  }

  async close() {
    await this.reader.cancel().catch(() => {});
  }
}

test("B4: events routes need a session", { skip: skipAll }, async () => {
  const anon = new Client();
  assert.equal((await anon.req(`/api/hosts/${HOST}/events`)).status, 401);
  assert.equal((await anon.req(`/api/hosts/${HOST}/events/stream`)).status, 401);
});

test("B4: GET events returns the documented array shape", { skip: skipAll }, async () => {
  const res = await admin.req(`/api/hosts/${HOST}/events?limit=5`);
  assert.equal(res.status, 200);
  const events = (await res.json()) as EventJson[];
  assert.ok(Array.isArray(events));
  assert.ok(events.length <= 5);
  for (const e of events) {
    assert.equal(typeof e.id, "number");
    assert.equal(e.hostId, HOST);
    assert.equal(typeof e.containerId, "string");
    assert.equal(typeof e.action, "string");
    assert.equal(typeof e.createdAt, "string");
    assert.ok("attributes" in e);
  }
});

test(
  "B4: start and stop events reach the stream within 3s of the action",
  { skip: skipActions, timeout: 30_000 },
  async (t) => {
    assert.ok(containerId, "CY_TEST_CONTAINER must exist in the container list");
    const frames = new SseFrames(await admin.req(`/api/hosts/${HOST}/events/stream`));
    try {
      // Give the stream a moment to subscribe before acting.
      await new Promise((r) => setTimeout(r, 500));

      const act = async (action: string) => {
        const started = Date.now();
        const res = await admin.mutate(`/api/hosts/${HOST}/containers/${containerId}/actions`, "POST", { action });
        assert.equal(res.status, 200, `action ${action} failed`);
        return Date.now() - started;
      };

      // Ensure a known running state first: starting an already-running
      // container is a noop and emits no event (the lifecycle test above leaves
      // it running).
      await act("start");
      frames.clear();

      // Stop waits out Docker's grace period inside the action response, so the
      // delivery budget is measured from the response; the action duration is
      // recorded next to it.
      const stopActionMs = await act("stop");
      const stopEvent = await frames.next(
        (e) => e.containerId === containerId && ["stop", "die", "kill"].includes(e.action),
        3_000,
      );
      assert.ok(stopEvent, "no stop event within 3s of the action response");
      t.diagnostic(`stop: action ${stopActionMs}ms (includes Docker grace period), event ${stopEvent.action}`);

      // Start is fast (no grace period): the strict request-to-event budget.
      // The queue is cleared first so only the new event can satisfy it.
      frames.clear();
      const startedAt = Date.now();
      const startActionMs = await act("start");
      const startEvent = await frames.next((e) => e.containerId === containerId && e.action === "start", 3_000);
      assert.ok(startEvent, "no start event within 3s of the action");
      const startTotalMs = Date.now() - startedAt;
      t.diagnostic(`start: action ${startActionMs}ms, request-to-event ${startTotalMs}ms`);
      assert.ok(startTotalMs < 3_000, `start event took ${startTotalMs}ms from the request`);
    } finally {
      await frames.close();
    }
  },
);

// ---------- B5: alerts (F1 + rest of D12) ----------

test("B5: email and browser channel types are rejected on save", { skip: skipAll }, async () => {
  for (const type of ["email", "browser"]) {
    const res = await admin.mutate("/api/alerts/channels", "POST", {
      name: `ci-${type}`,
      type,
      config: JSON.stringify({}),
    });
    assert.equal(res.status, 400, `${type} channel should be rejected, got ${res.status}`);
  }
});

test("B5: a bad container filter is rejected on save and a good one is accepted", { skip: skipAll }, async () => {
  let channelId = 0;
  let ruleId = 0;
  try {
    const chRes = await admin.mutate("/api/alerts/channels", "POST", {
      name: "ci-b5-filter-channel",
      type: "webhook",
      config: JSON.stringify({ url: "https://hooks.example.invalid/ci" }),
    });
    assert.equal(chRes.status, 201);
    channelId = ((await chRes.json()) as { id: number }).id;

    const bad = await admin.mutate("/api/alerts/rules", "POST", {
      name: "ci-bad-filter",
      conditionType: "container_status",
      operator: "==",
      threshold: "exited",
      containerFilter: "{not json",
      channelId,
    });
    assert.equal(bad.status, 400, `bad filter should be rejected, got ${bad.status}`);

    const good = await admin.mutate("/api/alerts/rules", "POST", {
      name: "ci-good-filter",
      conditionType: "container_status",
      operator: "==",
      threshold: "exited",
      containerFilter: JSON.stringify({ names: ["ci-nonexistent"] }),
      channelId,
    });
    assert.equal(good.status, 201);
    ruleId = ((await good.json()) as { id: number }).id;
  } finally {
    if (ruleId) await admin.mutate(`/api/alerts/rules/${ruleId}`, "DELETE");
    if (channelId) await admin.mutate(`/api/alerts/channels/${channelId}`, "DELETE");
  }
});

test("B5: an ntfy channel test delivery reaches a local receiver", { skip: skipAll, timeout: 60_000 }, async () => {
  const receiver = await startReceiver();
  let channelId = 0;
  try {
    const chRes = await admin.mutate("/api/alerts/channels", "POST", {
      name: "ci-ntfy-channel",
      type: "ntfy",
      config: JSON.stringify({ url: receiver.sendUrl(""), topic: "ci-alerts" }),
    });
    const chBody = (await chRes.json()) as { id?: number; error?: string };
    assert.equal(chRes.status, 201, `ntfy channel create: ${chRes.status} ${JSON.stringify(chBody)}`);
    channelId = chBody.id ?? 0;

    const testRes = await admin.mutate(`/api/alerts/channels/${channelId}/test`, "POST", {});
    const testBody = (await testRes.json().catch(() => ({}))) as { error?: string };
    assert.equal(testRes.status, 200, `ntfy test send: ${testRes.status} ${JSON.stringify(testBody)}`);
    const hits = await receiver.readHits();
    assert.equal(hits.length, 1, "receiver should get exactly one test notification");
    assert.equal(hits[0].path, "/");
    const sent = JSON.parse(hits[0].body) as { topic: string; message: string };
    assert.equal(sent.topic, "ci-alerts");
    assert.match(sent.message, /Test notification from ContainerYard/);
  } finally {
    if (channelId) await admin.mutate(`/api/alerts/channels/${channelId}`, "DELETE");
    await receiver.stop();
  }
});

test(
  "B5: a rule fires once and resolves once against a local receiver",
  { skip: skipAll || skipActions, timeout: 240_000 },
  async () => {
    // The Accept condition: a local receiver gets exactly one "firing" and one
    // "resolved". The worker checks every 30s, so this waits through up to
    // three cycles per phase.
    if (!CONTAINER || !containerId) return;
    const receiver = await startReceiver();

    const containerName = CONTAINER;
    let channelId = 0;
    let ruleId = 0;
    const act = (action: string) =>
      admin.mutate(`/api/hosts/${HOST}/containers/${containerId}/actions`, "POST", { action });

    const waitForHits = async (n: number, timeoutMs: number) => {
      const deadline = Date.now() + timeoutMs;
      let hits: ReceiverHit[] = [];
      while (Date.now() < deadline) {
        hits = await receiver.readHits();
        if (hits.length >= n) return hits;
        await new Promise((r) => setTimeout(r, 500));
      }
      return hits;
    };

    try {
      // Known running state first (starting a running container emits nothing).
      await act("start");
      await new Promise((r) => setTimeout(r, 2_000));

      const chRes = await admin.mutate("/api/alerts/channels", "POST", {
        name: "ci-fire-channel",
        type: "webhook",
        config: JSON.stringify({ url: receiver.sendUrl("/hook") }),
      });
      assert.equal(chRes.status, 201);
      channelId = ((await chRes.json()) as { id: number }).id;

      const ruleRes = await admin.mutate("/api/alerts/rules", "POST", {
        name: "ci-fire-once",
        conditionType: "container_status",
        operator: "==",
        threshold: "exited",
        containerFilter: JSON.stringify({ names: [containerName] }),
        channelId,
      });
      assert.equal(ruleRes.status, 201);
      ruleId = ((await ruleRes.json()) as { id: number }).id;

      // Stop the container: within three worker cycles the rule fires once.
      const stopRes = await act("stop");
      assert.equal(stopRes.status, 200);
      const afterStop = await waitForHits(1, 100_000);
      assert.ok(afterStop.length >= 1, "no firing notification within 100s of the stop");
      assert.equal(afterStop.length, 1, `expected exactly one firing notification, got ${afterStop.length}`);
      assert.match(afterStop[0].body, /Alert: ci-fire-once/);

      // Start it again: the rule clears and exactly one resolved notice follows.
      const startRes = await act("start");
      assert.equal(startRes.status, 200);
      const afterStart = await waitForHits(2, 100_000);
      assert.ok(afterStart.length >= 2, "no resolved notification within 100s of the start");
      // The tracker makes duplicates impossible; a short settle confirms it.
      await new Promise((r) => setTimeout(r, 5_000));
      const finalHits = await receiver.readHits();
      assert.equal(finalHits.length, 2, `expected exactly one firing + one resolved, got ${finalHits.length}`);
      assert.match(finalHits[1].body, /Resolved: ci-fire-once/);

      // The history row is marked resolved.
      const histRes = await admin.req("/api/alerts/history?limit=50");
      const rows = (await histRes.json()) as Array<{ ruleId: number; resolvedAt: string | null }>;
      const mine = rows.filter((r) => r.ruleId === ruleId);
      assert.ok(mine.length >= 1, "history row for the rule");
      assert.ok(
        mine.every((r) => r.resolvedAt !== null),
        "history row marked resolved",
      );
    } finally {
      if (ruleId) await admin.mutate(`/api/alerts/rules/${ruleId}`, "DELETE");
      if (channelId) await admin.mutate(`/api/alerts/channels/${channelId}`, "DELETE");
      await act("start").catch(() => {});
      await receiver.stop();
    }
  },
);

test("B4: the events stream ends when the session ends", { skip: skipAll, timeout: 40_000 }, async () => {
  // Runs last in this file: it logs out the shared admin session.
  const res = await admin.req(`/api/hosts/${HOST}/events/stream`);
  const frames = new SseFrames(res);
  const logoutRes = await admin.mutate("/api/auth/logout", "POST", {});
  assert.ok([200, 204].includes(logoutRes.status), `logout status ${logoutRes.status}`);

  // The heartbeat (15s) checks the session store and closes the stream.
  const deadline = Date.now() + 25_000;
  while (!frames.isDone() && Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 250));
  }
  assert.ok(frames.isDone(), "stream did not close within 25s of logout");
  await frames.close();
});
