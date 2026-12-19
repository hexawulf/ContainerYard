// client/src/demo/alerts.ts
// Demo alert evaluation with the same message texts, severities and order as
// server/src/services/alertWorker.ts: a rule fires once, resolves once, and a
// rule that is switched off or no longer covers the container closes without
// a new message. No notifications are sent in the demo; the channel "Test"
// action says so.

import { statsFor } from "./derive";
import { lineCount, logLine } from "./logs";
import type { DemoAlert, DemoContainer, DemoRule, DemoSeverity, DemoWorld } from "./types";

const LOG_PATTERN_MAX_LINES = 200;
const LOG_PATTERN_MAX_AGE_MS = 10 * 60 * 1000;

function relate(actual: unknown, expected: unknown, op: string): boolean {
  // Identical to server/src/lib/alertCompare.ts: two strings compare as text,
  // anything else compares as numbers (null -> 0, non-numeric text -> NaN).
  const a = actual as string | number | null;
  const b = expected as string | number | null;
  if (typeof a === "string" && typeof b === "string") {
    switch (op) {
      case ">": return a > b;
      case "<": return a < b;
      case ">=": return a >= b;
      case "<=": return a <= b;
      default: return false;
    }
  }
  const x = Number(a);
  const y = Number(b);
  switch (op) {
    case ">": return x > y;
    case "<": return x < y;
    case ">=": return x >= y;
    case "<=": return x <= y;
    default: return false;
  }
}

function compareValues(actual: string | number, operator: string, expected: string | number): boolean {
  switch (operator) {
    case ">": return relate(actual, expected, ">");
    case "<": return relate(actual, expected, "<");
    case ">=": return relate(actual, expected, ">=");
    case "<=": return relate(actual, expected, "<=");
    case "==": return String(actual) === String(expected);
    case "!=": return String(actual) !== String(expected);
    case "contains": return String(actual).includes(String(expected));
    default: return false;
  }
}

function buildAlertMessage(rule: DemoRule, container: DemoContainer, value: string | number): string {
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
    default:
      break;
  }
  return `Alert: ${rule.name} - Container ${container.name} ${rule.conditionType} is ${value}${unit} (threshold: ${rule.operator} ${rule.threshold})`;
}

function determineSeverity(rule: DemoRule, value: string | number): DemoSeverity {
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

function ruleContainers(world: DemoWorld, rule: DemoRule): DemoContainer[] {
  if (!rule.containerFilter) return world.containers;
  try {
    const parsed = JSON.parse(rule.containerFilter) as { names?: string[] };
    const names = new Set(parsed.names ?? []);
    return world.containers.filter((c) => names.has(c.name));
  } catch {
    return world.containers;
  }
}

function restartCount(world: DemoWorld, now: number, containerId: string, durationMinutes: number): number {
  const windowMs = (durationMinutes || 60) * 60000;
  return world.restarts.filter((r) => r.containerId === containerId && now - Date.parse(r.at) <= windowMs).length;
}

/**
 * One evaluation pass over all rules. Pure with respect to time: the same
 * (world, now) gives the same alerts. Fires once and resolves once per
 * rule+container, exactly like the worker's active map.
 */
export function tickAlerts(world: DemoWorld, now: number): void {
  for (const rule of world.rules) {
    if (rule.enabled !== "true") {
      // A switched-off rule closes its open alert without a new message.
      for (const [key, st] of Object.entries(world.ruleState)) {
        if (!key.startsWith(`${rule.id}:`) || st.firedAlertId === null) continue;
        const alert = world.alerts.find((a) => a.id === st.firedAlertId);
        if (alert && !alert.resolvedAt) alert.resolvedAt = new Date(now).toISOString();
        st.firedAlertId = null;
        st.holdingSinceMs = null;
      }
      continue;
    }
    for (const container of ruleContainers(world, rule)) {
      const key = `${rule.id}:${container.id}`;
      const st = (world.ruleState[key] ??= { firedAlertId: null, holdingSinceMs: null, logCursor: 0 });
      const threshold = parseFloat(rule.threshold);
      let value: string | number;
      let holds: boolean;
      switch (rule.conditionType) {
        case "cpu_percent":
        case "memory_percent": {
          if (container.state !== "running") {
            holds = false;
            value = 0;
            break;
          }
          const s = statsFor(world, now, container);
          value = rule.conditionType === "cpu_percent" ? s.cpuPct : s.memPct;
          const ok = compareValues(value, rule.operator, threshold);
          if (ok && st.holdingSinceMs === null) st.holdingSinceMs = now;
          if (!ok) st.holdingSinceMs = null;
          holds = ok && (now - (st.holdingSinceMs ?? now)) >= rule.durationMinutes * 60000;
          break;
        }
        case "container_status":
          value = container.state;
          holds = compareValues(value, rule.operator, rule.threshold);
          break;
        case "unhealthy":
          value = container.health ?? "unknown";
          holds = compareValues(value, rule.operator, rule.threshold);
          break;
        case "restart_count":
          value = restartCount(world, now, container.id, rule.durationMinutes || 60);
          holds = compareValues(value, rule.operator, threshold);
          break;
        case "log_pattern": {
          const count = lineCount(world, now, container);
          // Like the worker's LogReadCursor: the first read covers the last
          // LOG_PATTERN_MAX_AGE_MS of lines (at most LOG_PATTERN_MAX_LINES),
          // later reads only the lines newer than the cursor.
          const ageFloor = lineCount(world, Math.max(0, now - LOG_PATTERN_MAX_AGE_MS), container);
          const from = st.logCursor === 0
            ? Math.max(Math.max(0, count - LOG_PATTERN_MAX_LINES), Math.min(ageFloor, count))
            : Math.max(st.logCursor, Math.max(0, count - LOG_PATTERN_MAX_LINES));
          let matches = 0;
          for (let i = from; i < count; i++) {
            if (logLine(world, container, i).includes(rule.threshold)) matches++;
          }
          st.logCursor = count;
          value = matches;
          holds = matches > 0;
          break;
        }
        default:
          holds = false;
          value = "";
      }

      if (holds && st.firedAlertId === null) {
        world.alertSeq += 1;
        const alert: DemoAlert = {
          id: world.alertSeq,
          ruleId: rule.id,
          containerId: container.id,
          containerName: container.name,
          message: buildAlertMessage(rule, container, value),
          severity: determineSeverity(rule, value),
          acknowledgedAt: null,
          acknowledgedBy: null,
          resolvedAt: null,
          hostId: container.hostId,
          createdAt: new Date(now).toISOString(),
        };
        world.alerts.unshift(alert);
        st.firedAlertId = alert.id;
      } else if (!holds && st.firedAlertId !== null) {
        const alert = world.alerts.find((a) => a.id === st.firedAlertId);
        if (alert && !alert.resolvedAt) alert.resolvedAt = new Date(now).toISOString();
        st.firedAlertId = null;
        st.holdingSinceMs = null;
      }
    }
  }
}
