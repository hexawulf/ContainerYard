// client/src/demo/actions.ts
// The reducer for every change in the demo: one entry point, applyChange(),
// mutates the world and records the event and the audit line, so every view
// can learn about it the same way as in the real app — through the event
// stream and refetching, never through a special path in a component.

import type { ContainerAction } from "@shared/schema";
import { tickAlerts } from "./alerts";
import { DEMO_HOST_LOCAL, DEMO_USER_EMAIL } from "./fleet";
import { danglingFor, findContainer } from "./derive";
import type { DemoEvent, DemoWorld } from "./types";

export interface ActionResult {
  status: number;
  json: unknown;
}

function pushEvent(world: DemoWorld, now: number, container: { id: string; name: string } | null, action: string): void {
  world.eventSeq += 1;
  const ev: DemoEvent = {
    id: world.eventSeq,
    hostId: DEMO_HOST_LOCAL,
    containerId: container?.id ?? "",
    containerName: container?.name ?? null,
    action,
    attributes: {},
    createdAt: new Date(now).toISOString(),
  };
  world.events.unshift(ev);
  if (world.events.length > 200) world.events.length = 200;
}

function pushAudit(world: DemoWorld, now: number, action: string, outcome: string, target: string | null, hostId: string | null = null, detail: string | null = null): void {
  world.auditSeq += 1;
  world.audit.unshift({
    id: world.auditSeq,
    createdAt: new Date(now).toISOString(),
    userId: "u1",
    userEmail: DEMO_USER_EMAIL,
    action,
    outcome,
    hostId,
    target,
    detail,
    ip: "192.0.2.10",
  });
  if (world.audit.length > 500) world.audit.length = 500;
}

const ACTION_EVENT: Record<string, string> = {
  start: "start",
  stop: "die",
  restart: "restart",
  pause: "pause",
  unpause: "unpause",
  remove: "destroy",
};

interface ContainerActionResult {
  success: true;
  action: ContainerAction;
  name?: string;
  state?: string;
  noop?: boolean;
}

/** Apply one container action on the Docker host. The NAS host answers 501, like the server. */
export function applyContainerAction(world: DemoWorld, now: number, hostId: string, containerId: string, action: ContainerAction): ActionResult {
  if (hostId !== DEMO_HOST_LOCAL) {
    return { status: 501, json: { error: `Host ${hostId} is read-only (provider CADVISOR_ONLY)` } };
  }
  const c = findContainer(world, hostId, containerId);
  if (!c) {
    // The server audits this failure too (routes/actions.ts catch), with the id as target.
    pushAudit(world, now, `container.${action}`, "failure", containerId, hostId, `Container ${containerId} not found on host ${hostId}`);
    return { status: 404, json: { error: `Container ${containerId} not found on host ${hostId}` } };
  }
  const iso = new Date(now).toISOString();
  let noop = false;
  switch (action) {
    case "start":
      if (c.state === "running") noop = true;
      else {
        // A start of a container that ran before is a restart (restartTracker).
        if (c.exitedAt !== null) {
          c.restartCount += 1;
          world.restarts.push({ containerId: c.id, at: iso });
        }
        c.state = "running";
        c.startedAt = iso;
        c.exitedAt = null;
        c.exitCode = null;
        if (c.health === null) c.health = "starting";
        if (c.kind !== "migrate") setTimeoutSafeHealth(world, now, c);
      }
      break;
    case "stop":
      if (c.state !== "running" && c.state !== "paused") noop = true;
      else {
        c.state = "exited";
        c.exitedAt = iso;
        c.exitCode = 0;
        c.uptimeAtStopSec = c.startedAt ? Math.max(0, (now - Date.parse(c.startedAt)) / 1000) : c.uptimeAtStopSec;
        c.startedAt = null;
        c.health = null;
      }
      break;
    case "restart":
      c.state = "running";
      c.startedAt = iso;
      c.exitedAt = null;
      c.exitCode = null;
      c.restartCount += 1;
      world.restarts.push({ containerId: c.id, at: iso });
      break;
    case "pause":
      // Docker answers 409 when the container is not running; the route turns
      // that into 409 "Cannot pause <name>: <reason>".
      if (c.state !== "running") {
        pushAudit(world, now, "container.pause", "failure", containerId, hostId, `Cannot pause ${c.name}: container is not running`);
        return { status: 409, json: { error: `Cannot pause ${c.name}: container is not running` } };
      }
      c.state = "paused";
      break;
    case "unpause":
      if (c.state !== "paused") {
        pushAudit(world, now, "container.unpause", "failure", containerId, hostId, `Cannot unpause ${c.name}: container is not paused`);
        return { status: 409, json: { error: `Cannot unpause ${c.name}: container is not paused` } };
      }
      c.state = "running";
      break;
    case "remove":
      // The server removes with force: true, running containers included.
      resolveAlertsOf(world, now, c.id);
      world.containers = world.containers.filter((x) => x.id !== c.id);
      pushEvent(world, now, c, "destroy");
      pushAudit(world, now, "container.remove", "success", c.name, hostId, "state: removed");
      tickAlerts(world, now);
      return { status: 200, json: { success: true, action, id: c.id, name: c.name } };
    default:
      return { status: 400, json: { error: "Invalid action" } };
  }
  pushEvent(world, now, c, ACTION_EVENT[action] ?? action);
  pushAudit(world, now, `container.${action}`, "success", c.name, hostId, noop ? `no-op: container already ${c.state}` : `state: ${c.state}`);
  tickAlerts(world, now);
  const result: ContainerActionResult = { success: true, action, name: c.name, state: c.state };
  if (noop) result.noop = true;
  return { status: 200, json: result };
}

/** Resolve every open alert of a container that no longer exists (worker closeUnchecked). */
function resolveAlertsOf(world: DemoWorld, now: number, containerId: string): void {
  for (const [key, st] of Object.entries(world.ruleState)) {
    if (!key.endsWith(`:${containerId}`) || st.firedAlertId === null) continue;
    const alert = world.alerts.find((a) => a.id === st.firedAlertId);
    if (alert && !alert.resolvedAt) alert.resolvedAt = new Date(now).toISOString();
    st.firedAlertId = null;
    st.holdingSinceMs = null;
  }
}

/** Health recovers shortly after a start, like a real healthcheck. Timers are not used: the state is derived on read. */
function setTimeoutSafeHealth(world: DemoWorld, now: number, c: { id: string; health: string | null }): void {
  // Derived, not timed: a started container is "healthy" from the next read on.
  void world;
  void now;
  c.health = "healthy";
}

/** One stack action: the same action on every container of the project. */
export function applyStackAction(world: DemoWorld, now: number, hostId: string, stackName: string, action: "start" | "stop" | "restart" | "remove"): ActionResult {
  if (hostId !== DEMO_HOST_LOCAL) {
    return { status: 501, json: { error: "Bulk actions are only supported for Docker provider" } };
  }
  const members = world.containers.filter((c) => c.project === stackName);
  if (members.length === 0) {
    return { status: 404, json: { error: "Stack not found" } };
  }
  // Like the server: the action runs on every member (remove is force), the
  // message counts all of them, and only one stack.* audit row is written.
  for (const c of [...members]) {
    applyContainerActionSilently(world, now, hostId, c.id, action);
  }
  const affected = members.length;
  pushAudit(world, now, `stack.${action}`, "success", stackName, hostId, `${affected} containers`);
  tickAlerts(world, now);
  return { status: 200, json: { success: true, message: `Successfully performed ${action} on ${affected} containers`, affectedContainers: affected } };
}

/** Apply one container action for a stack action: state + event, no audit row. */
function applyContainerActionSilently(world: DemoWorld, now: number, hostId: string, containerId: string, action: "start" | "stop" | "restart" | "remove"): void {
  const c = findContainer(world, hostId, containerId);
  if (!c) return;
  const iso = new Date(now).toISOString();
  switch (action) {
    case "start":
      if (c.state === "running") break;
      if (c.exitedAt !== null) {
        c.restartCount += 1;
        world.restarts.push({ containerId: c.id, at: iso });
      }
      c.state = "running"; c.startedAt = iso; c.exitedAt = null; c.exitCode = null;
      if (c.health === null) c.health = "starting";
      if (c.kind !== "migrate") setTimeoutSafeHealth(world, now, c);
      break;
    case "stop":
      if (c.state !== "running" && c.state !== "paused") break;
      c.state = "exited"; c.exitedAt = iso; c.exitCode = 0;
      c.uptimeAtStopSec = c.startedAt ? Math.max(0, (now - Date.parse(c.startedAt)) / 1000) : c.uptimeAtStopSec;
      c.startedAt = null; c.health = null;
      break;
    case "restart":
      c.state = "running"; c.startedAt = iso; c.exitedAt = null; c.exitCode = null;
      c.restartCount += 1;
      world.restarts.push({ containerId: c.id, at: iso });
      break;
    case "remove":
      resolveAlertsOf(world, now, c.id);
      world.containers = world.containers.filter((x) => x.id !== c.id);
      break;
  }
  pushEvent(world, now, c, ACTION_EVENT[action] ?? action);
}

/** Alert rules, channels, history: same shapes as the Prisma routes. */
const CONDITION_TYPES = ["cpu_percent", "memory_percent", "container_status", "unhealthy", "restart_count", "log_pattern"] as const;

export function applyRuleCreate(world: DemoWorld, now: number, body: { name: string; conditionType: string; operator: string; threshold: string; durationMinutes: number; containerFilter?: string | null; channelId: number; enabled?: string }): ActionResult {
  // Same validation as the server: insertAlertRuleSchema, then the condition
  // type check of routes/alertRules.ts:51.
  if (!body.name || body.name.length > 255) return { status: 400, json: { error: "Invalid rule" } };
  if (!CONDITION_TYPES.includes(body.conditionType as (typeof CONDITION_TYPES)[number])) {
    return { status: 400, json: { error: `Unknown condition type: ${body.conditionType}` } };
  }
  if (!body.operator || body.operator.length > 10 || !body.threshold || body.threshold.length > 255) {
    return { status: 400, json: { error: "Invalid rule" } };
  }
  world.ruleSeq += 1;
  const iso = new Date(now).toISOString();
  const rule = { id: world.ruleSeq, name: body.name, description: null, conditionType: body.conditionType, operator: body.operator, threshold: body.threshold, durationMinutes: body.durationMinutes, containerFilter: body.containerFilter ?? null, channelId: body.channelId, enabled: body.enabled ?? "true", createdAt: iso, updatedAt: iso };
  world.rules.push(rule);
  pushAudit(world, now, "alert.rule.create", "success", rule.name);
  tickAlerts(world, now);
  return { status: 201, json: rule };
}

export function applyRulePatch(world: DemoWorld, now: number, id: number, body: Partial<{ name: string; conditionType: string; operator: string; threshold: string; durationMinutes: number; containerFilter: string | null; channelId: number; enabled: string }>): ActionResult {
  const rule = world.rules.find((r) => r.id === id);
  if (!rule) return { status: 404, json: { error: "Rule not found" } };
  if (body.conditionType !== undefined && !CONDITION_TYPES.includes(body.conditionType as (typeof CONDITION_TYPES)[number])) {
    return { status: 400, json: { error: `Unknown condition type: ${body.conditionType}` } };
  }
  if (body.name !== undefined && (body.name.length < 1 || body.name.length > 255)) return { status: 400, json: { error: "Invalid rule" } };
  Object.assign(rule, body, { updatedAt: new Date(now).toISOString() });
  // An edited rule starts its window again, like the worker's holds key.
  for (const key of Object.keys(world.ruleState)) {
    if (key.startsWith(`${id}:`)) world.ruleState[key] = { ...world.ruleState[key], holdingSinceMs: null };
  }
  pushAudit(world, now, "alert.rule.update", "success", rule.name);
  tickAlerts(world, now);
  return { status: 200, json: rule };
}

export function applyRuleDelete(world: DemoWorld, now: number, id: number): ActionResult {
  const rule = world.rules.find((r) => r.id === id);
  // The server uses deleteMany and always answers 200 { success: true }.
  if (!rule) return { status: 200, json: { success: true } };
  world.rules = world.rules.filter((r) => r.id !== id);
  for (const [key, st] of Object.entries(world.ruleState)) {
    if (key.startsWith(`${id}:`) && st.firedAlertId !== null) {
      const alert = world.alerts.find((a) => a.id === st.firedAlertId);
      if (alert && !alert.resolvedAt) alert.resolvedAt = new Date(now).toISOString();
    }
  }
  pushAudit(world, now, "alert.rule.delete", "success", rule.name);
  return { status: 200, json: { success: true } };
}

export function applyChannelCreate(world: DemoWorld, now: number, body: { name: string; type: string; config: string; enabled?: string }): ActionResult {
  world.channelSeq += 1;
  const iso = new Date(now).toISOString();
  const channel = { id: world.channelSeq, name: body.name, type: body.type, config: body.config, enabled: body.enabled ?? "true", createdAt: iso, updatedAt: iso };
  world.channels.push(channel);
  pushAudit(world, now, "alert.channel.create", "success", channel.name);
  return { status: 201, json: channel };
}

export function applyChannelPatch(world: DemoWorld, now: number, id: number, body: Partial<{ name: string; type: string; config: string; enabled: string }>): ActionResult {
  const ch = world.channels.find((c) => c.id === id);
  if (!ch) return { status: 404, json: { error: "Channel not found" } };
  Object.assign(ch, body, { updatedAt: new Date(now).toISOString() });
  pushAudit(world, now, "alert.channel.update", "success", ch.name);
  return { status: 200, json: ch };
}

export function applyChannelDelete(world: DemoWorld, now: number, id: number): ActionResult {
  const ch = world.channels.find((c) => c.id === id);
  // The server uses deleteMany and always answers 200 { success: true }.
  if (!ch) return { status: 200, json: { success: true } };
  world.channels = world.channels.filter((c) => c.id !== id);
  pushAudit(world, now, "alert.channel.delete", "success", ch.name);
  return { status: 200, json: { success: true } };
}

export function applyAcknowledge(world: DemoWorld, now: number, alertId: number): ActionResult {
  const alert = world.alerts.find((a) => a.id === alertId);
  if (!alert) return { status: 404, json: { error: "Alert not found" } };
  // Only an unacknowledged alert can be acknowledged (server: updateMany where
  // acknowledgedAt: null, 409 when count === 0).
  if (alert.acknowledgedAt !== null) {
    return { status: 409, json: { error: "Alert already acknowledged", alert } };
  }
  alert.acknowledgedAt = new Date(now).toISOString();
  alert.acknowledgedBy = DEMO_USER_EMAIL;
  pushAudit(world, now, "alert.acknowledge", "success", `#${alertId}`);
  return { status: 200, json: alert };
}

export function applyBookmarkCreate(world: DemoWorld, now: number, body: { containerId: string; timestamp: string; note?: string | null; filters?: string | null }): ActionResult {
  world.bookmarkSeq += 1;
  const bm = { id: world.bookmarkSeq, userId: "u1", containerId: body.containerId, timestamp: body.timestamp, note: body.note ?? null, filters: body.filters ?? null, createdAt: new Date(now).toISOString() };
  world.bookmarks.unshift(bm);
  return { status: 201, json: bm };
}

export function applyBookmarkDelete(world: DemoWorld, id: number): ActionResult {
  const before = world.bookmarks.length;
  world.bookmarks = world.bookmarks.filter((b) => b.id !== id);
  if (world.bookmarks.length === before) return { status: 404, json: { error: "Bookmark not found" } };
  return { status: 200, json: { success: true } };
}

export function applySavedSearchCreate(world: DemoWorld, now: number, body: { name: string; query: string; description?: string | null }): ActionResult {
  world.savedSearchSeq += 1;
  const s = { id: world.savedSearchSeq, userId: "u1", name: body.name, description: body.description ?? null, query: body.query, createdAt: new Date(now).toISOString() };
  world.savedSearches.unshift(s);
  return { status: 201, json: s };
}

export function applySavedSearchDelete(world: DemoWorld, id: number): ActionResult {
  const before = world.savedSearches.length;
  world.savedSearches = world.savedSearches.filter((s) => s.id !== id);
  if (world.savedSearches.length === before) return { status: 404, json: { error: "Saved search not found" } };
  return { status: 200, json: { success: true } };
}

/** Removal of dangling images: the demo removes them from its list. */
export function applyImageCleanup(world: DemoWorld, now: number, hostId: string): ActionResult {
  if (hostId !== DEMO_HOST_LOCAL) return { status: 501, json: { error: `Host ${hostId} is read-only` } };
  const dangling = danglingFor(world);
  const results = dangling.images.map((img) => {
    world.removedImageIds.push(img.id);
    return { id: img.id, outcome: "removed" as const };
  });
  pushAudit(world, now, "images.cleanup", "success", `${results.length} dangling images`, hostId, null);
  return { status: 200, json: { results } };
}
