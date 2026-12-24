/**
 * Retention for the monitoring tables. ContainerMetricsHourly is a 90-day trend
 * history (METRICS_RETENTION_DAYS, default 90). Alert history is kept until an
 * operator opts in with ALERT_HISTORY_RETENTION_DAYS (unset or 0 = keep), so an
 * upgrade never deletes alert history on its own.
 */
import { prisma } from "../db/client";
import { retentionDays } from "../lib/retentionDays";

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Alerts from before the date that are over. One that still fires stays: its row
 * is what tells the worker after a restart that it was already sent. Rows from
 * before 7.0 have no host and no resolved state.
 */
export function closedAlertsBefore(date: Date) {
  return { createdAt: { lt: date }, OR: [{ resolvedAt: { not: null } }, { hostId: null }] };
}

export async function pruneMonitoring(
  env: NodeJS.ProcessEnv = process.env,
  now: number = Date.now(),
): Promise<{ metrics: number; alertHistory: number }> {
  const result = { metrics: 0, alertHistory: 0 };
  if (!prisma) return result;

  const metricsDays = retentionDays("METRICS_RETENTION_DAYS", 90, env);
  if (metricsDays > 0) {
    const { count } = await prisma.containerMetricsHourly.deleteMany({
      where: { aggregatedAt: { lt: new Date(now - metricsDays * DAY_MS) } },
    });
    result.metrics = count;
  }

  const historyDays = retentionDays("ALERT_HISTORY_RETENTION_DAYS", 0, env);
  if (historyDays > 0) {
    const { count } = await prisma.alertHistory.deleteMany({
      where: closedAlertsBefore(new Date(now - historyDays * DAY_MS)),
    });
    result.alertHistory = count;
  }
  return result;
}
