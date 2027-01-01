/**
 * Audit log for state-changing operations (container/stack actions, logins).
 * Stored with Prisma (SQLite). Writing an audit entry never fails the request
 * that triggered it.
 */
import type { Request } from "express";
import { prisma } from "../db/client";
import { retentionDays } from "../lib/retentionDays";
import { log } from "../../vite";

/** "started": the action was sent to Docker and no result was stored, for example because the app stopped itself. */
export type AuditOutcome = "started" | "success" | "failure" | "denied";

export interface AuditEntry {
  action: string; // e.g. "container.stop", "stack.restart", "auth.login"
  outcome: AuditOutcome;
  hostId?: string;
  target?: string;
  detail?: string;
}

/** Longest stored texts. Parts of an entry can come straight from a request that was refused. */
const MAX_ACTION = 64;
const MAX_FIELD = 255;
const MAX_DETAIL = 1000;

/** Cut to length, without half characters: SQLite refuses those, and the row would be missing. */
const stored = (text: string, max: number) => text.slice(0, max).toWellFormed();

/**
 * Refused attempts are recorded, but at most this many per user and window, so
 * a VIEWER cannot bury real changes under junk rows.
 */
export const DENIED_AUDIT_MAX = 20;
const DENIED_AUDIT_WINDOW_MS = 15 * 60 * 1000;
const deniedCounts = new Map<string, { windowStart: number; count: number }>();

/** The number of this refused attempt in the current window. */
function countDenied(userKey: string, now = Date.now()): number {
  const entry = deniedCounts.get(userKey);
  if (entry && now - entry.windowStart < DENIED_AUDIT_WINDOW_MS) return ++entry.count;
  if (deniedCounts.size > 10_000) deniedCounts.clear();
  deniedCounts.set(userKey, { windowStart: now, count: 1 });
  return 1;
}

export function resetDeniedAuditCountsForTests(): void {
  deniedCounts.clear();
}

/** Writes one row and returns its id, or null when it was not written. */
export async function recordAudit(req: Request, entry: AuditEntry): Promise<number | null> {
  if (!prisma) return null;
  const user = req.session?.user;
  let detail = entry.detail;
  if (entry.outcome === "denied") {
    const count = countDenied(user?.id ?? req.ip ?? "unknown");
    if (count > DENIED_AUDIT_MAX) return null;
    if (count === DENIED_AUDIT_MAX)
      detail = `${detail ?? "refused"}; further refused attempts are not recorded for a while`;
  }
  try {
    const row = await prisma.auditLog.create({
      data: {
        action: stored(entry.action, MAX_ACTION),
        outcome: entry.outcome,
        hostId: entry.hostId ? stored(entry.hostId, MAX_FIELD) : null,
        target: entry.target ? stored(entry.target, MAX_FIELD) : null,
        detail: detail ? stored(detail, MAX_DETAIL) : null,
        userId: user?.id ?? null,
        userEmail: user?.email ?? null,
        ip: req.ip ?? null,
      },
    });
    return row.id;
  } catch (error) {
    log(`Failed to write audit log (${entry.action.slice(0, MAX_ACTION)})`, "error", error);
    return null;
  }
}

/**
 * Records an action before it runs and returns the function that stores its
 * result in the same row. Stopping ContainerYard itself would leave no trace
 * otherwise.
 */
export async function startAudit(
  req: Request,
  entry: Omit<AuditEntry, "outcome">,
): Promise<(outcome: "success" | "failure", result?: Pick<AuditEntry, "target" | "detail">) => Promise<void>> {
  const id = await recordAudit(req, { ...entry, outcome: "started" });
  return async (outcome, result = {}) => {
    if (id === null || !prisma) {
      await recordAudit(req, { ...entry, ...result, outcome });
      return;
    }
    try {
      await prisma.auditLog.update({
        where: { id },
        data: {
          outcome,
          ...(result.target ? { target: stored(result.target, MAX_FIELD) } : {}),
          ...(result.detail ? { detail: stored(result.detail, MAX_DETAIL) } : {}),
        },
      });
    } catch (error) {
      log(`Failed to write the result of ${entry.action.slice(0, MAX_ACTION)} to the audit log`, "error", error);
    }
  };
}

export async function listAudit(opts: { limit?: number; before?: number; action?: string } = {}) {
  if (!prisma) return [];
  const take = Math.min(Math.max(opts.limit ?? 100, 1), 500);
  return prisma.auditLog.findMany({
    where: {
      ...(opts.before ? { id: { lt: opts.before } } : {}),
      ...(opts.action ? { action: { startsWith: opts.action } } : {}),
    },
    orderBy: { id: "desc" },
    take,
  });
}

export async function pruneAudit(days = retentionDays("AUDIT_RETENTION_DAYS", 180)): Promise<number> {
  if (!prisma || days <= 0) return 0;
  const cutoff = new Date(Date.now() - days * 24 * 60 * 60 * 1000);
  const { count } = await prisma.auditLog.deleteMany({ where: { createdAt: { lt: cutoff } } });
  return count;
}
