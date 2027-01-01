// client/src/demo/endpoints.ts
// Answers for every endpoint the client can call, as pure functions of
// (world, now). An unknown address gives a 404 and a console.error, never a
// request. Shapes match the real API (see server/src/routes); fields the real
// answer may leave out are listed in the D5 contract test.

import type { DemoResponse, DemoWorld } from "./types";
import { DEMO_HOST_LOCAL, DEMO_USER_EMAIL } from "./fleet";
import {
  containerDetail,
  danglingFor,
  diskFor,
  findContainer,
  historyFor,
  hostLogsList,
  listContainers,
  stacksFor,
  statsForAny,
  summaryFor,
} from "./derive";
import { hostLog, hostLogTail, logSnapshot, type LogSnapshotOptions } from "./logs";
import { tickAlerts } from "./alerts";
import {
  applyAcknowledge,
  applyBookmarkCreate,
  applyBookmarkDelete,
  applyChannelCreate,
  applyChannelDelete,
  applyChannelPatch,
  applyContainerAction,
  applyImageCleanup,
  applyRuleCreate,
  applyRuleDelete,
  applyRulePatch,
  applySavedSearchCreate,
  applySavedSearchDelete,
  applyStackAction,
} from "./actions";
import type { ContainerAction } from "@shared/schema";

const CONTAINER_ACTIONS: ContainerAction[] = ["start", "stop", "restart", "pause", "unpause", "remove"];

function json(status: number, body: unknown): DemoResponse {
  return { status, json: body };
}

function notFound(path: string): DemoResponse {
  console.error(`[demo] no demo answer for ${path} — answered 404, no request was made`);
  return json(404, { error: "API route not found", path });
}

function noDocker(hostId: string): DemoResponse {
  return json(501, { error: `Host ${hostId} has no Docker socket (provider CADVISOR_ONLY)` });
}

/** The demo answer for one API request. `now` is the injected clock. */
export function answer(world: DemoWorld, now: number, method: string, url: string, body?: unknown): DemoResponse {
  const u = new URL(url, "https://demo.invalid");
  const path = u.pathname.replace(/^\/api/, "") || "/";
  const q = u.searchParams;
  const seg = path.split("/").filter(Boolean);
  const m = method.toUpperCase();

  // Tick alerts on every read so firing rules appear without a timer in the data layer.
  tickAlerts(world, now);

  // --- public / boot ---
  if (m === "GET" && path === "/health")
    return json(200, { ok: true, uptime: Math.max(0, (now - world.bootedAt) / 1000), ts: now });
  if (m === "GET" && path === "/runtime-config") {
    return json(200, {
      apiBase: "",
      database: { type: "sqlite", isSQLite: true },
      features: {
        logs: true,
        multiHost: true,
        alerts: true,
        savedSearches: true,
        logBookmarks: true,
        historicalMetrics: true,
        restartTracking: true,
        googleSignIn: false,
      },
    });
  }
  if (m === "GET" && path === "/auth/csrf") return json(200, { csrfToken: "demo" });
  if (m === "GET" && path === "/auth/me")
    return json(200, { user: { id: "u1", email: DEMO_USER_EMAIL, role: "ADMIN", authMethod: "password" } });
  if (m === "GET" && path === "/auth/config") return json(200, { firebase: null });
  if (m === "POST" && path === "/auth/logout") return json(200, { success: true });
  if (m === "POST" && (path === "/auth/login" || path === "/auth/firebase-login" || path === "/auth/change-password")) {
    return json(403, {
      error: "Not available in the demo",
      message: "The demo has no accounts. Sign in on your own installation.",
    });
  }

  // --- hosts ---
  if (m === "GET" && path === "/hosts") return json(200, world.hosts);

  if (m === "GET" && seg[0] === "hosts" && seg.length === 3 && seg[2] === "containers") {
    return json(200, listContainers(world, now, seg[1]));
  }
  if (m === "GET" && seg[0] === "hosts" && seg.length === 3 && seg[2] === "summary") {
    if (!world.hosts.some((h) => h.id === seg[1])) return json(404, { error: "Unknown host" });
    return json(200, summaryFor(world, now, seg[1]));
  }
  if (m === "GET" && seg[0] === "hosts" && seg.length === 3 && seg[2] === "stacks") {
    return json(200, stacksFor(world, now, seg[1]));
  }
  if (m === "GET" && seg[0] === "hosts" && seg.length === 4 && seg[2] === "stacks") {
    const { stacks } = stacksFor(world, now, seg[1]);
    const stack = stacks.find((s) => s.name === decodeURIComponent(seg[3]));
    if (!stack) return json(404, { error: "Stack not found" });
    return json(200, stack);
  }
  if (m === "GET" && seg[0] === "hosts" && seg.length === 5 && seg[2] === "stacks" && seg[4] === "logs") {
    const { stacks } = stacksFor(world, now, seg[1]);
    const stack = stacks.find((s) => s.name === decodeURIComponent(seg[3]));
    if (!stack) return json(404, { error: "Stack not found" });
    const tail = Math.min(1000, Number(q.get("tail")) || 1000);
    const lines: string[] = [];
    for (const s of stack.containers) {
      const c = findContainer(world, seg[1], s.id);
      if (!c) continue;
      lines.push(
        ...logSnapshot(world, now, c, { tail: Math.ceil(tail / stack.containers.length), stdout: true, stderr: true }),
      );
    }
    return { status: 200, text: lines.slice(-tail).join("\n") + "\n", contentType: "text/plain; charset=utf-8" };
  }
  if (m === "POST" && seg[0] === "hosts" && seg.length === 5 && seg[2] === "stacks" && seg[4] === "action") {
    const action = (body as { action?: string } | undefined)?.action;
    if (!action || !["start", "stop", "restart", "remove"].includes(action))
      return json(400, { error: "Invalid action" });
    const r = applyStackAction(
      world,
      now,
      seg[1],
      decodeURIComponent(seg[3]),
      action as "start" | "stop" | "restart" | "remove",
    );
    return json(r.status, r.json);
  }
  if (m === "GET" && seg[0] === "hosts" && seg.length === 3 && seg[2] === "logs") {
    return json(200, hostLogsList(world, now, seg[1]));
  }
  if (m === "GET" && seg[0] === "hosts" && seg.length === 4 && seg[2] === "logs") {
    const list = hostLogsList(world, now, seg[1]);
    if (!list.logs.some((l) => l.name === seg[3])) {
      return json(200, { available: false, reason: "not_found", message: "Log not found", details: { path: seg[3] } });
    }
    const tail = Math.min(5000, Number(q.get("tail")) || 500);
    const grep = q.get("grep") ?? undefined;
    const log = hostLog(world, seg[3]);
    if (!log) {
      return json(200, {
        available: false,
        reason: "container_missing",
        message: "The container was removed",
        details: { containerName: "shop-api-1" },
      });
    }
    const lines = hostLogTail(log, now, tail, grep);
    return {
      status: 200,
      text: lines.join("\n") + (lines.length ? "\n" : ""),
      contentType: "text/plain; charset=utf-8",
      headers: { "x-cy-log-truncated": "false", "x-cy-log-redacted": "0" },
    };
  }
  if (m === "GET" && seg[0] === "hosts" && seg.length === 3 && seg[2] === "disk") {
    return seg[1] === DEMO_HOST_LOCAL ? json(200, diskFor(world)) : noDocker(seg[1]);
  }
  if (m === "GET" && seg[0] === "hosts" && seg.length === 4 && seg[2] === "images" && seg[3] === "dangling") {
    return seg[1] === DEMO_HOST_LOCAL ? json(200, danglingFor(world)) : noDocker(seg[1]);
  }
  if (m === "POST" && seg[0] === "hosts" && seg.length === 4 && seg[2] === "images" && seg[3] === "cleanup") {
    const ids = (body as { ids?: unknown } | undefined)?.ids;
    if (!Array.isArray(ids) || ids.length === 0 || !ids.every((id) => typeof id === "string"))
      return json(400, { error: "Invalid image list" });
    const r = applyImageCleanup(world, now, seg[1], ids);
    return json(r.status, r.json);
  }

  // --- containers of a host ---
  if (m === "GET" && seg[0] === "hosts" && seg.length === 4 && seg[2] === "containers") {
    const c = findContainer(world, seg[1], decodeURIComponent(seg[3]));
    if (!c) {
      const nas = world.nas.find((n) => n.id === decodeURIComponent(seg[3]));
      if (nas && seg[1] !== DEMO_HOST_LOCAL) {
        return json(200, {
          id: nas.id,
          hostId: seg[1],
          provider: "CADVISOR_ONLY",
          name: nas.name,
          image: nas.image,
          state: "running",
          status: "Up 8 days",
          node: seg[1],
          createdAt: new Date(world.bootedAt - 8 * 86400000).toISOString(),
          labels: {},
          networks: [],
          ports: [],
          composeProject: null,
          health: null,
          startedAt: new Date(world.bootedAt - 8 * 86400000).toISOString(),
        });
      }
      return json(404, { error: `Container ${seg[3]} not found` });
    }
    return json(200, containerDetail(world, now, seg[1], c.id));
  }
  if (m === "GET" && seg[0] === "hosts" && seg.length === 5 && seg[2] === "containers" && seg[4] === "stats") {
    const s = statsForAny(world, now, seg[1], decodeURIComponent(seg[3]));
    if (!s) return json(404, { error: "Container not found" });
    return json(200, s);
  }
  if (m === "GET" && seg[0] === "hosts" && seg.length === 5 && seg[2] === "containers" && seg[4] === "inspect") {
    const detail = seg[1] === DEMO_HOST_LOCAL ? containerDetail(world, now, seg[1], decodeURIComponent(seg[3])) : null;
    if (seg[1] !== DEMO_HOST_LOCAL) {
      const nas = world.nas.find((n) => n.id === decodeURIComponent(seg[3]));
      if (!nas) return json(404, { error: "Container not found" });
      return json(200, {
        id: nas.id,
        name: nas.name,
        image: nas.image,
        labels: {},
        resources: { memLimitBytes: nas.limitMB * 1048576, cpuShares: null },
      });
    }
    if (!detail) return json(404, { error: "Container not found" });
    return json(200, {
      id: detail.id,
      name: detail.name,
      image: detail.image,
      state: detail.state,
      labels: detail.labels,
      command: detail.command,
      env: detail.env,
      mounts: detail.mounts,
      ports: detail.ports,
      networks: detail.networks,
    });
  }
  if (m === "GET" && seg[0] === "hosts" && seg.length === 5 && seg[2] === "containers" && seg[4] === "logs") {
    const c = findContainer(world, seg[1], decodeURIComponent(seg[3]));
    if (!c) return json(404, { error: `Container ${seg[3]} not found` });
    if (seg[1] !== DEMO_HOST_LOCAL) {
      return json(200, { mode: "unsupported", message: "Live logs are not available for this host yet." });
    }
    const opts: LogSnapshotOptions = {
      tail: Math.min(10000, Number(q.get("tail")) || 200),
      since: q.get("since") ?? undefined,
      grep: q.get("grep") ?? undefined,
      stdout: q.get("stdout") !== "false",
      stderr: q.get("stderr") !== "false",
    };
    const lines = logSnapshot(world, now, c, opts);
    return json(200, { mode: "docker", content: lines.join("\n") + (lines.length ? "\n" : ""), truncated: false });
  }
  if (m === "POST" && seg[0] === "hosts" && seg.length === 5 && seg[2] === "containers" && seg[4] === "actions") {
    const action = (body as { action?: string } | undefined)?.action;
    if (!action || !CONTAINER_ACTIONS.includes(action as ContainerAction)) {
      return json(400, { error: "Invalid action", allowed: CONTAINER_ACTIONS });
    }
    const r = applyContainerAction(world, now, seg[1], decodeURIComponent(seg[3]), action as ContainerAction);
    return json(r.status, r.json);
  }
  if (
    m === "GET" &&
    seg[0] === "hosts" &&
    seg.length === 6 &&
    seg[2] === "containers" &&
    seg[4] === "metrics" &&
    seg[5] === "history"
  ) {
    if (!findContainer(world, seg[1], decodeURIComponent(seg[3]))) return json(404, { error: "Container not found" });
    const days = Number(q.get("days")) || 7;
    return json(200, historyFor(world, now, decodeURIComponent(seg[3]), days));
  }
  if (
    m === "GET" &&
    seg[0] === "hosts" &&
    seg.length === 7 &&
    seg[2] === "containers" &&
    seg[4] === "metrics" &&
    seg[5] === "history" &&
    seg[6] === "first"
  ) {
    if (!findContainer(world, seg[1], decodeURIComponent(seg[3]))) return json(404, { error: "Container not found" });
    const first = historyFor(world, now, decodeURIComponent(seg[3]), 90)[0];
    return json(200, { firstAggregatedAt: first?.aggregatedAt ?? null });
  }
  if (
    m === "GET" &&
    seg[0] === "hosts" &&
    seg.length === 7 &&
    seg[2] === "containers" &&
    seg[4] === "metrics" &&
    seg[5] === "export"
  ) {
    const c = findContainer(world, seg[1], decodeURIComponent(seg[3]));
    if (!c) return json(404, { error: "Container not found" });
    const days = Number(q.get("days")) || 7;
    const format = q.get("format") === "json" ? "json" : "csv";
    const rows = historyFor(world, now, c.id, days);
    if (format === "json") {
      return { status: 200, text: JSON.stringify(rows, null, 2), contentType: "application/json" };
    }
    const head =
      "aggregatedAt,avgCpuPercent,maxCpuPercent,avgMemoryPercent,maxMemoryPercent,avgMemoryBytes,maxMemoryBytes,totalNetworkRx,totalNetworkTx,totalBlockRead,totalBlockWrite";
    const csv = rows
      .map((r) =>
        [
          r.aggregatedAt,
          r.avgCpuPercent,
          r.maxCpuPercent,
          r.avgMemoryPercent,
          r.maxMemoryPercent,
          r.avgMemoryBytes,
          r.maxMemoryBytes,
          r.totalNetworkRx ?? "",
          r.totalNetworkTx ?? "",
          r.totalBlockRead ?? "",
          r.totalBlockWrite ?? "",
        ].join(","),
      )
      .join("\n");
    return { status: 200, text: head + "\n" + csv + "\n", contentType: "text/csv; charset=utf-8" };
  }
  if (m === "GET" && seg[0] === "hosts" && seg.length === 5 && seg[2] === "metrics" && seg[3] === "export") {
    return { status: 200, text: "aggregatedAt,cpu\n", contentType: "text/csv; charset=utf-8" };
  }

  // --- events ---
  if (m === "GET" && seg[0] === "hosts" && seg.length === 3 && seg[2] === "events") {
    const limit = Math.min(200, Number(q.get("limit")) || 30);
    return json(200, world.events.filter((e) => e.hostId === seg[1]).slice(0, limit));
  }

  // --- alerts ---
  if (m === "GET" && path === "/alerts/rules") return json(200, world.rules);
  if (m === "POST" && path === "/alerts/rules") {
    const b = body as {
      name?: string;
      conditionType?: string;
      operator?: string;
      threshold?: string;
      durationMinutes?: number;
      containerFilter?: string | null;
      channelId?: number;
    };
    if (!b?.name || !b.conditionType || !b.operator || b.threshold === undefined || !b.channelId)
      return json(400, { error: "Invalid rule" });
    const r = applyRuleCreate(world, now, {
      name: b.name,
      conditionType: b.conditionType,
      operator: b.operator,
      threshold: String(b.threshold),
      durationMinutes: b.durationMinutes ?? 0,
      containerFilter: b.containerFilter ?? null,
      channelId: b.channelId,
      enabled: (body as { enabled?: string }).enabled ?? "true",
    });
    return json(r.status, r.json);
  }
  if (m === "GET" && seg[0] === "alerts" && seg[1] === "rules" && seg.length === 3) {
    const rule = world.rules.find((r) => r.id === Number(seg[2]));
    return rule ? json(200, rule) : json(404, { error: "Rule not found" });
  }
  if (m === "PATCH" && seg[0] === "alerts" && seg[1] === "rules" && seg.length === 3) {
    const r = applyRulePatch(world, now, Number(seg[2]), (body ?? {}) as Parameters<typeof applyRulePatch>[3]);
    return json(r.status, r.json);
  }
  if (m === "DELETE" && seg[0] === "alerts" && seg[1] === "rules" && seg.length === 3) {
    const r = applyRuleDelete(world, now, Number(seg[2]));
    return json(r.status, r.json);
  }
  if (m === "GET" && path === "/alerts/channels") return json(200, world.channels);
  if (m === "POST" && path === "/alerts/channels") {
    const b = body as { name?: string; type?: string; config?: string };
    if (!b?.name || !b.type || !b.config) return json(400, { error: "Invalid channel" });
    const r = applyChannelCreate(world, now, {
      name: b.name,
      type: b.type,
      config: b.config,
      enabled: (body as { enabled?: string }).enabled ?? "true",
    });
    return json(r.status, r.json);
  }
  if (m === "GET" && seg[0] === "alerts" && seg[1] === "channels" && seg.length === 3) {
    const ch = world.channels.find((c) => c.id === Number(seg[2]));
    return ch ? json(200, ch) : json(404, { error: "Channel not found" });
  }
  if (m === "PATCH" && seg[0] === "alerts" && seg[1] === "channels" && seg.length === 3) {
    const r = applyChannelPatch(world, now, Number(seg[2]), (body ?? {}) as Parameters<typeof applyChannelPatch>[3]);
    return json(r.status, r.json);
  }
  if (m === "DELETE" && seg[0] === "alerts" && seg[1] === "channels" && seg.length === 3) {
    const r = applyChannelDelete(world, now, Number(seg[2]));
    return json(r.status, r.json);
  }
  if (m === "POST" && seg[0] === "alerts" && seg[1] === "channels" && seg.length === 4 && seg[3] === "test") {
    // Like the server route: unknown id 404, disabled channel 400. Nothing is
    // sent in the demo; the answer says so, no green "sent".
    const ch = world.channels.find((x) => x.id === Number(seg[2]));
    if (!ch) return json(404, { error: "Channel not found" });
    if (ch.enabled !== "true") return json(400, { error: "Channel is disabled" });
    return json(200, {
      success: false,
      message: "Demo: no notification was sent. Channels only deliver on your own installation.",
    });
  }
  if (m === "GET" && path === "/alerts/history") {
    const limit = Math.min(500, Number(q.get("limit")) || 100);
    return json(200, world.alerts.slice(0, limit));
  }
  if (m === "POST" && seg[0] === "alerts" && seg[1] === "history" && seg.length === 4 && seg[3] === "acknowledge") {
    const r = applyAcknowledge(world, now, Number(seg[2]));
    return json(r.status, r.json);
  }
  if (m === "DELETE" && path === "/alerts/history") {
    const days = Number(q.get("olderThanDays")) || 30;
    const before = world.alerts.length;
    world.alerts = world.alerts.filter((a) => now - Date.parse(a.createdAt) < days * 86400000);
    return json(200, { success: true, deleted: before - world.alerts.length, olderThanDays: days });
  }

  // --- audit ---
  if (m === "GET" && path === "/audit") {
    // Same query params as server/src/routes/audit.ts: limit, before, action.
    const limit = Math.min(200, Number(q.get("limit")) || 100);
    const before = q.get("before") !== null ? Number(q.get("before")) : null;
    const action = q.get("action") ?? undefined;
    let entries = world.audit;
    if (before !== null && !Number.isNaN(before)) entries = entries.filter((e) => e.id < before);
    if (action) entries = entries.filter((e) => e.action.startsWith(action));
    entries = entries.slice(0, limit);
    return json(200, { entries, nextBefore: entries.length ? entries[entries.length - 1].id : null });
  }

  // --- bookmarks / saved searches ---
  if (m === "GET" && path === "/bookmarks") {
    const containerId = q.get("containerId") ?? undefined;
    return json(
      200,
      world.bookmarks.filter((b) => !containerId || b.containerId === containerId),
    );
  }
  if (m === "POST" && path === "/bookmarks") {
    const b = body as { containerId?: string; timestamp?: string; note?: string | null; filters?: string | null };
    if (!b?.containerId || !b.timestamp) return json(400, { error: "Invalid bookmark" });
    const r = applyBookmarkCreate(world, now, {
      containerId: b.containerId,
      timestamp: b.timestamp,
      note: b.note,
      filters: b.filters,
    });
    return json(r.status, r.json);
  }
  if (m === "DELETE" && seg[0] === "bookmarks" && seg.length === 2) {
    const r = applyBookmarkDelete(world, Number(seg[1]));
    return json(r.status, r.json);
  }
  if (m === "GET" && path === "/saved-searches") return json(200, world.savedSearches);
  if (m === "POST" && path === "/saved-searches") {
    const b = body as { name?: string; query?: string; description?: string | null };
    if (!b?.name || !b.query) return json(400, { error: "Invalid saved search" });
    const r = applySavedSearchCreate(world, now, { name: b.name, query: b.query, description: b.description });
    return json(r.status, r.json);
  }
  if (m === "DELETE" && seg[0] === "saved-searches" && seg.length === 2) {
    const r = applySavedSearchDelete(world, Number(seg[1]));
    return json(r.status, r.json);
  }

  // --- users: shown with made-up users, no way to change them in the demo ---
  if (m === "GET" && path === "/users") return json(200, world.users);
  if (
    (m === "POST" && path === "/users") ||
    (m === "PATCH" && seg[0] === "users") ||
    (m === "DELETE" && seg[0] === "users") ||
    (m === "POST" && seg[0] === "users" && seg[2] === "reset-password")
  ) {
    return json(403, {
      error: "Not available in the demo",
      message: "User management needs a real installation; the demo shows made-up users only.",
    });
  }

  // --- log download / export ---
  if (m === "GET" && path === "/logs/download") {
    const scope = q.get("scope");
    if (scope === "container") {
      const c = findContainer(world, q.get("hostId") ?? "", q.get("containerId") ?? "");
      if (!c) return json(404, { error: "Container not found" });
      const tail = Math.min(10000, Number(q.get("tail")) || 1000);
      const format = q.get("format") === "ndjson" ? "ndjson" : "log";
      const lines = logSnapshot(world, now, c, {
        tail,
        since: q.get("since") ?? undefined,
        grep: q.get("grep") ?? undefined,
        stdout: true,
        stderr: true,
      });
      if (format === "ndjson") {
        const ndjson = lines.map((l) => JSON.stringify({ timestamp: l.slice(0, 30), message: l })).join("\n");
        return { status: 200, text: ndjson + "\n", contentType: "application/x-ndjson" };
      }
      return { status: 200, text: lines.join("\n") + "\n", contentType: "text/plain; charset=utf-8" };
    }
    return { status: 200, text: "", contentType: "text/plain; charset=utf-8" };
  }

  return notFound(`${m} ${path}`);
}
