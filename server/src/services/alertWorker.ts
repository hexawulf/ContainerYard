import { relate, type AlertValue } from "../lib/alertCompare";
import { log } from "../../vite";
import { prisma } from "../db/client";
import type { AlertRule } from "@shared/schema";
import { listContainers as listDockerContainers, getContainerStats as getDockerContainerStats, getContainerLogs } from "./docker";
import { getCadvisorService } from "./cadvisor";
import { getHost, listHosts } from "../config/hosts";
import { restartTracker } from "./restartTracker";
import type { ContainerSummary, ContainerStats } from "../models/containers";
import { sendNotification } from "./notifications";
import {
  AlertFireTracker,
  LogReadCursor,
  LOG_PATTERN_MAX_LINES,
  heldForDuration,
  matchesContainerFilter,
} from "../lib/alertEval";

interface AlertEvaluation {
  rule: AlertRule;
  container: ContainerSummary;
  triggered: boolean;
  message: string;
  severity: "info" | "warning" | "critical";
}

// Store recent metrics to calculate durations
const metricsHistory = new Map<string, { stats: ContainerStats[]; timestamps: number[] }>();

// Containers seen on each host in earlier cycles. On a cAdvisor host a
// stopped container disappears from the list; rules still evaluate it with
// the state "missing" instead of silently never seeing it again.
const knownContainers = new Map<string, Map<string, ContainerSummary>>();
const KNOWN_CONTAINERS_MAX = 500;

// Log-pattern read cursors, one per container.
const logCursors = new Map<string, LogReadCursor>();
const LOG_CURSORS_MAX = 500;

// Channel types the worker can deliver to. Rows of any other type (the old
// email/browser channels) are skipped with a warning, never crash the worker.
const SUPPORTED_CHANNEL_TYPES = new Set(["webhook", "ntfy"]);

const PRELOAD_ACTIVE_WITHIN_MS = 24 * 60 * 60 * 1000;

class AlertWorkerService {
  private interval: NodeJS.Timeout | null = null;
  private checkIntervalMs = 30000; // 30 seconds
  private isRunning = false;
  private readonly fireTracker = new AlertFireTracker();

  async start() {
    if (this.isRunning) {
      log("Alert worker already running", "info");
      return;
    }

    if (!prisma) {
      log("Alert worker disabled - DATABASE_URL not configured", "info");
      return;
    }

    log("Starting alert worker service...", "info");
    this.isRunning = true;

    // Alerts that were still firing when the process last ran stay active,
    // so a restart does not re-fire them; they can still resolve.
    await this.preloadActiveAlerts();

    this.interval = setInterval(() => {
      this.checkAlerts().catch((error) => {
        log("Error checking alerts", "error", error);
      });
    }, this.checkIntervalMs);

    await this.checkAlerts();
  }

  stop() {
    if (this.interval) {
      clearInterval(this.interval);
      this.interval = null;
      this.isRunning = false;
      log("Alert worker stopped", "info");
    }
  }

  private async preloadActiveAlerts() {
    if (!prisma) return;
    try {
      const since = new Date(Date.now() - PRELOAD_ACTIVE_WITHIN_MS);
      const rows = await prisma.alertHistory.findMany({
        where: { resolvedAt: null, createdAt: { gte: since } },
        select: { ruleId: true, containerId: true },
      });
      for (const row of rows) {
        this.fireTracker.triggered(`${row.ruleId}:${row.containerId}`);
      }
      if (rows.length > 0) {
        log(`Alert worker: ${rows.length} unresolved alert(s) preloaded as active`, "info");
      }
    } catch (error) {
      log("Error preloading active alerts", "error", error);
    }
  }

  private async checkAlerts() {
    if (!prisma) return;
    try {
      const rules = await prisma.alertRule.findMany({
        where: { enabled: "true" },
      });

      if (rules.length === 0) {
        return;
      }

      const hostSummaries = listHosts();
      const allContainers: ContainerSummary[] = [];
      // B4: restart detection for Docker hosts comes from the shared Docker
      // events stream (dockerEventsHub mirrors start/restart into
      // ContainerRestart). The polling tracker below is the fallback for hosts
      // WITHOUT a Docker socket (cAdvisor-only), which have no events stream.
      const pollingFallbackContainers: ContainerSummary[] = [];
      // Containers that vanished from a cAdvisor host since the last cycle.
      const missingContainers: ContainerSummary[] = [];

      for (const hostSummary of hostSummaries) {
        try {
          const host = getHost(hostSummary.id);
          let containers: ContainerSummary[] = [];
          if (host.provider === "DOCKER") {
            containers = await listDockerContainers(host);
          } else {
            const service = getCadvisorService(host);
            if (!service) {
              log(`cAdvisor service unavailable for host ${host.id}`, "warn");
              containers = [];
            } else {
              containers = await service.listContainers(host);
            }
          }
          allContainers.push(...containers);
          if (!host.docker?.socketPath) {
            pollingFallbackContainers.push(...containers);
          }
          this.rememberContainers(hostSummary.id, host.provider === "DOCKER", containers, missingContainers);
        } catch (error) {
          log(`Error fetching containers from host ${hostSummary.id}`, "error", error);
        }
      }

      await restartTracker.trackContainers(pollingFallbackContainers);

      const evaluations: AlertEvaluation[] = [];
      for (const rule of rules) {
        const candidates = [...allContainers, ...missingContainers].filter((container) =>
          matchesContainerFilter(container, rule.containerFilter),
        );

        for (const container of candidates) {
          try {
            const evaluation = await this.evaluateRule(rule, container);
            evaluations.push(evaluation);
          } catch (error) {
            log(`Error evaluating rule ${rule.id} for container ${container.id}`, "error", error);
          }
        }
      }

      for (const evaluation of evaluations) {
        await this.applyEvaluation(evaluation);
      }
    } catch (error) {
      log("Error in checkAlerts", "error", error);
    }
  }

  /**
   * Remember the containers seen on a host. On cAdvisor hosts (no Docker
   * socket) a container that was known but is absent now is returned as
   * "missing" so state rules still evaluate it.
   */
  private rememberContainers(
    hostId: string,
    isDocker: boolean,
    containers: ContainerSummary[],
    missingOut: ContainerSummary[],
  ): void {
    let known = knownContainers.get(hostId);
    if (!known) {
      known = new Map();
      knownContainers.set(hostId, known);
    }
    const seen = new Set(containers.map((c) => c.id));
    if (!isDocker) {
      for (const [id, prev] of Array.from(known.entries())) {
        if (!seen.has(id)) {
          missingOut.push({ ...prev, state: "missing", status: "missing" });
        }
      }
    }
    for (const c of containers) known.set(c.id, c);
    if (known.size > KNOWN_CONTAINERS_MAX) {
      const excess = known.size - KNOWN_CONTAINERS_MAX;
      for (const id of Array.from(known.keys()).slice(0, excess)) {
        known.delete(id);
      }
    }
  }

  private async evaluateRule(rule: AlertRule, container: ContainerSummary): Promise<AlertEvaluation> {
    const defaultEval: AlertEvaluation = {
      rule,
      container,
      triggered: false,
      message: "",
      severity: "warning",
    };

    try {
      const host = getHost(container.hostId);
      let stats: ContainerStats | null = null;

      if (container.state !== "missing") {
        if (host.provider === "DOCKER") {
          stats = await getDockerContainerStats(host, container.id);
        } else {
          const service = getCadvisorService(host);
          if (!service) {
            log(`cAdvisor service unavailable for host ${host.id}`, "warn");
            stats = null;
          } else {
            stats = await service.getStats(host, container.id);
          }
        }
      }

      const historyKey = `${container.hostId}:${container.id}`;
      if (stats) {
        if (!metricsHistory.has(historyKey)) {
          metricsHistory.set(historyKey, { stats: [], timestamps: [] });
        }
        const history = metricsHistory.get(historyKey)!;
        history.stats.push(stats);
        history.timestamps.push(Date.now());

        const tenMinutesAgo = Date.now() - 10 * 60 * 1000;
        while (history.timestamps.length > 0 && history.timestamps[0] < tenMinutesAgo) {
          history.timestamps.shift();
          history.stats.shift();
        }
      }

      const threshold = parseFloat(rule.threshold);
      let currentValue: number | string | null = null;
      let triggered = false;

      switch (rule.conditionType) {
        case "cpu_percent":
          if (!stats) return defaultEval;
          currentValue = stats.cpuPercent;
          triggered = this.compareValues(currentValue, rule.operator, threshold);
          break;

        case "memory_percent":
          if (!stats) return defaultEval;
          currentValue = stats.memoryPercent;
          triggered = this.compareValues(currentValue, rule.operator, threshold);
          break;

        case "container_status":
          currentValue = container.state;
          triggered = this.compareValues(container.state, rule.operator, rule.threshold);
          break;

        case "unhealthy":
          currentValue = container.health ?? "unknown";
          triggered = this.compareValues(currentValue, rule.operator, rule.threshold);
          break;

        case "restart_count":
          currentValue = await restartTracker.getRestartCount(container.hostId, container.id, rule.durationMinutes || 60);
          triggered = this.compareValues(currentValue, rule.operator, threshold);
          break;

        case "log_pattern":
          currentValue = await this.checkLogPattern(container, rule.threshold);
          triggered = this.compareValues(currentValue, rule.operator, 1);
          break;

        default:
          // Unknown condition types stored by older versions never trigger.
          return defaultEval;
      }

      if (triggered && rule.durationMinutes > 0 && ["cpu_percent", "memory_percent"].includes(rule.conditionType)) {
        const history = metricsHistory.get(historyKey);
        const samples = (history?.timestamps ?? []).map((t, i) => ({
          t,
          ok: this.compareValues(
            rule.conditionType === "cpu_percent" ? (history?.stats[i]?.cpuPercent ?? 0) : (history?.stats[i]?.memoryPercent ?? 0),
            rule.operator,
            threshold,
          ),
        }));
        // D12: one sample used to satisfy "for N minutes". Now the whole
        // window must be covered and every sample in it must satisfy.
        triggered = heldForDuration(samples, rule.durationMinutes * 60 * 1000, Date.now(), this.checkIntervalMs);
      }

      if (triggered) {
        const message = this.buildAlertMessage(rule, container, currentValue);
        return {
          rule,
          container,
          triggered: true,
          message,
          severity: this.determineSeverity(rule, currentValue),
        };
      }

      return defaultEval;
    } catch (error) {
      log(`Error evaluating rule ${rule.id}`, "error", error);
      return defaultEval;
    }
  }

  /**
   * Log-pattern rules read only NEW lines (a per-container cursor), never
   * more than LOG_PATTERN_MAX_AGE_MS back and never more than
   * LOG_PATTERN_MAX_LINES per check. cAdvisor hosts have no container logs,
   * so the count is 0 there.
   */
  private async checkLogPattern(container: ContainerSummary, pattern: string): Promise<number> {
    try {
      const host = getHost(container.hostId);
      if (host.provider !== "DOCKER" || container.state === "missing") {
        return 0;
      }
      const key = `${container.hostId}:${container.id}`;
      let cursor = logCursors.get(key);
      if (!cursor) {
        if (logCursors.size >= LOG_CURSORS_MAX) logCursors.clear();
        cursor = new LogReadCursor(key);
        logCursors.set(key, cursor);
      }
      const sinceMs = cursor.sinceMs(Date.now());
      const text = await getContainerLogs(host, container.id, {
        tail: LOG_PATTERN_MAX_LINES,
        since: new Date(sinceMs).toISOString(),
      });
      return cursor.absorb(text, pattern);
    } catch (error) {
      log(`Error checking log pattern for container ${container.id}`, "error", error);
      return 0;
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
   * Fires once and resolves once (D12). A newly triggering evaluation creates
   * one history row and sends one "firing" notification; an evaluation that
   * stops triggering while active marks the row resolved and sends one
   * "resolved" notification. Anything in between sends nothing.
   */
  private async applyEvaluation(evaluation: AlertEvaluation) {
    if (!prisma) return;
    const key = `${evaluation.rule.id}:${evaluation.container.id}`;
    try {
      if (evaluation.triggered) {
        const action = this.fireTracker.triggered(key);
        if (action !== "fire") return;
        const row = await prisma.alertHistory.create({
          data: {
            ruleId: evaluation.rule.id,
            containerId: evaluation.container.id,
            containerName: evaluation.container.name,
            message: evaluation.message,
            severity: evaluation.severity,
          },
        });
        await this.sendNotification(evaluation, "firing", row.id);
      } else {
        const action = this.fireTracker.cleared(key);
        if (action !== "resolve") return;
        const active = await prisma.alertHistory.findFirst({
          where: { ruleId: evaluation.rule.id, containerId: evaluation.container.id, resolvedAt: null },
          orderBy: { createdAt: "desc" },
        });
        if (active) {
          await prisma.alertHistory.update({
            where: { id: active.id },
            data: { resolvedAt: new Date() },
          });
        }
        await this.sendNotification(
          { ...evaluation, message: `Resolved: ${evaluation.rule.name} - Container ${evaluation.container.name} is back to normal` },
          "resolved",
          active?.id,
        );
      }
    } catch (error) {
      log("Error applying alert evaluation", "error", error);
    }
  }

  private async sendNotification(evaluation: AlertEvaluation, phase: "firing" | "resolved", historyId?: number) {
    if (!prisma) return;
    try {
      const channel = await prisma.notificationChannel.findUnique({
        where: { id: evaluation.rule.channelId },
      });

      if (!channel || channel.enabled !== "true") {
        return;
      }

      if (!SUPPORTED_CHANNEL_TYPES.has(channel.type)) {
        // Old email/browser rows (and anything unknown) are skipped, never
        // crashed on. The UI shows them as unsupported.
        log(`[ALERT] channel ${channel.id} ("${channel.name}") has unsupported type "${channel.type}"; skipping ${phase} notification`, "warn");
        return;
      }

      await sendNotification(channel, evaluation.message);
      // The channel's config (which holds credentials) is never logged.
      log(`[ALERT] ${phase} (history ${historyId ?? "?"}): ${evaluation.message} (channel: ${channel.name})`);
    } catch (error) {
      log("Error sending notification", "error", error);
    }
  }
}

export const alertWorker = new AlertWorkerService();
