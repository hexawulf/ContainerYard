/**
 * Prisma client — CANONICAL data layer for ContainerYard (SQLite).
 *
 * Schema: server/prisma/schema.prisma
 * Models: User, AuditLog, LogBookmark, SavedSearch, NotificationChannel,
 *         AlertRule, AlertHistory, ContainerMetricsHourly, ContainerRestart
 */
import { PrismaClient } from '@prisma/client';

/**
 * One connection for SQLite. Prisma opens a pool by default, and its connections
 * lock each other out: a write then waited for seconds and failed with "Socket
 * timeout" or "database is locked". A limit in DATABASE_URL still wins.
 */
export function withOneConnection(url: string): string {
  if (!url.startsWith("file:") || /[?&]connection_limit=/.test(url)) return url;
  return `${url}${url.includes("?") ? "&" : "?"}connection_limit=1`;
}

const url = process.env.DATABASE_URL;
export const prisma: PrismaClient | null = url ? new PrismaClient({ datasourceUrl: withOneConnection(url) }) : null;
