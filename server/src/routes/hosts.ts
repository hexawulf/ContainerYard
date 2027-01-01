import { publicErrorText } from "../lib/httpError";
import { MAX_GREP_CHARS } from "../lib/grepFilter";
import { logReadSlot } from "../lib/readSlots";
import { Router } from "express";
import { getHost, getDozzleLink, listHosts } from "../config/hosts";
import { dozzleContainerLink } from "../config/dozzle";
import {
  assertDockerContainerRef,
  assertMayReadLog,
  listContainers as listDockerContainers,
  getContainerDetail as getDockerContainerDetail,
  clampLogTail,
  MAX_LOG_TAIL,
  getContainerStats as getDockerContainerStats,
  readContainerLogs,
  streamContainerLogs,
  type LogOptions,
} from "../services/docker";
import { getCadvisorService } from "../services/cadvisor";
import { requireAuth } from "../middleware/auth";
import { containerDetailForRole, summaryForRole } from "../lib/redact";
import { acquireSseStreamSlot, isClientGone, isSseSessionValid, writeSse } from "../lib/sseGuard";
import { log } from "../../vite";
import type { NormalizedStats } from "@shared/monitoring";

const router = Router();

const LOGS_UNAVAILABLE = "Logs are not available for this container";

router.get("/", requireAuth, (_req, res) => {
  // Return configured hosts only to authenticated sessions
  res.json(listHosts());
});

router.get("/:hostId/containers", requireAuth, async (req, res, next) => {
  try {
    const host = getHost(String(req.params.hostId));

    const role = req.session.user?.role;
    if (host.provider === "DOCKER") {
      const containers = await listDockerContainers(host);
      return res.json(containers.map((c) => summaryForRole(c, role)));
    }

    const service = getCadvisorService(host);
    if (!service) {
      return res.status(503).json({ error: "cAdvisor service unavailable for this host" });
    }
    const containers = await service.listContainers(host);
    return res.json(containers.map((c) => summaryForRole(c, role)));
  } catch (error) {
    next(error);
  }
});

router.get("/:hostId/containers/:containerId", requireAuth, async (req, res, next) => {
  try {
    const host = getHost(String(req.params.hostId));
    const containerId = String(req.params.containerId);

    if (host.provider === "DOCKER") {
      const container = await getDockerContainerDetail(host, containerId);
      // Env values, command arguments and host mount paths are admin-only.
      return res.json(containerDetailForRole(container, req.session.user?.role));
    }

    const service = getCadvisorService(host);
    if (!service) {
      return res.status(503).json({ error: "cAdvisor service unavailable for this host" });
    }
    const container = await service.getContainer(host, containerId);
    return res.json(summaryForRole(container, req.session.user?.role));
  } catch (error) {
    next(error);
  }
});

router.get("/:hostId/containers/:containerId/stats", requireAuth, async (req, res, next) => {
  try {
    const host = getHost(String(req.params.hostId));
    const containerId = String(req.params.containerId);

    let stats;
    if (host.provider === "DOCKER") {
      stats = await getDockerContainerStats(host, containerId);
    } else {
      const service = getCadvisorService(host);
      if (!service) {
        return res.status(503).json({ error: "cAdvisor service unavailable for this host" });
      }
      stats = await service.getStats(host, containerId);
    }

    // Every value is a finite number: JSON would turn others into null.
    const number = (value: number) => (Number.isFinite(value) ? value : 0);
    const normalized: NormalizedStats = {
      cpuPct: number(stats.cpuPercent),
      memPct: number(stats.memoryPercent),
      memBytes: number(stats.memoryUsage),
      memLimitBytes: number(stats.memoryLimit),
      blkRead: number(stats.blockRead),
      blkWrite: number(stats.blockWrite),
      netRx: number(stats.networkRx),
      netTx: number(stats.networkTx),
      ts: stats.timestamp || new Date().toISOString(),
      stopped: stats.stopped,
    };

    return res.json(normalized);
  } catch (error) {
    next(error);
  }
});

router.get(
  "/:hostId/containers/:containerId/logs",
  requireAuth,
  logReadSlot(async (req, res, next, signal) => {
    try {
      const host = getHost(String(req.params.hostId));
      const containerId = String(req.params.containerId);

      if (host.provider === "DOCKER") {
        await assertMayReadLog(host, containerId, req.session.user?.role);
        const since = req.query.since ? String(req.query.since) : undefined;
        const grep = req.query.grep ? String(req.query.grep).slice(0, MAX_GREP_CHARS) : undefined;
        const stdout = req.query.stdout !== "false";
        const stderr = req.query.stderr !== "false";

        const options: LogOptions = {
          tail: clampLogTail(req.query.tail),
          since: since && !isNaN(Number(since)) ? Number(since) : since,
          grep,
          stdout,
          stderr,
          signal,
        };

        const { content, truncated } = await readContainerLogs(host, containerId, options);
        return res.json({
          mode: "docker",
          content,
          truncated: truncated || options.tail === MAX_LOG_TAIL,
        });
      }

      // Handle CADVISOR_ONLY hosts
      const dozzleUrl = getDozzleLink(host.id);
      if (dozzleUrl) {
        // Hosts with Dozzle: deep link to the container in the Dozzle hub
        const link = dozzleContainerLink(dozzleUrl, containerId);
        return res.json({
          mode: "dozzle",
          message: "Open this container in Dozzle.",
          dozzleUrl: link,
        });
      } else {
        // Hosts without a Dozzle URL: return clear message
        return res.json({
          mode: "unsupported",
          message: "Live logs are not available for this host yet.",
        });
      }
    } catch (error) {
      next(error);
    }
  }),
);

router.get("/:hostId/containers/:containerId/logs/stream", requireAuth, async (req, res, next) => {
  try {
    const host = getHost(String(req.params.hostId));
    const containerId = String(req.params.containerId);

    if (host.provider !== "DOCKER") {
      return res.status(501).json({ message: "SSE streaming only supported for Docker hosts" });
    }
    assertDockerContainerRef(containerId);
    await assertMayReadLog(host, containerId, req.session.user?.role);

    const userKey = req.session?.user?.id || req.ip || "anon";
    if (isClientGone(req, res)) return;
    const releaseSlot = acquireSseStreamSlot(userKey);
    if (!releaseSlot) {
      return res.status(429).json({ message: "Too many concurrent log streams" });
    }

    const stdout = req.query.stdout !== "false";
    const stderr = req.query.stderr !== "false";
    const grep = req.query.grep ? String(req.query.grep).slice(0, MAX_GREP_CHARS) : undefined;

    res.writeHead(200, {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    });

    let cleanup: (() => void) | null = null;
    let closed = false;
    const closeStream = () => {
      if (closed) return;
      closed = true;
      clearInterval(heartbeat);
      releaseSlot();
      cleanup?.();
      if (!res.writableEnded) {
        res.end();
      }
    };

    const heartbeat = setInterval(() => {
      void isSseSessionValid(req).then((valid) => {
        if (!valid) {
          closeStream();
          return;
        }
        if (!res.writableEnded) {
          writeSse(res, ":heartbeat\n\n");
        }
      });
    }, 15000);

    // Registered before the await below: a client that goes away while the
    // Docker stream is still being opened would otherwise never be noticed,
    // leaving the heartbeat timer and the follow stream running for good.
    res.on("close", closeStream);

    try {
      cleanup = await streamContainerLogs(
        host,
        containerId,
        { stdout, stderr, grep },
        (line) => {
          if (!res.writableEnded) {
            writeSse(res, `event: line\ndata: ${line.replace(/[\r\n]+/g, " ")}\n\n`);
          }
        },
        (err) => {
          if (!res.writableEnded) {
            log(`Live log of container ${containerId} failed`, "error", err);
            writeSse(res, `event: error\ndata: ${publicErrorText(err, LOGS_UNAVAILABLE)}\n\n`);
          }
          closeStream();
        },
        closeStream,
      );
    } catch (err: unknown) {
      if (!res.writableEnded) {
        log(`Live log of container ${containerId} failed`, "error", err);
        writeSse(res, `event: error\ndata: ${publicErrorText(err, LOGS_UNAVAILABLE)}\n\n`);
      }
      closeStream();
      return;
    }

    if (closed) {
      // The client left while the stream was being opened.
      cleanup();
    }
  } catch (error) {
    if (!res.headersSent) {
      next(error);
    }
  }
});

export { router as hostsRouter };
