/**
 * Host logs routes (local files, local self-container `cy_app`, and remote
 * read-only PiDeck agents).
 *
 *   GET /api/hosts/:hostId/logs                    list sources
 *   GET /api/hosts/:hostId/logs/:name?tail=&grep=  snapshot, text/plain
 *   GET /api/hosts/:hostId/logs/:name?follow=1     live tail, text/event-stream ("line" / "gap" events)
 *
 * ADMIN only on every route. Snapshot reads write an audit record; follow polls do not.
 * The three live-tail providers live in hostLogFollowLocal / hostLogFollowDocker /
 * hostLogFollowRemote; shared query and SSE helpers live in hostLogShared.
 */
import { Router, type Request } from "express";
import { isReadableAsync } from "../config/hostlogs";
import { requireRole } from "../middleware/auth";
import { grepFilter } from "../lib/grepFilter";
import { isSseSessionValid } from "../lib/sseGuard";
import { recordAudit } from "../services/audit";
import {
  getProvider as defaultGetProvider,
  HostLogSourceError,
  REMOTE_SOURCE_ID_RE,
  type HostLogProvider,
} from "../services/hostLogs";
import {
  parseLogQuery,
  unavailable,
  diffPollLines,
  type FollowContext,
} from "./hostLogShared";
import { followLocalFile } from "./hostLogFollowLocal";
import { followLocalDocker } from "./hostLogFollowDocker";
import { followRemoteAgent } from "./hostLogFollowRemote";

const DEFAULT_REMOTE_POLL_MS = 3_000;
const DEFAULT_HEARTBEAT_MS = 15_000;

export { diffPollLines };

export interface HostLogsRouterOptions {
  getProvider?: (hostId: string) => HostLogProvider | null;
  remotePollMs?: number;
  heartbeatMs?: number;
  /** Optional hook for unit tests to verify session validity without Redis/Prisma. */
  isSessionValid?: (req: Request) => Promise<boolean>;
}

export function createHostLogsRouter(opts: HostLogsRouterOptions = {}): Router {
  const router = Router();
  const resolveProvider = opts.getProvider ?? defaultGetProvider;
  const remotePollMs = opts.remotePollMs ?? DEFAULT_REMOTE_POLL_MS;
  const heartbeatMs = opts.heartbeatMs ?? DEFAULT_HEARTBEAT_MS;
  const checkSseSession =
    opts.isSessionValid ?? ((req: Request) => isSseSessionValid(req, { requireRole: "ADMIN" }));

  // Per-route (not router.use): this router shares the /api/hosts mount with others.
  const adminOnly = requireRole("ADMIN");

  router.get("/:hostId/logs", adminOnly, async (req, res, next) => {
    try {
      const hostId = String(req.params.hostId);
      const provider = resolveProvider(hostId);
      if (!provider) {
        return res.json({
          logs: [],
          message: "No log source is configured for this host.",
        });
      }

      const result = await provider.list();
      if (result.error) {
        return res.json({
          logs: [],
          available: false,
          reason: result.error.reason,
          message: result.error.message,
        });
      }

      const logs = result.sources.map((s) => ({
        name: s.name,
        title: s.title,
        kind: s.kind,
        ...(s.path ? { path: s.path } : {}),
        exists: s.available,
        ...(s.hint ? { hint: s.hint } : {}),
        ...(s.size !== undefined ? { size: s.size } : {}),
        ...(s.mtime ? { mtime: s.mtime } : {}),
      }));

      res.json({
        logs,
        ...(logs.length === 0
          ? { message: result.message ?? "No log source is configured for this host." }
          : {}),
      });
    } catch (error) {
      next(error);
    }
  });

  router.get("/:hostId/logs/:name", adminOnly, async (req, res, next) => {
    const hostId = String(req.params.hostId);
    const name = String(req.params.name);
    const provider = resolveProvider(hostId);
    if (!provider) {
      return res.status(404).json({
        error: "Log not found",
        message: `No log source is configured for host ${hostId}.`,
      });
    }

    const options = parseLogQuery(req.query);
    const keep = grepFilter(options.grep);
    // A repeated ?follow=1&follow=1 arrives as an array; accept any truthy value.
    const follow = ([] as unknown[])
      .concat(req.query.follow ?? [])
      .some((v) => v === "1" || v === "true");

    if (!follow) {
      try {
        const result = await provider.tail(name, { lines: options.tail, grep: options.grep });
        void recordAudit(req, {
          action: "hostlogs.read",
          outcome: "success",
          hostId,
          target: `${hostId}/${name}`,
        });
        res.set("Content-Type", "text/plain; charset=utf-8");
        if (result.truncated) {
          res.set("X-CY-Log-Truncated", "true");
        }
        if (result.redacted && result.redacted > 0) {
          res.set("X-CY-Log-Redacted", String(result.redacted));
        }
        res.send(result.lines.join("\n"));
      } catch (error) {
        if (error instanceof HostLogSourceError) {
          if (error.status === 404 || error.status === 400) {
            return res.status(error.status).json({ error: "Log not found", message: error.message });
          }
          return unavailable(res, name, error.reason, error.message);
        }
        next(error);
      }
      return;
    }

    // Live tail via Server-Sent Events
    try {
      const ctx: FollowContext = { req, res, hostId, name, options, keep, heartbeatMs, checkSseSession };

      // 1. Local file: unchanged `tail -F`
      const localFile = provider.resolveLocalFile ? await provider.resolveLocalFile(name) : null;
      if (provider.type === "local" && localFile !== null) {
        if (!(await isReadableAsync(localFile))) {
          return unavailable(res, name, "not_readable", `Log file is missing or not readable: ${localFile}`);
        }
        return followLocalFile(ctx, localFile);
      }

      // 2. Local Docker self-container (`cy_app`)
      const dockerTarget = provider.resolveLocalDockerContainer
        ? await provider.resolveLocalDockerContainer(name)
        : null;
      if (provider.type === "local" && dockerTarget) {
        return followLocalDocker(ctx, dockerTarget);
      }

      if (provider.type === "local") {
        return res.status(404).json({
          error: "Log not found",
          message: `Unknown log name: ${name} for host ${hostId}.`,
        });
      }

      // 3. Remote PiDeck agent: poll every 3s with 20-line overlap anchor
      if (!REMOTE_SOURCE_ID_RE.test(name)) {
        return res.status(400).json({ error: "Invalid log source", message: "Invalid log source name." });
      }
      return followRemoteAgent(ctx, provider, remotePollMs);
    } catch (error) {
      next(error);
    }
  });

  return router;
}

export const hostLogsRouter = createHostLogsRouter();
