/**
 * Regression tests for the 2026-11-28 security audit
 * (docs/security/SECURITY_AUDIT_2026-11-28.md). One describe block per finding.
 */
import "./_testEnv";
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { pathToFileURL } from "node:url";
import { clampLogTail, MAX_LOG_TAIL } from "../../src/services/docker";
import { isDockerContainerPath, urlForLog } from "../../src/services/cadvisor";
import { escapeCsvField, MAX_METRICS_DAYS, safeParseInt } from "../../src/routes/metrics";
import {
  channelConfigForRole,
  containerDetailForRole,
  eventAttributesForRole,
  HIDDEN_VALUE,
  labelsForRole,
  summaryForRole,
} from "../../src/lib/redact";
import type { ContainerDetail } from "../../src/models/containers";
import { isPlaceholderSecret, redisUrlHasPlaceholderPassword } from "../../src/lib/placeholderSecrets";

describe("CY-01: container log tail is clamped to 1..MAX_LOG_TAIL", () => {
  test("negative and zero tails become 1 (Docker reads a negative tail as 'all lines')", () => {
    assert.equal(clampLogTail("-1"), 1);
    assert.equal(clampLogTail(-5), 1);
    assert.equal(clampLogTail("0"), 1);
  });
  test("large tails are capped and junk falls back to the default", () => {
    assert.equal(clampLogTail("999999"), MAX_LOG_TAIL);
    assert.equal(clampLogTail("abc"), 500);
    assert.equal(clampLogTail(undefined), 500);
    assert.equal(clampLogTail("200"), 200);
  });
});

describe("CY-02: notification channel config is redacted for non-admins", () => {
  const config = JSON.stringify({
    url: "https://hooks.example.com/services/T000/B000/secret-token",
    headers: { Authorization: "Bearer abcd1234" },
    payload: { channel: "#ops" },
  });

  test("ADMIN gets the stored config unchanged", () => {
    assert.equal(channelConfigForRole(config, "ADMIN"), config);
  });

  test("VIEWER gets the url origin only and every other value hidden", () => {
    const out = channelConfigForRole(config, "VIEWER");
    assert.ok(!out.includes("secret-token"));
    assert.ok(!out.includes("abcd1234"));
    const parsed = JSON.parse(out);
    assert.equal(parsed.url, `https://hooks.example.com/${HIDDEN_VALUE}`);
    assert.deepEqual(parsed.headers, { Authorization: HIDDEN_VALUE });
    assert.deepEqual(parsed.payload, { channel: HIDDEN_VALUE });
  });

  test("unparseable or non-object configs are fully hidden", () => {
    assert.equal(channelConfigForRole("not json", undefined), JSON.stringify(HIDDEN_VALUE));
    assert.equal(channelConfigForRole('"https://x/y"', "VIEWER"), JSON.stringify(HIDDEN_VALUE));
  });
});

describe("CY-03: container command arguments and host mount paths are admin-only", () => {
  const detail = {
    id: "abc",
    hostId: "local",
    provider: "DOCKER",
    name: "redis",
    image: "redis:7-alpine",
    state: "running",
    status: "running",
    createdAt: "2026-11-28T00:00:00.000Z",
    labels: {},
    networks: [],
    ports: [],
    command: "redis-server --requirepass s3cr3t-pass --appendonly yes",
    env: [{ key: "REDISCLI_AUTH", value: "s3cr3t-pass" }],
    mounts: [{ source: "/srv/data/redis", destination: "/data", mode: "rw", rw: true }],
  } as unknown as ContainerDetail;

  test("VIEWER sees container paths and env names only, no command", () => {
    const out = containerDetailForRole(detail, "VIEWER");
    assert.equal(out.command, HIDDEN_VALUE);
    assert.ok(!JSON.stringify(out).includes("s3cr3t-pass"));
    assert.equal(out.mounts[0].source, HIDDEN_VALUE);
    assert.equal(out.mounts[0].destination, "/data");
    assert.deepEqual(out.env, [{ key: "REDISCLI_AUTH", value: HIDDEN_VALUE }]);
  });

  test("an args-only Cmd (image with an entrypoint) is hidden too", () => {
    const argsOnly = { ...detail, command: "--password=s3cr3t-pass" } as ContainerDetail;
    assert.equal(containerDetailForRole(argsOnly, "VIEWER").command, HIDDEN_VALUE);
  });

  test("ADMIN sees the full detail", () => {
    const out = containerDetailForRole(detail, "ADMIN");
    assert.equal(out.command, detail.command);
    assert.deepEqual(out.mounts, detail.mounts);
    assert.deepEqual(out.env, detail.env);
  });
});

describe("CY-04: .env.example placeholder secrets are refused at startup", () => {
  test("every placeholder shipped in .env.example is detected", () => {
    const example = fs.readFileSync(path.resolve(process.cwd(), ".env.example"), "utf8");
    for (const key of ["SESSION_SECRET", "ADMIN_PASSWORD", "REDIS_PASSWORD"]) {
      const line = example.split("\n").find((l) => l.startsWith(`${key}=`));
      assert.ok(line, `${key} missing from .env.example`);
      assert.equal(isPlaceholderSecret(line.slice(key.length + 1)), true, `${key} placeholder not detected`);
    }
  });

  test("real values pass, and REDIS_URL passwords are checked", () => {
    assert.equal(isPlaceholderSecret("0123456789abcdef0123456789abcdef"), false);
    assert.equal(isPlaceholderSecret(undefined), false);
    assert.equal(redisUrlHasPlaceholderPassword("redis://:change-me-redis-password@redis:6379/0"), true);
    assert.equal(redisUrlHasPlaceholderPassword("redis://:Zx81-real-pass@redis:6379/0"), false);
    assert.equal(redisUrlHasPlaceholderPassword("redis://127.0.0.1:6379"), false);
  });

  test("docker/entrypoint.mjs refuses the placeholders before seeding", () => {
    const script = path.resolve(process.cwd(), "docker/entrypoint.mjs");
    const r = spawnSync(process.execPath, [script], {
      env: {
        PATH: process.env.PATH ?? "",
        SESSION_SECRET: "x".repeat(40),
        DATABASE_URL: "file:/nonexistent/app.db",
        REDIS_URL: "redis://:real-pass@redis:6379/0",
        ALLOWED_ORIGINS: "https://example.com",
        ADMIN_EMAIL: "admin@example.com",
        ADMIN_PASSWORD: "change-me-please",
        REDIS_PASSWORD: "real-pass",
      },
      encoding: "utf8",
      timeout: 10_000,
    });
    assert.notEqual(r.status, 0);
    assert.match(r.stderr, /ADMIN_PASSWORD is still set to the \.env\.example placeholder/);
  });
});

describe("CY-21: cAdvisor container path check is anchored at both ends", () => {
  const ID = "0123456789abcdef".repeat(4);
  test("real cgroup v1/v2 names, including nested parents, still match", () => {
    assert.equal(isDockerContainerPath(`/docker/${ID}`), true);
    assert.equal(isDockerContainerPath(`/system.slice/docker-${ID}.scope`), true);
    assert.equal(isDockerContainerPath(`/kubepods.slice/pod_1/docker-${ID}.scope`), true);
  });
  test("traversal, query and fragment tricks are rejected", () => {
    for (const bad of [
      `/../../x?y=/docker/${ID}`,
      `/../metrics/docker/${ID}`,
      `/a/./docker/${ID}`,
      `/a?b/docker/${ID}`,
      `/a#b/docker/${ID}`,
      `/a%2Fb/docker/${ID}`,
      `docker/${ID}`,
    ]) {
      assert.equal(isDockerContainerPath(bad), false, bad);
    }
  });
});

describe("CY-20: CSV export neutralises spreadsheet formulas", () => {
  test("fields starting with = + - @ TAB or CR get a leading quote", () => {
    assert.equal(escapeCsvField('=HYPERLINK("http://x")'), `"'=HYPERLINK(""http://x"")"`);
    assert.equal(escapeCsvField("+1"), "'+1");
    assert.equal(escapeCsvField("-2"), "'-2");
    assert.equal(escapeCsvField("@SUM(A1)"), "'@SUM(A1)");
    assert.equal(escapeCsvField("\tcmd"), "'\tcmd");
  });
  test("ordinary values are unchanged, commas still quoted", () => {
    assert.equal(escapeCsvField("web-1"), "web-1");
    assert.equal(escapeCsvField("a,b"), '"a,b"');
  });
});

describe("CY-06: metrics windows are capped at the documented 90 days", () => {
  test("days above the cap are clamped, the UI choices are unchanged", () => {
    assert.equal(MAX_METRICS_DAYS, 90);
    assert.equal(safeParseInt("365", 7, MAX_METRICS_DAYS), 90);
    for (const d of ["7", "30", "90"]) assert.equal(safeParseInt(d, 7, MAX_METRICS_DAYS), Number(d));
  });
});

describe("CY-22: monitoring tables are pruned", () => {
  test("metrics default to 90 days; alert history only when opted in", async () => {
    const { prisma } = await import("../../src/db/client");
    assert.ok(prisma);
    const calls: Array<{ table: string; cutoff: Date }> = [];
    Object.assign(prisma.containerMetricsHourly, {
      deleteMany: async ({ where }: { where: { aggregatedAt: { lt: Date } } }) => {
        calls.push({ table: "metrics", cutoff: where.aggregatedAt.lt });
        return { count: 3 };
      },
    });
    Object.assign(prisma.alertHistory, {
      groupBy: async () => [], // no host with too many rows
      deleteMany: async ({ where }: { where: { createdAt: { lt: Date } } }) => {
        calls.push({ table: "history", cutoff: where.createdAt.lt });
        return { count: 2 };
      },
    });
    const { pruneMonitoring } = await import("../../src/services/retention");
    const now = Date.UTC(2026, 10, 28);
    const day = 24 * 60 * 60 * 1000;

    assert.deepEqual(await pruneMonitoring({}, now), { metrics: 3, alertHistory: 0 });
    assert.deepEqual(calls, [{ table: "metrics", cutoff: new Date(now - 90 * day) }]);

    calls.length = 0;
    assert.deepEqual(await pruneMonitoring({ METRICS_RETENTION_DAYS: "0", ALERT_HISTORY_RETENTION_DAYS: "30" }, now), {
      metrics: 0,
      alertHistory: 2,
    });
    assert.deepEqual(calls, [{ table: "history", cutoff: new Date(now - 30 * day) }]);
  });
});

describe("CY-24: cAdvisor URLs are logged without credentials", () => {
  test("userinfo and query string are stripped", () => {
    assert.equal(
      urlForLog("http://user:pa55w0rd@cadvisor.example:8080/base/?token=abc"),
      "http://cadvisor.example:8080/base/",
    );
    assert.equal(urlForLog("https://cadvisor.example"), "https://cadvisor.example");
    assert.equal(urlForLog("not a url with secret"), "<invalid URL>");
  });
});

describe("CY-10: SSE heartbeats end streams whose session is gone from the store", () => {
  test("sessionStillStored follows the store, not the request's own copy", async () => {
    const { sessionStillStored } = await import("../../src/lib/sseGuard");
    const store = new Map<string, unknown>([["sid-1", { user: { id: "u1" } }]]);
    const req = {
      session: { user: { id: "u1" } },
      sessionID: "sid-1",
      sessionStore: { get: (id: string, cb: (e: unknown, d: unknown) => void) => cb(null, store.get(id) ?? null) },
    } as unknown as import("express").Request;
    assert.equal(await sessionStillStored(req), true);
    store.delete("sid-1"); // logout / expiry
    assert.equal(await sessionStillStored(req), false);
    assert.equal(await sessionStillStored({ session: {} } as unknown as import("express").Request), false);
  });
});

describe("CY-07: AUTH_DISABLED is development-only and server-side only", () => {
  test("refused in production, warned otherwise, VITE_ alias ignored", async () => {
    const { checkAuthDisabledPolicy, isAuthDisabled } = await import("../../src/lib/authDisabled");
    assert.throws(() => checkAuthDisabledPolicy({ AUTH_DISABLED: "true", NODE_ENV: "production" }), /not allowed/);
    assert.equal(checkAuthDisabledPolicy({ AUTH_DISABLED: "true", NODE_ENV: "development" }).length, 1);
    assert.equal(isAuthDisabled({ VITE_AUTH_DISABLED: "true" }), false);
    assert.match(
      checkAuthDisabledPolicy({ VITE_AUTH_DISABLED: "true", NODE_ENV: "production" })[0],
      /client build flag/,
    );
    assert.deepEqual(checkAuthDisabledPolicy({ NODE_ENV: "production" }), []);
  });

  test("the env module refuses to load with AUTH_DISABLED in production", () => {
    const envModule = pathToFileURL(path.resolve(process.cwd(), "server/src/config/env.ts")).href;
    const r = spawnSync(
      process.execPath,
      [
        "--import",
        "tsx",
        "--input-type=module",
        "-e",
        `await import(${JSON.stringify(envModule)}); console.log("ENV_OK");`,
      ],
      {
        env: {
          PATH: process.env.PATH ?? "",
          NODE_ENV: "production",
          AUTH_DISABLED: "true",
          SESSION_SECRET: process.env.SESSION_SECRET ?? "",
          ALLOWED_ORIGINS: "https://example.com",
          REDIS_URL: "redis://127.0.0.1:6379",
          ADMIN_EMAIL: "admin@example.com",
          ADMIN_PASSWORD: "TestAdminPassword123!",
        },
        encoding: "utf8",
        timeout: 30_000,
      },
    );
    assert.notEqual(r.status, 0);
    assert.ok(!r.stdout.includes("ENV_OK"));
    assert.match(r.stderr, /AUTH_DISABLED=true is not allowed/);
  });

  test("the SSE guard no longer trusts the magic user id when auth is on", async () => {
    const { isSseSessionValid } = await import("../../src/lib/sseGuard");
    const req = { session: { user: { id: "auth-disabled" } } } as unknown as import("express").Request;
    assert.equal(await isSseSessionValid(req), false);
  });
});

describe("CY-08: ADMIN_PASSWORD is only required for the first boot", () => {
  const envModule = pathToFileURL(path.resolve(process.cwd(), "server/src/config/env.ts")).href;
  const baseEnv = {
    PATH: process.env.PATH ?? "",
    NODE_ENV: "production",
    SESSION_SECRET: process.env.SESSION_SECRET ?? "",
    ALLOWED_ORIGINS: "https://example.com",
    REDIS_URL: "redis://127.0.0.1:6379",
    ADMIN_EMAIL: "admin@example.com",
  };
  const load = (extra: Record<string, string>) =>
    spawnSync(
      process.execPath,
      [
        "--import",
        "tsx",
        "--input-type=module",
        "-e",
        `await import(${JSON.stringify(envModule)}); console.log("ENV_OK");`,
      ],
      { env: { ...baseEnv, ...extra }, encoding: "utf8", timeout: 30_000 },
    );

  test("the server starts without ADMIN_PASSWORD", () => {
    const r = load({});
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /ENV_OK/);
  });

  test("a set ADMIN_PASSWORD is still validated", () => {
    assert.notEqual(load({ ADMIN_PASSWORD: "short" }).status, 0);
  });

  test("the entrypoint no longer requires ADMIN_PASSWORD", () => {
    const script = fs.readFileSync(path.resolve(process.cwd(), "docker/entrypoint.mjs"), "utf8");
    const required = /const required = \[(.*?)\]/.exec(script)?.[1] ?? "";
    assert.match(required, /"ADMIN_EMAIL"/);
    assert.ok(!required.includes("ADMIN_PASSWORD"));
  });
});

describe("CY-15: plain-http PiDeck agent URLs are flagged", () => {
  test("non-loopback http agents are listed, https and loopback are not", async () => {
    const { plainHttpAgentHosts } = await import("../../src/config/remoteHosts");
    const logs = (url: string) => ({
      type: "pideck-agent" as const,
      url,
      tokenEnv: "CY_HOSTLOG_TOKEN_A",
      timeoutMs: 5000,
    });
    const hosts = [
      { id: "a", name: "A", cadvisorUrl: "http://192.0.2.1:8080", logs: logs("http://192.0.2.1:5016") },
      { id: "b", name: "B", cadvisorUrl: "http://192.0.2.2:8080", logs: logs("https://agent.example:5016") },
      { id: "c", name: "C", cadvisorUrl: "http://127.0.0.1:8080", logs: logs("http://127.0.0.1:5016") },
      { id: "d", name: "D", cadvisorUrl: "http://192.0.2.4:8080" },
    ];
    assert.deepEqual(plainHttpAgentHosts(hosts as never), ["a"]);
  });
});

describe("CY-16: rate limits bucket IPv6 clients by /64", () => {
  test("addresses in one /64 share a key; IPv4 and v4-mapped keep the full address", async () => {
    const { rateLimitKeyForIp } = await import("../../src/lib/rateLimitKey");
    const a = rateLimitKeyForIp("2001:db8:1:2:aaaa:bbbb:cccc:dddd");
    assert.equal(a, "2001:db8:1:2::/64");
    assert.equal(rateLimitKeyForIp("2001:db8:1:2::1"), a);
    assert.equal(rateLimitKeyForIp("2001:0db8:0001:0002:ffff::9"), a);
    assert.notEqual(rateLimitKeyForIp("2001:db8:1:3::1"), a);
    assert.equal(rateLimitKeyForIp("::1"), "0:0:0:0::/64");
    assert.equal(rateLimitKeyForIp("203.0.113.7"), "203.0.113.7");
    assert.equal(rateLimitKeyForIp("::ffff:203.0.113.7"), "203.0.113.7");
    assert.equal(rateLimitKeyForIp(undefined), "unknown");
  });
});

describe("CY-18: listen address is configurable and loopback for PM2", () => {
  test("ecosystem.config.cjs binds the bare-metal process to loopback", async () => {
    const { createRequire } = await import("node:module");
    const req = createRequire(import.meta.url);
    const eco = req(path.resolve(process.cwd(), "ecosystem.config.cjs")) as {
      apps: Array<{ env: Record<string, string> }>;
    };
    assert.equal(eco.apps[0].env.BIND_HOST, "127.0.0.1");
  });

  test("index.ts listens on env.BIND_HOST, not a hard-coded 0.0.0.0", () => {
    const src = fs.readFileSync(path.resolve(process.cwd(), "server/src/index.ts"), "utf8");
    assert.match(src, /host: env\.BIND_HOST/);
    assert.ok(!src.includes('host: "0.0.0.0"'));
  });
});

describe("CY-27: Permissions-Policy header", () => {
  test("denies unused powerful features", async () => {
    const { permissionsPolicyMiddleware, PERMISSIONS_POLICY } = await import("../../src/lib/csp");
    const headers: Record<string, string> = {};
    let called = false;
    permissionsPolicyMiddleware({}, { setHeader: (n: string, v: string) => (headers[n] = v) }, () => (called = true));
    assert.ok(called);
    assert.equal(headers["Permissions-Policy"], PERMISSIONS_POLICY);
    for (const f of ["camera=()", "microphone=()", "geolocation=()", "usb=()"])
      assert.ok(PERMISSIONS_POLICY.includes(f));
  });
});

describe("CY-19: deploy backups are owner-only", () => {
  test("docker-deploy.sh restricts the backup dir and each backup file", () => {
    const script = fs.readFileSync(path.resolve(process.cwd(), "scripts/docker-deploy.sh"), "utf8");
    assert.match(script, /run chmod 700 "\$BACKUP_DIR"/);
    // sqlite-backup.mjs creates the file; hardening-7-0.test.ts checks its mode
    assert.match(
      fs.readFileSync(path.resolve(process.cwd(), "scripts/sqlite-backup.mjs"), "utf8"),
      /process\.umask\(0o077\)/,
    );
    const r = spawnSync("bash", ["-n", path.resolve(process.cwd(), "scripts/docker-deploy.sh")], { encoding: "utf8" });
    assert.equal(r.status, 0, r.stderr);
  });
});

describe("CY-24 (review): cAdvisor failure logs never contain URL credentials", () => {
  test("a credentialed cAdvisor URL that fails leaves no password in any log line", async () => {
    const { getCadvisorService, scrubUrlCredentials } = await import("../../src/services/cadvisor");
    assert.equal(
      scrubUrlCredentials("bad URL: http://usr:pa55w0rd@h:1/x and https://t0k3n@h2/"),
      "bad URL: http://h:1/x and https://h2/",
    );

    const lines: string[] = [];
    const orig = { log: console.log, warn: console.warn, error: console.error };
    const capture = (...args: unknown[]) => lines.push(args.map(String).join(" "));
    console.log = capture;
    console.warn = capture;
    console.error = capture;
    try {
      const host = {
        id: "cy24-review",
        name: "probe",
        provider: "CADVISOR_ONLY",
        nodeLabel: "cy24-review",
        cadvisorUrl: "http://usr:pa55w0rd@127.0.0.1:1",
      } as unknown as import("../../src/config/hosts").HostConfig;
      const service = getCadvisorService(host);
      assert.ok(service);
      await assert.rejects(service.listContainers(host));
    } finally {
      Object.assign(console, orig);
    }
    assert.ok(lines.length > 0, "the failure was logged");
    assert.ok(!lines.join("\n").includes("pa55w0rd"), lines.join("\n"));
  });
});

describe("CY-03 (review): container label values are admin-only", () => {
  const labels = {
    "com.docker.compose.project": "web",
    "com.docker.compose.service": "proxy",
    "org.opencontainers.image.version": "3.1",
    "com.docker.compose.project.working_dir": "/srv/stacks/web",
    "com.docker.compose.project.config_files": "/srv/stacks/web/docker-compose.yml",
    "traefik.http.middlewares.auth.basicauth.users": "admin:$apr1$hash",
  };

  test("non-admins keep every key, grouping compose keys and OCI values, nothing else", () => {
    const out = labelsForRole(labels, "VIEWER");
    assert.deepEqual(Object.keys(out), Object.keys(labels));
    assert.equal(out["com.docker.compose.project"], "web");
    assert.equal(out["org.opencontainers.image.version"], "3.1");
    assert.equal(out["traefik.http.middlewares.auth.basicauth.users"], HIDDEN_VALUE);
    assert.equal(out["com.docker.compose.service"], "proxy");
    assert.equal(out["com.docker.compose.project.working_dir"], HIDDEN_VALUE);
    assert.equal(out["com.docker.compose.project.config_files"], HIDDEN_VALUE);
    assert.deepEqual(labelsForRole(labels, "ADMIN"), labels);
  });

  test("of an event, non-admins see how the container ended, and nothing a label can put there", () => {
    const see = (action: string, attributes: Record<string, string>, role = "VIEWER") =>
      eventAttributesForRole(action, attributes, role);
    const shop = { "com.docker.compose.project": "shop" };
    assert.deepEqual(see("die", { ...shop, name: "web", image: "registry.example/web:1", exitCode: "137" }), {
      ...shop,
      name: HIDDEN_VALUE,
      image: HIDDEN_VALUE,
      exitCode: "137",
    });
    assert.deepEqual(see("die", { exitCode: "0" }), { exitCode: "0" });
    assert.deepEqual(see("kill", { signal: "15" }), { signal: "15" });
    // Docker sets each value on one action only. Elsewhere, or in another form, it is a label of the container.
    assert.deepEqual(see("start", { exitCode: "0", signal: "9" }), { exitCode: HIDDEN_VALUE, signal: HIDDEN_VALUE });
    assert.deepEqual(see("die", { signal: "9" }), { signal: HIDDEN_VALUE });
    assert.deepEqual(see("kill", { exitCode: "0" }), { exitCode: HIDDEN_VALUE });
    for (const exitCode of ["hunter2", "", "1234", "0\n", " 0", "-1", "0x1", "٣"])
      assert.deepEqual(see("die", { exitCode }), { exitCode: HIDDEN_VALUE }, JSON.stringify(exitCode));
    const all = { ...shop, name: "web", exitCode: "x", other: "y" };
    assert.deepEqual(see("die", all, "ADMIN"), all);
    assert.deepEqual(eventAttributesForRole("die", { exitCode: "x", name: "web" }, undefined), {
      exitCode: HIDDEN_VALUE,
      name: HIDDEN_VALUE,
    });
  });

  test("summaries and details apply the label filter", () => {
    const summary = summaryForRole({ id: "x", labels }, "VIEWER");
    assert.ok(!JSON.stringify(summary).includes("$apr1$hash"));
    const detail = containerDetailForRole(
      { labels, env: [], mounts: [], command: null } as unknown as ContainerDetail,
      "VIEWER",
    );
    assert.ok(!JSON.stringify(detail).includes("$apr1$hash"));
  });

  test("every route that returns containers applies the filter", () => {
    const read = (f: string) => fs.readFileSync(path.resolve(process.cwd(), f), "utf8");
    assert.equal((read("server/src/routes/hosts.ts").match(/summaryForRole\(/g) ?? []).length, 3);
    assert.equal((read("server/src/routes/stacks.ts").match(/summaryForRole\(/g) ?? []).length, 2);
    // A5: GET /api/containers (the only container route in index.ts) was removed;
    // 0 proves no unfiltered container-returning route remains in index.ts.
    assert.equal((read("server/src/index.ts").match(/summaryForRole\(/g) ?? []).length, 0);
    assert.match(read("server/src/routes/inspect.ts"), /labelsForRole\(spec\.labels/);
  });
});
