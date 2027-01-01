import { Router } from "express";
import type { Request, Response } from "express";
import { getHost } from "../config/hosts";
import { prisma } from "../db/client";
import { errorInfo } from "../lib/httpError";
import { eventAttributesForRole } from "../lib/redact";
import { acquireSseStreamSlot, isClientGone, isSseSessionValid, writeSse } from "../lib/sseGuard";
import { dockerEventsHub, type ContainerEventRow } from "../services/dockerEvents";

/**
 * B4/F2: container events from the shared per-host events connection.
 *
 *   GET /api/hosts/:hostId/events?limit=&containerId=   recent events, newest
 *     first. Event attributes (Docker labels) are redacted for non-admins with
 *     the rule for labels; the exit code and the signal stay readable
 *     (eventAttributesForRole).
 *   GET /api/hosts/:hostId/events/stream                SSE. One server-side
 *     connection per host is shared by every subscriber; the stream
 *     ends when the session ends (heartbeat session check, same as the log
 *     follow streams). The first frame, and every later change, is
 *     `event: connection` with {"connected": boolean} for the server's own
 *     connection to the host: the client polls while it is false and refetches when
 *     it is true again.
 *
 * A host without a Docker socket has the events of its cAdvisor: start, stop
 * and oom, without exit codes. When that cAdvisor refuses to send events both
 * answer 400, and the client falls back to polling.
 */

const r = Router();
const DEFAULT_HEARTBEAT_MS = 15_000;
const MAX_LIMIT = 200;

interface EventJson {
  id: number;
  hostId: string;
  containerId: string;
  containerName: string | null;
  action: string;
  attributes: Record<string, string> | null;
  createdAt: string;
}

/** Attributes JSON string -> role-redacted object. */
function attributesForRole(
  action: string,
  raw: string | null,
  role: string | undefined,
): Record<string, string> | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Record<string, string>;
    return eventAttributesForRole(action, parsed, role);
  } catch {
    return null;
  }
}

function rowToJson(row: ContainerEventRow & { id: number }, role: string | undefined): EventJson {
  return {
    id: row.id,
    hostId: row.hostId,
    containerId: row.containerId,
    containerName: row.containerName,
    action: row.action,
    attributes: attributesForRole(row.action, row.attributes, role),
    createdAt: row.createdAt.toISOString(),
  };
}

r.get("/:hostId/events", async (req, res) => {
  try {
    const host = getHost(String(req.params.hostId));
    if (!dockerEventsHub.canReport(host.id)) {
      return res.status(400).json({ error: `Host "${host.id}" does not report container events` });
    }
    if (!prisma) {
      return res.status(503).json({ error: "Database unavailable" });
    }
    const rawLimit = Number.parseInt(String(req.query.limit ?? "50"), 10);
    const limit = Number.isFinite(rawLimit) ? Math.min(Math.max(rawLimit, 1), MAX_LIMIT) : 50;
    const containerId = req.query.containerId ? String(req.query.containerId).slice(0, 128) : undefined;
    const rows = await prisma.containerEvent.findMany({
      where: containerId ? { hostId: host.id, containerId } : { hostId: host.id },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      take: limit,
    });
    const role = req.session.user?.role;
    res.json(rows.map((row) => rowToJson(row, role)));
  } catch (e: unknown) {
    const { message, status } = errorInfo(e);
    res.status(status === 404 ? 404 : 500).json({ error: status === 404 ? message : "Events unavailable" });
  }
});

r.get("/:hostId/events/stream", async (req: Request, res: Response) => {
  let host;
  try {
    host = getHost(String(req.params.hostId));
  } catch (e: unknown) {
    const { message, status } = errorInfo(e);
    return res.status(status === 404 ? 404 : 500).json({ error: message || "Unknown host" });
  }
  if (!dockerEventsHub.canReport(host.id)) {
    return res.status(400).json({ error: `Host "${host.id}" does not report container events` });
  }

  const userKey = req.session?.user?.id || req.ip || "anon";
  if (isClientGone(req, res)) return;
  const releaseSlot = acquireSseStreamSlot(userKey);
  if (!releaseSlot) {
    return res.status(429).json({ message: "Too many concurrent event streams" });
  }

  res.writeHead(200, {
    "Content-Type": "text/event-stream",
    "Cache-Control": "no-cache",
    Connection: "keep-alive",
    "X-Accel-Buffering": "no",
  });

  const role = req.session.user?.role;
  let closed = false;
  let unsubscribe: (() => void) | null = null;
  const closeStream = () => {
    if (closed) return;
    closed = true;
    clearInterval(heartbeat);
    unsubscribe?.();
    releaseSlot();
    if (!res.writableEnded) res.end();
  };

  const heartbeat = setInterval(() => {
    void isSseSessionValid(req).then((valid) => {
      if (!valid) {
        closeStream();
        return;
      }
      if (!res.writableEnded) writeSse(res, ":heartbeat\n\n");
    });
  }, DEFAULT_HEARTBEAT_MS);
  res.on("close", closeStream);

  const writeConnection = (connected: boolean) => {
    writeSse(res, `event: connection\ndata: ${JSON.stringify({ connected })}\n\n`);
  };

  unsubscribe = dockerEventsHub.subscribe(host.id, (notice) => {
    if (closed || res.writableEnded) return;
    if (notice.type === "connection") {
      writeConnection(notice.connected);
      return;
    }
    // The client asks why the stream ended, and gets the 400.
    if (notice.type === "unsupported") return closeStream();
    const row = notice.event;
    const json = rowToJson({ ...row, id: row.id ?? 0 }, role);
    writeSse(res, `event: event\ndata: ${JSON.stringify(json)}\n\n`);
  });
  if (!unsubscribe) {
    // The server is shutting down.
    writeSse(res, `event: error\ndata: ${JSON.stringify({ message: "Events unavailable" })}\n\n`);
    closeStream();
    return;
  }
  if (closed) {
    unsubscribe();
    return;
  }
  // Sent at once: without a first write the browser waits for the response headers.
  writeConnection(dockerEventsHub.isConnected(host.id));
});

export default r;
