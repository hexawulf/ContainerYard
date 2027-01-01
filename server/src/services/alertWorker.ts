import { relate, type AlertValue } from "../lib/alertCompare";
import { log } from "../../vite";
import { prisma } from "../db/client";
import { parseContainerFilter, type AlertRule } from "@shared/schema";
import {
  listContainers as listDockerContainers,
  getContainerStats as getDockerContainerStats,
  readContainerLogs,
} from "./docker";
import { getCadvisorService } from "./cadvisor";
import { getHost, listHosts, type HostConfig } from "../config/hosts";
import { restartTracker } from "./restartTracker";
import type { ContainerSummary, ContainerStats } from "../models/containers";
import { mapWithConcurrency } from "../lib/concurrency";
import { withTimeout } from "../lib/withTimeout";
import { statsCache } from "../lib/ttlCache";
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
  hostId: string;
  message: string;
  phase: "firing" | "resolved";
  historyId: number;
  attempts: number;
}

/** What waits for one receiver. Each channel has its own, so a slow receiver holds up nobody else. */
interface ChannelQueue {
  items: PendingNotification[];
  /** The message that is being sent; it is not dropped. */
  sending: PendingNotification | null;
  /** The delivery that is under way. */
  running: Promise<void> | null;
  /** Messages left out since the last delivery, because there were too many. */
  dropped: number;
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
  /** When one of these rules last fired for a container (ms), or 0. */
  lastFired(ruleIds: number[], hostId: string, containerId: string): Promise<number>;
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
  getLogs(host: HostConfig, containerId: string, since: Date): Promise<{ content: string; truncated: boolean }>;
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
/** New alerts per cAdvisor host and hour. A hostile one could invent containers, and with them alerts, without an end. */
const MAX_ALERTS_PER_HOUR = 500;
/** Messages that may wait for one channel. */
const PENDING_MAX = 200;
/** Second limit for one message, behind the receiver's own ten seconds. */
const DELIVERY_TIMEOUT_MS = 30_000;

/** Containers of one host that are read at the same time. */
const READ_CONCURRENCY = 5;
/** Time for the values and logs of one host per check. What is missing then is unknown until the next check. */
const READ_BUDGET_MS = 30_000;

// Channel types the worker can deliver to. Rows of any other type (the old
// email/browser channels) are skipped with a warning, never crash the worker.
const SUPPORTED_CHANNEL_TYPES = new Set(["webhook", "ntfy"]);

function prismaStore(): AlertStore | null {
  if (!prisma) return null;
  const db = prisma;
  return {
    enabledRules: () => db.alertRule.findMany({ where: { enabled: "true" } }),
    channel: (id) => db.notificationChannel.findUnique({ where: { id } }),
    lastFired: async (ruleIds, hostId, containerId) => {
      const row = await db.alertHistory.findFirst({
        where: { ruleId: { in: ruleIds }, hostId, containerId },
        orderBy: { createdAt: "desc" },
        select: { createdAt: true },
      });
      return row?.createdAt.getTime() ?? 0;
    },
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
  getStats: async (host, id) => {
    if (host.provider === "DOCKER") return getDockerContainerStats(host, id);
    // One request answers for all containers of a cAdvisor host.
    const all = await statsCache.get(`cadvisor:all:${host.id}`, () => cadvisor(host).listContainerStats(host));
    const found = all.find((entry) => entry.container.id === id);
    if (!found) throw new Error(`No values for container ${id}`);
    return found.stats;
  },
  getLogs: (host, id, since) =>
    readContainerLogs(host, id, { tail: LOG_PATTERN_MAX_LINES, since: since.toISOString() }),
  getRestartCount: (hostId, id, minutes) => restartTracker.getRestartCount(hostId, id, minutes),
  trackRestarts: (containers) => restartTracker.trackContainers(containers),
  send: sendNotification,
  now: () => Date.now(),
};

/** What one check has read before it looks at the rules, by host and container. A missing entry is unknown. */
interface CheckContext {
  hosts: Map<string, HostConfig>;
  stats: Map<string, ContainerStats>;
  logLines: Map<string, string[]>;
}

const containerKey = (c: ContainerSummary) => `${c.hostId}:${c.id}`;
const usesStats = (rule: AlertRule) => rule.conditionType === "cpu_percent" || rule.conditionType === "memory_percent";

export class AlertWorkerService {
  private interval: NodeJS.Timeout | null = null;
  private isRunning = false;
  private isChecking = false;
  private activeLoaded = false;

  /** Firing alerts by rule, host and container. */
  private readonly active = new Map<string, ActiveAlert>();
  /** Containers whose values the last check did not get to, by host. */
  private readonly unread = new Map<string, Set<string>>();
  private readonly queues = new Map<number, ChannelQueue>();
  private readonly holds = new HoldTimer(3 * CHECK_INTERVAL_MS);
  private readonly logCursors = new Map<string, { hostId: string; cursor: LogReadCursor }>();
  /** New alerts in the current hour, by host. */
  private readonly fired = new Map<string, { hour: number; count: number }>();
  // Containers seen on each cAdvisor host. A stopped container disappears from
  // its list; rules still evaluate it with the state "missing". One that comes
  // from the history of alerts after a restart has no image and no labels.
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

  /** Before the process ends: one more try for what still waits, for a limited time. */
  async flush(limitMs: number): Promise<void> {
    const { store } = this.deps;
    if (!store) return;
    const rest = Array.from(this.queues, async ([channelId, queue]) => {
      await queue.running;
      await this.deliverQueue(store, channelId, queue);
    });
    await withTimeout(Promise.all(rest), limitMs, "Alerts still wait for delivery").catch((error) =>
      log("Not all alerts were sent before the shutdown", "warn", error),
    );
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
    if (!store || this.activeLoaded) return;
    const close: number[] = [];
    const hosts = new Map(this.deps.hosts().map((h) => [h.id, h]));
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
      const host = hosts.get(row.hostId);
      if (host && !host.docker?.socketPath) this.rememberFromHistory(host, row.containerId, row.containerName);
    }
    this.activeLoaded = true;
    if (close.length > 0) {
      await store.resolveHistory(close);
      log(`Alert worker: closed ${close.length} old alert(s) without a resolved state`, "info");
    }
    if (this.active.size > 0) log(`Alert worker: ${this.active.size} alert(s) still active`, "info");
  }

  /**
   * On a cAdvisor host a stopped container is only known because it was listed
   * before. After a restart of the app its open alert is all that says so;
   * without this the alert would be reported as resolved.
   */
  private rememberFromHistory(host: HostConfig, id: string, name: string): void {
    const known = this.knownContainers.get(host.id) ?? new Map<string, ContainerSummary>();
    this.knownContainers.set(host.id, known);
    known.set(id, {
      id,
      hostId: host.id,
      provider: host.provider,
      name,
      image: "",
      state: "missing",
      status: "missing",
      node: host.nodeLabel,
      createdAt: "",
      labels: {},
      networks: [],
      ports: [],
      composeProject: null,
    });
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
      // Without the open alerts every condition that still holds would be sent again.
      await this.loadActiveAlerts();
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
    const startedAt = this.deps.now();
    const context: CheckContext = { hosts: new Map(), stats: new Map(), logLines: new Map() };
    const containers: ContainerSummary[] = [];
    // B4: restarts on Docker hosts come from the Docker events stream (see
    // dockerEvents.ts). A cAdvisor host lists only running containers, so its
    // restarts cannot be counted; the rule form says so.
    const withoutEvents: ContainerSummary[] = [];

    // Hosts are read side by side: one that does not answer must not hold up the others.
    const lists = await Promise.all(
      this.deps.hosts().map(async (host) => {
        try {
          const listed = await this.deps.listContainers(host);
          context.hosts.set(host.id, host);
          await this.readValues(store, host, listed, rules, context);
          return { host, listed };
        } catch (error) {
          log(`Error fetching containers from host ${host.id}`, "error", error);
          return null;
        }
      }),
    );
    for (const list of lists) {
      if (!list) continue;
      containers.push(...list.listed);
      if (!list.host.docker?.socketPath) {
        withoutEvents.push(...list.listed);
        containers.push(...this.missingContainers(list.host.id, list.listed));
      }
    }
    await this.deps.trackRestarts(withoutEvents);

    const checked = new Set<string>();
    /** Containers whose log lines are still needed: an alert could not be stored. */
    const unused = new Set<string>();
    for (const rule of rules) {
      for (const container of containers) {
        const key = `${rule.id}:${container.hostId}:${container.id}`;
        // Known from the history only: its open alert says that the rule covers it.
        const fromHistory = container.state === "missing" && container.image === "" && this.active.has(key);
        if (!fromHistory && !this.covers(rule, container)) continue;
        checked.add(key);
        const evaluation = await this.evaluateRule(rule, container, context);
        const isApplied = await this.apply(store, key, rule, container, evaluation);
        if (rule.conditionType === "log_pattern" && (!isApplied || evaluation.outcome === "unknown"))
          unused.add(containerKey(container));
      }
    }
    for (const key of Array.from(context.logLines.keys()))
      if (!unused.has(key)) this.logCursors.get(key)?.cursor.done();
    await this.closeUnchecked(store, rules, checked, context);
    // The next readings come this much later, so "for 5 minutes" must accept the pause.
    this.holds.maxGapMs = 3 * CHECK_INTERVAL_MS + (this.deps.now() - startedAt);
    this.holds.prune(this.deps.now());
    // Forget the log position of containers that are gone. A host that did not
    // answer proves nothing, so its positions stay.
    const listed = new Set(containers.map(containerKey));
    for (const [key, { hostId }] of Array.from(this.logCursors)) {
      if (context.hosts.has(hostId) && !listed.has(key)) this.logCursors.delete(key);
    }
  }

  /** A rule that cannot be compared with a container does not cover it, and does not stop the other rules. */
  private covers(rule: AlertRule, container: ContainerSummary): boolean {
    try {
      return matchesContainerFilter(container, rule.containerFilter);
    } catch (error) {
      log(`Error in the filter of rule ${rule.id} for container ${container.id}`, "error", error);
      return false;
    }
  }

  /** Reads the values and log lines of one host that the rules need, a few containers at a time. */
  private async readValues(
    store: AlertStore,
    host: HostConfig,
    listed: ContainerSummary[],
    rules: AlertRule[],
    context: CheckContext,
  ): Promise<void> {
    const statsRules = rules.filter(usesStats);
    const logRules = host.provider === "DOCKER" ? rules.filter((rule) => rule.conditionType === "log_pattern") : [];
    let late = false;
    // What the last check had no time for comes first, so that every container gets its turn.
    const waiting = this.unread.get(host.id) ?? new Set<string>();
    // "waiting" is in the order of the last turns: who waits longest is first.
    const byId = new Map(listed.map((c) => [c.id, c]));
    const order = Array.from(waiting, (id) => byId.get(id)).filter((c) => c !== undefined);
    order.push(...listed.filter((c) => !waiting.has(c.id)));
    const unread = new Set(order.map((c) => c.id));
    this.unread.set(host.id, unread);
    const readOne = async (container: ContainerSummary) => {
      const key = containerKey(container);
      if (statsRules.some((rule) => this.covers(rule, container))) {
        try {
          const stats = await this.deps.getStats(host, container.id);
          if (!late) context.stats.set(key, stats);
        } catch (error) {
          log(`Error reading the values of container ${container.name}`, "error", error);
        }
      }
      const covering = logRules.filter((rule) => this.covers(rule, container));
      if (late || covering.length === 0) return;
      try {
        const cursor = await this.logCursor(store, container, covering);
        const { content, truncated } = await this.deps.getLogs(
          host,
          container.id,
          new Date(cursor.sinceMs(this.deps.now())),
        );
        // Lines that come too late stay unread, for the next check.
        if (!late) context.logLines.set(key, this.newLines(container, cursor, content, truncated));
      } catch (error) {
        log(`Error reading the log of container ${container.name}`, "error", error);
      }
    };
    const begun = this.deps.now();
    const read = mapWithConcurrency(order, READ_CONCURRENCY, async (container) => {
      if (late) return;
      // With so much time left, it had its turn: one that never answers must not be first again.
      if (this.deps.now() - begun < READ_BUDGET_MS / 2) {
        unread.delete(container.id);
        unread.add(container.id);
      }
      await readOne(container);
      if (!late) unread.delete(container.id);
    });
    await withTimeout(read, READ_BUDGET_MS, "").catch(() => {
      late = true;
      log(`Host ${host.id} answers slowly: this alert check does without some of its values`, "warn");
    });
  }

  /** The read position in a container's log. After a restart of the app it starts where a rule last fired. */
  private async logCursor(store: AlertStore, container: ContainerSummary, rules: AlertRule[]): Promise<LogReadCursor> {
    const key = containerKey(container);
    const known = this.logCursors.get(key);
    if (known) return known.cursor;
    const start = await store.lastFired(
      rules.map((rule) => rule.id),
      container.hostId,
      container.id,
    );
    const cursor = new LogReadCursor(start);
    this.logCursors.set(key, { hostId: container.hostId, cursor });
    return cursor;
  }

  private newLines(container: ContainerSummary, cursor: LogReadCursor, text: string, truncated: boolean): string[] {
    const lines = cursor.takeNew(text);
    // Everything that was left out by size is older than the lines that are here.
    if (
      lines.length >= LOG_PATTERN_MAX_LINES ||
      (truncated && lines.length > 0 && lines.length === text.split("\n").filter(Boolean).length)
    ) {
      log(
        `Container ${container.name} wrote more than ${LOG_PATTERN_MAX_LINES} log lines or 4 MB since the last check; log rules saw only the newest`,
        "warn",
      );
    }
    return lines;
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
    for (const id of Array.from(known.keys()).slice(0, Math.max(0, known.size - KNOWN_CONTAINERS_MAX)))
      known.delete(id);
    return missing;
  }

  private async evaluateRule(
    rule: AlertRule,
    container: ContainerSummary,
    context: CheckContext,
  ): Promise<AlertEvaluation> {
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
          const stats = context.stats.get(containerKey(container));
          // An edited rule starts its window again.
          const holdKey = `${rule.id}:${new Date(rule.updatedAt ?? 0).getTime()}:${container.hostId}:${container.id}`;
          if (!stats) {
            if (this.unread.get(container.hostId)?.has(container.id)) this.holds.skipped(holdKey, this.deps.now());
            return { ...clear, outcome: "unknown" };
          }
          // Bytes without a limit say nothing about percent.
          if (rule.conditionType === "memory_percent" && stats.memoryLimit <= 0 && stats.memoryUsage > 0) {
            return { ...clear, outcome: "unknown" };
          }
          value = rule.conditionType === "cpu_percent" ? stats.cpuPercent : stats.memoryPercent;
          triggered = this.holds.held(
            holdKey,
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

        case "log_pattern": {
          // cAdvisor hosts have no container logs.
          if (host.provider !== "DOCKER") return clear;
          const lines = context.logLines.get(containerKey(container));
          if (!lines) return { ...clear, outcome: "unknown" };
          value = countMatches(lines, rule.threshold);
          triggered = value > 0;
          break;
        }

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
   * False when the database refused the change; the next check tries again.
   */
  private async apply(
    store: AlertStore,
    key: string,
    rule: AlertRule,
    container: ContainerSummary,
    evaluation: AlertEvaluation,
  ): Promise<boolean> {
    const alert = this.active.get(key);
    if (alert) {
      // After a restart only the history row is known.
      alert.ruleName = rule.name;
      alert.channelId = rule.channelId;
    }
    try {
      if (evaluation.outcome === "triggered" && !alert) {
        if (container.provider !== "DOCKER" && !this.mayFire(container.hostId, rule.channelId)) return true;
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
        this.notify(rule.channelId, {
          hostId: container.hostId,
          message: evaluation.message,
          phase: "firing",
          historyId,
        });
      } else if (evaluation.outcome === "clear" && alert) {
        await this.resolve(store, key, alert, "is back to normal");
      }
      return true;
    } catch (error) {
      log("Error applying alert evaluation", "error", error);
      return false;
    }
  }

  /** Counts a new alert of a host. Above the limit there is one message, and a condition that lasts fires in the next hour. */
  private mayFire(hostId: string, channelId: number): boolean {
    const hour = Math.floor(this.deps.now() / 3_600_000);
    let fired = this.fired.get(hostId);
    if (fired?.hour !== hour) this.fired.set(hostId, (fired = { hour, count: 0 }));
    if (++fired.count === MAX_ALERTS_PER_HOUR + 1) {
      const message = `Host ${hostId} has more than ${MAX_ALERTS_PER_HOUR} new alerts in this hour. The others are left out until the next hour.`;
      log(message, "warn");
      this.notify(channelId, { hostId, message, phase: "firing", historyId: 0 });
    }
    return fired.count <= MAX_ALERTS_PER_HOUR;
  }

  private async resolve(store: AlertStore, key: string, alert: ActiveAlert, reason: string | null): Promise<void> {
    await store.resolveHistory([alert.historyId]);
    this.active.delete(key);
    if (reason !== null && alert.channelId !== null) {
      this.notify(alert.channelId, {
        hostId: alert.hostId,
        message: `Resolved: ${alert.ruleName} - Container ${alert.containerName} ${reason}`,
        phase: "resolved",
        historyId: alert.historyId,
      });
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
      const stillCovered = rule !== undefined && matchesContainerName(rule.containerFilter, alert.containerName);
      try {
        await this.resolve(store, key, alert, stillCovered ? "no longer exists" : null);
      } catch (error) {
        log("Error closing an alert", "error", error);
      }
    }
  }

  private notify(channelId: number, message: Omit<PendingNotification, "attempts">): void {
    let queue = this.queues.get(channelId);
    if (!queue) this.queues.set(channelId, (queue = { items: [], sending: null, running: null, dropped: 0 }));
    queue.items.push({ ...message, attempts: 0 });
    if (queue.items.length > PENDING_MAX) this.dropOne(queue);
  }

  /**
   * Too many messages wait: one of the host with the most of them goes, so a
   * noisy host cannot push out the alert of another. "Resolved" goes first.
   */
  private dropOne(queue: ChannelQueue): void {
    const waiting = queue.items.filter((item) => item !== queue.sending);
    const perHost = new Map<string, number>();
    for (const { hostId } of waiting) perHost.set(hostId, (perHost.get(hostId) ?? 0) + 1);
    const noisiest = Math.max(...Array.from(perHost.values()));
    const candidates = waiting.filter((item) => perHost.get(item.hostId) === noisiest);
    const victim = candidates.find((item) => item.phase === "resolved") ?? candidates[0];
    queue.items.splice(queue.items.indexOf(victim), 1);
    if (queue.dropped++ === 0)
      log(`Too many alerts wait for one channel; messages of host ${victim.hostId} are left out`, "warn");
  }

  /** Sends what is queued, every channel for itself. A channel that is still busy goes on alone. */
  private async deliverPending(store: AlertStore): Promise<void> {
    await Promise.all(Array.from(this.queues, ([channelId, queue]) => this.deliverQueue(store, channelId, queue)));
  }

  /** One channel's notifications, oldest first, until one fails: that one stays for the next check. */
  private async deliverQueue(store: AlertStore, channelId: number, queue: ChannelQueue): Promise<void> {
    if (queue.running) return;
    queue.running = this.sendQueued(store, channelId, queue);
    try {
      await queue.running;
    } finally {
      queue.running = null;
    }
  }

  private async sendQueued(store: AlertStore, channelId: number, queue: ChannelQueue): Promise<void> {
    try {
      while (queue.items.length > 0) {
        const item = (queue.sending = queue.items[0]);
        try {
          await withTimeout(this.deliver(store, channelId, item), DELIVERY_TIMEOUT_MS, "The delivery took too long");
          queue.items.splice(queue.items.indexOf(item), 1);
        } catch (error) {
          item.attempts += 1;
          log(
            `Error sending ${item.phase} notification (history ${item.historyId}), attempt ${item.attempts} of ${DELIVERY_ATTEMPTS}`,
            "error",
            error,
          );
          if (item.attempts >= DELIVERY_ATTEMPTS) queue.items.splice(queue.items.indexOf(item), 1);
          return;
        }
      }
      if (queue.dropped > 0) {
        const message = `${queue.dropped} more alert messages were left out because there were too many. The Alerts page shows all of them.`;
        queue.dropped = 0;
        await this.deliver(store, channelId, { hostId: "", message, phase: "firing", historyId: 0, attempts: 0 }).catch(
          () => undefined,
        );
      }
    } finally {
      queue.sending = null;
    }
  }

  private async deliver(store: AlertStore, channelId: number, item: PendingNotification): Promise<void> {
    const channel = await store.channel(channelId);
    if (!channel || channel.enabled !== "true") {
      const why = channel ? "is switched off" : "does not exist";
      log(
        `[ALERT] channel ${channelId} ${why}; ${item.phase} notification (history ${item.historyId}) is not sent`,
        "warn",
      );
      return;
    }
    if (!SUPPORTED_CHANNEL_TYPES.has(channel.type)) {
      // Old email/browser rows (and anything unknown) are skipped, never
      // crashed on. The UI shows them as unsupported.
      log(
        `[ALERT] channel ${channel.id} ("${channel.name}") has unsupported type "${channel.type}"; skipping ${item.phase} notification`,
        "warn",
      );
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
