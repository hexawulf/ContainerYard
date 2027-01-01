/** Findings of the audit of 2026-12-24 in logging, the audit log and stored data. */
import "./_testEnv";
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import type { Request } from "express";
import type { ContainerStats, ContainerSummary } from "../../src/models/containers";
import type { HourlyMetricsRow, MetricsAggregatorDeps } from "../../src/services/metricsAggregator";
import { appAs, listen, withPatched } from "./_http";

async function db() {
  const { prisma } = await import("../../src/db/client");
  assert.ok(prisma);
  return prisma;
}

/** Everything written to the console while `fn` runs. */
async function consoleText(fn: () => unknown): Promise<string> {
  const lines: string[] = [];
  const write = (...args: unknown[]) => lines.push(args.map(String).join(" "));
  await withPatched(console, { log: write, warn: write, error: write }, async () => {
    await fn();
  });
  return lines.join("\n");
}

const requestOf = (id: string) =>
  ({
    ip: "127.0.0.1",
    session: { user: { id, email: `${id}@example.invalid`, role: "VIEWER" } },
  }) as unknown as Request;

describe("log lines", () => {
  test("INJECTION-002: a long word without a URL costs no time", async () => {
    const { scrubUrlCredentials } = await import("../../src/lib/scrubUrl");
    const started = performance.now();
    scrubUrlCredentials("a".repeat(100_000));
    assert.ok(performance.now() - started < 500, `${Math.round(performance.now() - started)} ms`);
    assert.equal(
      scrubUrlCredentials("to redis://:pw@redis:6379 and https://u:p@h/x"),
      "to redis://redis:6379 and https://h/x",
    );
    assert.equal(scrubUrlCredentials("1https://u:p@h _redis://:pw@redis"), "1https://h _redis://redis");
  });

  test("INJECTION-007: a message cannot write a line of its own, drive the terminal or fill the log", async () => {
    const { log } = await import("../../vite");
    const text = await consoleText(() => {
      log("name web\n10:00:00 AM [info] forged \u001b[2J\u009b31m");
      log("x".repeat(100_000));
      log("failed", "error", new Error("first\n10:00:00 AM [info] forged"));
    });
    assert.doesNotMatch(text, /^10:00:00 AM \[info\] forged/m);
    // eslint-disable-next-line no-control-regex -- looks for control characters
    assert.doesNotMatch(text, /[\u0000-\u0009\u000b-\u001f\u007f-\u009f]/);
    assert.ok(text.length < 20_000, `${text.length} characters`);
    assert.match(text, /\n\s+at .+audit-2026-12-24-data/, "the stack trace is still there");
  });
});

describe("audit log", () => {
  test("API-009: refused attempts of all kinds are capped per user, real entries are not", async () => {
    const prisma = await db();
    const { recordAudit } = await import("../../src/services/audit");
    const rows: Array<{ outcome: string; detail: string | null }> = [];
    await withPatched(
      prisma.auditLog,
      { create: async ({ data }: { data: (typeof rows)[number] }) => (rows.push(data), { id: 1 }) },
      async () => {
        for (let i = 0; i < 50; i++)
          await recordAudit(requestOf("noisy"), { action: "container.stop", outcome: "denied", target: "x" });
        await recordAudit(requestOf("noisy"), { action: "auth.login", outcome: "success" });
        await recordAudit(requestOf("other"), { action: "stack.stop", outcome: "denied" });
      },
    );
    assert.equal(rows.length, 22);
    assert.match(rows[19].detail ?? "", /further refused attempts are not recorded/);
  });

  test("LOGGING-004: a refused Google sign-in is recorded with the account", async () => {
    const { verifyGoogleToken } = await googleVerifier();
    await assert.rejects(verifyGoogleToken("stranger@example.invalid"), {
      code: "not_allowlisted",
      account: "stranger@example.invalid",
    });
  });

  test("LOGGING-005: an empty retention value means the default, a typing mistake is reported", async () => {
    const prisma = await db();
    const { pruneAudit } = await import("../../src/services/audit");
    const old = process.env.AUDIT_RETENTION_DAYS;
    const cutoffs: number[] = [];
    const text = await consoleText(() =>
      withPatched(
        prisma.auditLog,
        {
          deleteMany: async (q: { where: { createdAt: { lt: Date } } }) => (
            cutoffs.push(Date.now() - q.where.createdAt.lt.getTime()),
            { count: 0 }
          ),
        },
        async () => {
          process.env.AUDIT_RETENTION_DAYS = "";
          await pruneAudit();
          process.env.AUDIT_RETENTION_DAYS = "90 days";
          await pruneAudit();
        },
      ),
    );
    if (old === undefined) delete process.env.AUDIT_RETENTION_DAYS;
    else process.env.AUDIT_RETENTION_DAYS = old;
    assert.deepEqual(
      cutoffs.map((ms) => Math.round(ms / 86_400_000)),
      [180],
    );
    assert.match(text, /AUDIT_RETENTION_DAYS=90 days is not a number of days/);
  });

  test("LOGGING-006: a name cut in the middle of a character is still recorded", async () => {
    const prisma = await db();
    const { recordAudit } = await import("../../src/services/audit");
    const rows: Array<{ action: string; target: string }> = [];
    await withPatched(
      prisma.auditLog,
      { create: async ({ data }: { data: (typeof rows)[number] }) => (rows.push(data), { id: 1 }) },
      () =>
        recordAudit(requestOf("uni"), { action: "container.stop", outcome: "failure", target: "x\ud83d" }).then(
          () => undefined,
        ),
    );
    assert.ok(rows[0].target.isWellFormed());
  });
});

/** verifyFirebaseLogin with a token checker that accepts everything. */
async function googleVerifier() {
  const { verifyFirebaseLogin } = await import("../../src/services/firebaseAuth");
  const env = {
    FIREBASE_ENABLED: "true",
    FIREBASE_PROJECT_ID: "p",
    FIREBASE_CLIENT_API_KEY: "public",
    FIREBASE_CLIENT_AUTH_DOMAIN: "p.firebaseapp.com",
    FIREBASE_CLIENT_APP_ID: "1:1:web:1",
    FIREBASE_ALLOWED_EMAILS: "admin@example.invalid",
  } as unknown as NodeJS.ProcessEnv;
  const verifyGoogleToken = (email: string) =>
    verifyFirebaseLogin("token", env, (async () => ({
      email,
      email_verified: true,
      auth_time: Date.now() / 1000,
      uid: "u",
      firebase: { sign_in_provider: "google.com" },
    })) as never);
  return { verifyGoogleToken };
}

describe("stored rows", () => {
  test("API-006: bookmarks and saved searches have a limit per user", async () => {
    const prisma = await db();
    const { bookmarksRouter } = await import("../../src/routes/bookmarks");
    const { savedSearchesRouter } = await import("../../src/routes/savedSearches");
    const app = appAs({ id: "hoarder", role: "VIEWER" });
    app.use("/b", bookmarksRouter);
    app.use("/s", savedSearchesRouter);
    const url = await listen(app);
    const bodies = {
      b: { hostId: "local", containerId: "abc", containerName: "web", timestamp: "2026-12-24T10:00:00Z", logLine: "x" },
      s: { name: "n", query: "q" },
    };
    const post = (path: "b" | "s") =>
      fetch(`${url}/${path}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(bodies[path]),
      });
    let stored = 499;
    let created = 0;
    const table = { count: async () => stored, create: async () => (created++, { id: 1 }) };
    await withPatched(prisma.logBookmark, table, () =>
      withPatched(prisma.savedSearch, table, async () => {
        assert.deepEqual([(await post("b")).status, (await post("s")).status], [201, 201]);
        stored = 500;
        assert.deepEqual([(await post("b")).status, (await post("s")).status], [409, 409]);
        assert.equal(created, 2);
        const more = await Promise.all(Array.from({ length: 40 }, () => post("s").then((r) => r.status)));
        assert.ok(more.includes(429), "many at once are refused");
      }),
    );
  });

  test("AUTHZ-003: only an admin sees who acknowledged an alert", async () => {
    const prisma = await db();
    const { alertHistoryRouter } = await import("../../src/routes/alertHistory");
    const rows = [
      { id: 1, acknowledgedBy: "admin@example.invalid" },
      { id: 2, acknowledgedBy: null },
    ];
    await withPatched(prisma.alertHistory, { findMany: async () => rows }, async () => {
      const read = async (role: "ADMIN" | "VIEWER") => {
        const app = appAs({ id: role, role });
        app.use("/history", alertHistoryRouter);
        app.use(alertHistoryRouter);
        const url = await listen(app);
        const res = await fetch(`${url}/history`);
        return ((await res.json()) as typeof rows).map((r) => r.acknowledgedBy);
      };
      assert.deepEqual(await read("VIEWER"), ["[hidden]", null]);
      assert.deepEqual(await read("ADMIN"), ["admin@example.invalid", null]);
    });
  });

  test("LOGIC-012: the clean-up keeps an alert that still fires", async () => {
    const prisma = await db();
    const { pruneMonitoring } = await import("../../src/services/retention");
    let where: { OR?: unknown } = {};
    await withPatched(prisma.containerMetricsHourly, { deleteMany: async () => ({ count: 0 }) }, () =>
      withPatched(
        prisma.alertHistory,
        {
          groupBy: async () => [],
          deleteMany: async (q: { where: typeof where }) => ((where = q.where), { count: 0 }),
        },
        async () => {
          await pruneMonitoring({ ALERT_HISTORY_RETENTION_DAYS: "30" } as unknown as NodeJS.ProcessEnv);
        },
      ),
    );
    assert.deepEqual(where.OR, [{ resolvedAt: { not: null } }, { hostId: null }]);
  });

  test("INJECTION-009: a CSV field with a semicolon is quoted", async () => {
    const { escapeCsvField } = await import("../../src/routes/metrics");
    assert.equal(escapeCsvField("web;=1+1"), '"web;=1+1"');
    assert.equal(escapeCsvField("web-1"), "web-1");
  });
});

describe("hourly metrics", () => {
  const container = { id: "c1", hostId: "local", name: "web", state: "running" } as ContainerSummary;
  const sample = {
    cpuPercent: 10,
    memoryPercent: 5,
    memoryUsage: 1000,
    networkRx: 0,
    networkTx: 0,
    blockRead: 0,
    blockWrite: 0,
  } as ContainerStats;

  async function aggregator(
    save: (row: HourlyMetricsRow) => Promise<void>,
    stats: () => ContainerStats,
    now: () => Date,
  ) {
    const { MetricsAggregatorService } = await import("../../src/services/metricsAggregator");
    const deps = {
      listHosts: () => [{ id: "local" }],
      getHost: () => ({ id: "local", provider: "DOCKER" }),
      listDockerContainers: async () => [container],
      getDockerContainerStats: async () => stats(),
      getCadvisorService: () => null,
      saveHourlyRow: save,
    } as unknown as MetricsAggregatorDeps;
    return new MetricsAggregatorService(deps, { now });
  }

  test("LOGIC-015: an hour that could not be saved is saved later, and a shutdown waits for a running save", async () => {
    const rows: string[] = [];
    let broken = true;
    let now = new Date("2026-12-24T10:30:00Z");
    const service = await aggregator(
      async (row) => {
        if (broken) throw new Error("database is locked");
        await new Promise((r) => setTimeout(r, 30));
        rows.push(row.aggregatedAt.toISOString().slice(11, 16));
      },
      () => sample,
      () => now,
    );
    await consoleText(async () => {
      await service.collectMetrics();
      now = new Date("2026-12-24T11:01:00Z");
      await service.saveCompletedHours();
      broken = false;
      await service.collectMetrics();
      now = new Date("2026-12-24T12:01:00Z");
      void service.saveCompletedHours();
      await new Promise((r) => setTimeout(r, 5));
      await service.flush();
    });
    assert.deepEqual(rows.sort(), ["10:00", "11:00"]);
  });

  test("LOGIC-016: one odd sample does not spoil the hour", async () => {
    const rows: HourlyMetricsRow[] = [];
    const samples = [
      sample,
      { ...sample, memoryUsage: Number.NaN },
      { ...sample, cpuPercent: "x" as unknown as number },
      sample,
    ];
    const service = await aggregator(
      async (row) => void rows.push(row),
      () => samples.shift()!,
      () => new Date("2026-12-24T10:30:00Z"),
    );
    await consoleText(async () => {
      for (let i = 0; i < 4; i++) await service.collectMetrics();
      await service.flush();
    });
    assert.deepEqual([rows[0].avgMemoryBytes, rows[0].avgCpuPercent, rows[0].sampleCount], ["1000", "10.00", 2]);
  });
});
