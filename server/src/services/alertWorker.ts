import { relate, type AlertValue } from "../lib/alertCompare";
import { log } from "../../vite";
import { prisma } from "../db/client";
import { parseContainerFilter, type AlertRule } from "@shared/schema";
import { listContainers as listDockerContainers, getContainerStats as getDockerContainerStats, getContainerLogs } from "./docker";
import { getCadvisorService } from "./cadvisor";
import { getHost, listHosts, type HostConfig } from "../config/hosts";
import { restartTracker } from "./restartTracker";
import type { ContainerSummary, ContainerStats } from "../models/containers";
import { mapWithConcurrency } from "../lib/concurrency";
import { sendNotification, type ChannelLike } from "./notifications";
import {
  HoldTimer,
  LogReadCursor,
  LOG_PATTERN_MAX_LINES,
  countMatches,
  matchesContainerFilter,
} from "../lib/alertEval";

/**
 * "unknown" means the value could not be read in this check (Docker error,
 * timeout). It changes nothing: an alert neither fires nor resolves on it.
 */
type Outcome = "triggered" | "clear" | "unknown";

interface AlertEvaluation {
  outcome: Outcome;
  message: string;
  severity: "info" | "warning" | "critical";
}

/** An alert that fired and is not resolved yet. */
interface ActiveAlert {
  historyId: number;
  ruleId: number;
  ruleName: string | null;
  channelId: number | null;
  hostId: string;
  containerId: string;
  containerName: string;
}

interface PendingNotification {
  channelId: number;
  message: string;
  phase: "firing" | "resolved";
  historyId: number;
  attempts: number;
}

interface StoredChannel extends ChannelLike {
  name: string;
  enabled: string;
}

interface HistoryRow {
  id: number;
  ruleId: number;
  containerId: string;
  containerName: string;
  hostId: string | null;
}

/** The database calls of the worker, so tests can run it without a database. */
export interface AlertStore {
  enabledRules(): Promise<AlertRule[]>;
  channel(id: number): Promise<StoredChannel | null>;
  /** Unresolved history rows, newest first. */
  unresolved(): Promise<HistoryRow[]>;
  createHistory(row: {
    ruleId: number;
    hostId: string;
    containerId: string;
    containerName: string;
    message: string;
    severity: string;
  }): Promise<number>;
  resolveHistory(ids: number[]): Promise<void>;
}

export interface AlertWorkerDeps {
  store: AlertStore | null;
  hosts(): HostConfig[];
  listContainers(host: HostConfig): Promise<ContainerSummary[]>;
  getStats(host: HostConfig, containerId: string): Promise<ContainerStats>;
  getLogs(host: HostConfig, containerId: string, since: Date): Promise<string>;
  getRestartCount(hostId: string, containerId: string, minutes: number): Promise<number>;
  trackRestarts(containers: ContainerSummary[]): Promise<unknown>;
  send(channel: ChannelLike, message: string): Promise<void>;
  now(): number;
}

const CHECK_INTERVAL_MS = 30_000;
const KNOWN_CONTAINERS_MAX = 500;

// A failed delivery is tried again in the next checks: an alert is sent only
// once, so one lost request must not lose it for good.
const DELIVERY_ATTEMPTS = 10;
const PENDING_MAX = 200;
/** Channels served at the same time. */
const DELIVERY_CHANNELS = 5;

// Channel types the worker can deliver to. Rows of any other type (the old
// email/browser channels) are skipped with a warning, never crash the worker.
const SUPPORTED_CHANNEL_TYPES = new Set(["webhook", "ntfy"]);

function prismaStore(): AlertStore | null {
  if (!prisma) return null;
  const db = prisma;
  return {
    enabledRules: () => db.alertRule.findMany({ where: { enabled: "true" } }),
    channel: (id) => db.notificationChannel.findUnique({ where: { id } }),
    unresolved: () =>
      db.alertHistory.findMany({
        where: { resolvedAt: null },
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        select: { id: true, ruleId: true, containerId: true, containerName: true, hostId: true },
      }),
    createHistory: async (data) => (await db.alertHistory.create({ data })).id,
    resolveHistory: async (ids) => {
      // In steps: SQLite limits the number of values in one statement.
      for (let i = 0; i < ids.length; i += 500) {
        await db.alertHistory.updateMany({
          where: { id: { in: ids.slice(i, i + 500) }, resolvedAt: null },
          data: { resolvedAt: new Date() },
        });
      }
    },
  };
}

function cadvisor(host: HostConfig) {
  const service = getCadvisorService(host);
  if (!service) throw new Error(`cAdvisor service unavailable for host ${host.id}`);
  return service;
}

const defaultDeps: AlertWorkerDeps = {
  store: prismaStore(),
  hosts: () => listHosts().map((h) => getHost(h.id)),
  listContainers: async (host) =>
    host.provider === "DOCKER" ? listDockerContainers(host) : cadvisor(host).listContainers(host),
  getStats: async (host, id) =>
    host.provider === "DOCKER" ? getDockerContainerStats(host, id) : cadvisor(host).getStats(host, id),
  getLogs: (host, id, since) =>
    getContainerLogs(host, id, { tail: LOG_PATTERN_MAX_LINES, since: since.toISOString() }),
  getRestartCount: (hostId, id, minutes) => restartTracker.getRestartCount(hostId, id, minutes),
  trackRestarts: (containers) => restartTracker.trackContainers(containers),
  send: sendNotification,
  now: () => Date.now(),
};

/** What one check has read so far; rules share it, so nothing is read twice. */
interface CheckContext {
  hosts: Map<string, HostConfig>;
  logLines: Map<string, Promise<string[]>>;
}

export class AlertWorkerService {
  private interval: NodeJS.Timeout | null = null;
  private isRunning = false;
  private isChecking = false;
  private isDelivering = false;

  /** Firing alerts by rule, host and container. */
  private readonly active = new Map<string, ActiveAlert>();
  private readonly pending: PendingNotification[] = [];
  private readonly holds = new HoldTimer(3 * CHECK_INTERVAL_MS);
  private readonly logCursors = new Map<string, { hostId: string; cursor: LogReadCursor }>();
  // Containers seen on each cAdvisor host. A stopped container disappears from
  // its list; rules still evaluate it with the state "missing".
  private readonly knownContainers = new Map<string, Map<string, ContainerSummary>>();

  constructor(private readonly deps: AlertWorkerDeps = defaultDeps) {}

  async start() {
    if (this.isRunning) {
      log("Alert worker already running", "info");
      return;
    }

    if (!this.deps.store) {
      log("Alert worker disabled - DATABASE_URL not configured", "info");
      return;
    }

    log("Starting alert worker service...", "info");
    this.isRunning = true;

    await this.loadActiveAlerts().catch((error) => log("Error loading active alerts", "error", error));
    if (!this.isRunning) return; // stopped while loading

    this.interval = setInterval(() => void this.checkAlerts(), CHECK_INTERVAL_MS);
    await this.checkAlerts();
  }

  stop() {
    if (!this.isRunning) return;
    if (this.interval) clearInterval(this.interval);
    this.interval = null;
    this.isRunning = false;
    log("Alert worker stopped", "info");
  }

  /**
   * Alerts that were firing when the process last ran stay active: a restart
   * does not send them again, and they can still resolve. Rows from before 7.0
   * have no host and never had a resolved state; they are closed without a
   * notification. A condition that still holds then fires as a new alert.
   */
  async loadActiveAlerts(): Promise<void> {
    const { store } = this.deps;
    if (!store) return;
    const close: number[] = [];
    for (const row of await store.unresolved()) {
      const key = row.hostId === null ? null : `${row.ruleId}:${row.hostId}:${row.containerId}`;
      if (key === null || row.hostId === null || this.active.has(key)) {
        close.push(row.id);
        continue;
      }
      this.active.set(key, {
        historyId: row.id,
        ruleId: row.ruleId,
        ruleName: null,
        channelId: null,
        hostId: row.hostId,
        containerId: row.containerId,
        containerName: row.containerName,
      });
    }
    if (close.length > 0) {
      await store.resolveHistory(close);
      log(`Alert worker: closed ${close.length} old alert(s) without a resolved state`, "info");
    }
    if (this.active.size > 0) log(`Alert worker: ${this.active.size} alert(s) still active`, "info");
  }

  /**
   * One check of every rule, then the delivery of what it queued. Never throws;
   * a check that is still running is not started twice. A slow receiver does
   * not hold up the next check: only the delivery is still busy then.
   */
  async checkAlerts(): Promise<void> {
    const { store } = this.deps;
    if (!store || this.isChecking) return;
    this.isChecking = true;
    try {
      const rules = await store.enabledRules();
      if (rules.length > 0 || this.active.size > 0) await this.checkRules(store, rules);
    } catch (error) {
      log("Error in checkAlerts", "error", error);
    } finally {
      this.isChecking = false;
    }
    await this.deliverPending(store);
  }

  private async checkRules(store: AlertStore, rules: AlertRule[]): Promise<void> {
    const context: CheckContext = { hosts: new Map(), logLines: new Map() };
    const containers: ContainerSummary[] = [];
    // B4: restarts on Docker hosts come from the Docker events stream (see
    // dockerEvents.ts). Polling covers hosts without a Docker socket.
    const withoutEvents: ContainerSummary[] = [];

    for (const host of this.deps.hosts()) {
      try {
        const listed = await this.deps.listContainers(host);
        context.hosts.set(host.id, host);
        containers.push(...listed);
        if (!host.docker?.socketPath) {
          withoutEvents.push(...listed);
          containers.push(...this.missingContainers(host.id, listed));
        }
      } catch (error) {
        log(`Error fetching containers from host ${host.id}`, "error", error);
      }
    }
    await this.deps.trackRestarts(withoutEvents);

    const checked = new Set<string>();
    for (const rule of rules) {
      for (const container of containers) {
        if (!matchesContainerFilter(container, rule.containerFilter)) continue;
        const key = `${rule.id}:${container.hostId}:${container.id}`;
        checked.add(key);
        await this.apply(store, key, rule, container, await this.evaluateRule(rule, container, context));
      }
    }
    await this.closeUnchecked(store, rules, checked, context);
    this.holds.prune(this.deps.now());
    // Forget the log position of containers that are gone. A host that did not
    // answer proves nothing, so its positions stay.
    const listed = new Set(containers.map((c) => `${c.hostId}:${c.id}`));
    for (const [key, { hostId }] of Array.from(this.logCursors)) {
      if (context.hosts.has(hostId) && !listed.has(key)) this.logCursors.delete(key);
    }
  }

  /**
   * On cAdvisor hosts a container that was known but is not listed now is
   * returned with the state "missing". One that was replaced (same name, new
   * id) is forgotten instead.
   */
  private missingContainers(hostId: string, listed: ContainerSummary[]): ContainerSummary[] {
    const known = this.knownContainers.get(hostId) ?? new Map<string, ContainerSummary>();
    this.knownContainers.set(hostId, known);
    const names = new Set(listed.map((c) => c.name));
    for (const c of listed) known.delete(c.id);
    for (const [id, c] of Array.from(known)) if (names.has(c.name)) known.delete(id);
    const missing = Array.from(known.values(), (c) => ({ ...c, state: "missing", status: "missing" }));
    // Listed containers go to the end, so the limit drops the longest missing ones first.
    for (const c of listed) known.set(c.id, c);
    for (const id of Array.from(known.keys()).slice(0, Math.max(0, known.size - KNOWN_CONTAINERS_MAX))) known.delete(id);
    return missing;
  }

  private async evaluateRule(rule: AlertRule, container: ContainerSummary, context: CheckContext): Promise<AlertEvaluation> {
    const clear: AlertEvaluation = { outcome: "clear", message: "", severity: "warning" };
    try {
      const host = context.hosts.get(container.hostId);
      if (!host) return { ...clear, outcome: "unknown" };
      const threshold = parseFloat(rule.threshold);
      let value: AlertValue;
      let triggered: boolean;

      switch (rule.conditionType) {
        case "cpu_percent":
        case "memory_percent": {
          // A container that is gone uses nothing: its alert resolves.
          if (container.state === "missing") return clear;
          const stats = await this.deps.getStats(host, container.id);
          value = rule.conditionType === "cpu_percent" ? stats.cpuPercent : stats.memoryPercent;
          triggered = this.holds.held(
            // An edited rule starts its window again.
            `${rule.id}:${new Date(rule.updatedAt ?? 0).getTime()}:${container.hostId}:${container.id}`,
            this.compareValues(value, rule.operator, threshold),
            this.deps.now(),
            rule.durationMinutes * 60 * 1000,
          );
          break;
        }

        case "container_status":
          value = container.state;
          triggered = this.compareValues(value, rule.operator, rule.threshold);
          break;

        case "unhealthy":
          value = container.health ?? "unknown";
          triggered = this.compareValues(value, rule.operator, rule.threshold);
          break;

        case "restart_count":
          value = await this.deps.getRestartCount(container.hostId, container.id, rule.durationMinutes || 60);
          triggered = this.compareValues(value, rule.operator, threshold);
          break;

        case "log_pattern":
          value = countMatches(await this.newLogLines(host, container, context), rule.threshold);
          triggered = value > 0;
          break;

        default:
          // Unknown condition types stored by older versions never trigger.
          return clear;
      }

      if (!triggered) return clear;
      return {
        outcome: "triggered",
        message: this.buildAlertMessage(rule, container, value),
        severity: this.determineSeverity(rule, value),
      };
    } catch (error) {
      log(`Error evaluating rule ${rule.id} for container ${container.id}`, "error", error);
      return { ...clear, outcome: "unknown" };
    }
  }

  /**
   * Log-text rules see only NEW lines (one cursor per container), never more
   * than LOG_PATTERN_MAX_LINES per check. The lines are read once per check and
   * shared by all rules. cAdvisor hosts have no container logs.
   */
  private newLogLines(host: HostConfig, container: ContainerSummary, context: CheckContext): Promise<string[]> {
    if (host.provider !== "DOCKER") return Promise.resolve([]);
    const key = `${container.hostId}:${container.id}`;
    let lines = context.logLines.get(key);
    if (!lines) {
      const known = this.logCursors.get(key) ?? { hostId: container.hostId, cursor: new LogReadCursor() };
      this.logCursors.set(key, known);
      const reader = known.cursor;
      lines = this.deps
        .getLogs(host, container.id, new Date(reader.sinceMs(this.deps.now())))
        .then((text) => reader.takeNew(text));
      context.logLines.set(key, lines);
    }
    return lines;
  }

  private compareValues(actual: AlertValue, operator: string, expected: AlertValue): boolean {
    switch (operator) {
      case ">":
        return relate(actual, expected, ">");
      case "<":
        return relate(actual, expected, "<");
      case ">=":
        return relate(actual, expected, ">=");
      case "<=":
        return relate(actual, expected, "<=");
      case "==":
        return String(actual) === String(expected);
      case "!=":
        return String(actual) !== String(expected);
      case "contains":
        return String(actual).includes(String(expected));
      default:
        return false;
    }
  }

  private buildAlertMessage(rule: AlertRule, container: ContainerSummary, value: AlertValue): string {
    let unit = "";
    switch (rule.conditionType) {
      case "cpu_percent":
      case "memory_percent":
        unit = "%";
        break;
      case "restart_count":
        unit = " restarts";
        break;
      case "log_pattern":
        return `Alert: ${rule.name} - Container ${container.name} log pattern "${rule.threshold}" found ${value} times`;
    }

    return `Alert: ${rule.name} - Container ${container.name} ${rule.conditionType} is ${value}${unit} (threshold: ${rule.operator} ${rule.threshold})`;
  }

  private determineSeverity(rule: AlertRule, value: AlertValue): "info" | "warning" | "critical" {
    // Number() matches what `value >= 90` did before: null → 0, text → NaN.
    const n = Number(value);
    if (rule.conditionType === "cpu_percent" || rule.conditionType === "memory_percent") {
      if (n >= 90) return "critical";
      if (n >= 75) return "warning";
      return "info";
    }

    if (rule.conditionType === "restart_count") {
      if (n >= 10) return "critical";
      if (n >= 5) return "warning";
      return "info";
    }

    return "warning";
  }

  /**
   * Fires once and resolves once (D12): a rule that starts to trigger writes one
   * history row and sends one notification; when it stops, the row is marked
   * resolved and one "resolved" notification follows. Nothing in between.
   */
  private async apply(
    store: AlertStore,
    key: string,
    rule: AlertRule,
    container: ContainerSummary,
    evaluation: AlertEvaluation,
  ): Promise<void> {
    const alert = this.active.get(key);
    if (alert) {
      // After a restart only the history row is known.
      alert.ruleName = rule.name;
      alert.channelId = rule.channelId;
    }
    try {
      if (evaluation.outcome === "triggered" && !alert) {
        const historyId = await store.createHistory({
          ruleId: rule.id,
          hostId: container.hostId,
          containerId: container.id,
          containerName: container.name,
          message: evaluation.message,
          severity: evaluation.severity,
        });
        // Active only once the row exists: a failed write is tried again.
        this.active.set(key, {
          historyId,
          ruleId: rule.id,
          ruleName: rule.name,
          channelId: rule.channelId,
          hostId: container.hostId,
          containerId: container.id,
          containerName: container.name,
        });
        this.notify(rule.channelId, evaluation.message, "firing", historyId);
      } else if (evaluation.outcome === "clear" && alert) {
        await this.resolve(store, key, alert, "is back to normal");
      }
    } catch (error) {
      log("Error applying alert evaluation", "error", error);
    }
  }

  private async resolve(store: AlertStore, key: string, alert: ActiveAlert, reason: string | null): Promise<void> {
    await store.resolveHistory([alert.historyId]);
    this.active.delete(key);
    if (reason !== null && alert.channelId !== null) {
      this.notify(
        alert.channelId,
        `Resolved: ${alert.ruleName} - Container ${alert.containerName} ${reason}`,
        "resolved",
        alert.historyId,
      );
    }
  }

  /**
   * Active alerts that no rule looked at in this check would stay "firing" for
   * good. The container was removed: resolve and say so. The rule was deleted,
   * switched off or no longer covers the container: close without a message.
   * A host that did not answer proves nothing, so its alerts stay.
   */
  private async closeUnchecked(
    store: AlertStore,
    rules: AlertRule[],
    checked: Set<string>,
    context: CheckContext,
  ): Promise<void> {
    const hostIds = new Set(this.deps.hosts().map((h) => h.id));
    for (const [key, alert] of Array.from(this.active)) {
      if (checked.has(key)) continue;
      const rule = rules.find((r) => r.id === alert.ruleId);
      const hostIsSilent = hostIds.has(alert.hostId) && !context.hosts.has(alert.hostId);
      if (rule && hostIsSilent) continue;
      if (rule) {
        alert.ruleName = rule.name;
        alert.channelId = rule.channelId;
      }
      const stillCovered =
        rule !== undefined && matchesContainerName(rule.containerFilter, alert.containerName);
      try {
        await this.resolve(store, key, alert, stillCovered ? "no longer exists" : null);
      } catch (error) {
        log("Error closing an alert", "error", error);
      }
    }
  }

  private notify(channelId: number, message: string, phase: "firing" | "resolved", historyId: number): void {
    if (this.pending.length >= PENDING_MAX) this.pending.shift();
    this.pending.push({ channelId, message, phase, historyId, attempts: 0 });
  }

  /**
   * Send what is queued: the channels at the same time, oldest first within a
   * channel, so one slow receiver does not hold up the others. A failed
   * delivery stays queued for the next check.
   */
  private async deliverPending(store: AlertStore): Promise<void> {
    if (this.isDelivering) return; // what was queued since then goes out below or with the next check
    this.isDelivering = true;
    try {
      const byChannel = new Map<number, PendingNotification[]>();
      for (const item of this.pending.splice(0)) {
        const queue = byChannel.get(item.channelId);
        if (queue) queue.push(item);
        else byChannel.set(item.channelId, [item]);
      }
      const unsent: PendingNotification[] = [];
      await mapWithConcurrency(Array.from(byChannel.values()), DELIVERY_CHANNELS, async (queue) => {
        unsent.push(...(await this.deliverQueue(store, queue)));
      });
      // Before anything a check queued in the meantime, so the order stays.
      this.pending.unshift(...unsent);
      if (this.pending.length > PENDING_MAX) this.pending.splice(0, this.pending.length - PENDING_MAX);
    } finally {
      this.isDelivering = false;
    }
  }

  /** One channel's notifications in order. Returns what is still to be sent after the first failure. */
  private async deliverQueue(store: AlertStore, queue: PendingNotification[]): Promise<PendingNotification[]> {
    for (let i = 0; i < queue.length; i++) {
      const item = queue[i];
      try {
        await this.deliver(store, item);
      } catch (error) {
        item.attempts += 1;
        log(
          `Error sending ${item.phase} notification (history ${item.historyId}), attempt ${item.attempts} of ${DELIVERY_ATTEMPTS}`,
          "error",
          error,
        );
        return queue.slice(item.attempts < DELIVERY_ATTEMPTS ? i : i + 1);
      }
    }
    return [];
  }

  private async deliver(store: AlertStore, item: PendingNotification): Promise<void> {
    const channel = await store.channel(item.channelId);
    if (!channel || channel.enabled !== "true") return;
    if (!SUPPORTED_CHANNEL_TYPES.has(channel.type)) {
      // Old email/browser rows (and anything unknown) are skipped, never
      // crashed on. The UI shows them as unsupported.
      log(`[ALERT] channel ${channel.id} ("${channel.name}") has unsupported type "${channel.type}"; skipping ${item.phase} notification`, "warn");
      return;
    }
    await this.deps.send(channel, item.message);
    // The channel's config (which holds credentials) is never logged.
    log(`[ALERT] ${item.phase} (history ${item.historyId}): ${item.message} (channel: ${channel.name})`);
  }
}

/** Whether a rule's name filter still covers a container that is gone (its image and labels are unknown). */
function matchesContainerName(filter: string | null | undefined, name: string): boolean {
  const names = parseContainerFilter(filter)?.names;
  return !names || names.includes(name);
}

export const alertWorker = new AlertWorkerService();
