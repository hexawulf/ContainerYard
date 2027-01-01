/**
 * Disk usage of a Docker host and the removal of dangling images. ADMIN only.
 *
 *   GET  /api/hosts/:hostId/disk              totals, computed on request
 *   GET  /api/hosts/:hostId/images/dangling   the preview: what a clean-up removes
 *   POST /api/hosts/:hostId/images/cleanup    { "ids": ["sha256:…"] }
 *
 * The clean-up removes the ids from the body and nothing else. Every image, and
 * every refused attempt, is written to the audit log. Hosts without a Docker
 * socket (cAdvisor-only) answer 501. There is no endpoint that deletes volumes.
 */
import { Router, type NextFunction, type Request, type Response } from "express";
import { rateLimit } from "express-rate-limit";
import { imageCleanupSchema } from "@shared/schema";
import { getHost, type HostConfig } from "../config/hosts";
import { HttpError, errorInfo } from "../lib/httpError";
import { rateLimitUserKey } from "../lib/rateLimitKey";
import { requireRole } from "../middleware/auth";
import { recordAudit, startAudit } from "../services/audit";
import { getDiskUsage, listDanglingImages, removeDanglingImages } from "../services/diskUsage";

const router = Router();

const limiter = (max: number, error: string) =>
  rateLimit({
    windowMs: 60 * 1000,
    keyGenerator: rateLimitUserKey,
    max,
    standardHeaders: "draft-7",
    legacyHeaders: false,
    message: { error },
  });
// Docker reads every volume to answer, which is slow on a small host.
const readLimiter = limiter(30, "Too many disk usage requests. Please wait a minute.");
const cleanupLimiter = limiter(10, "Too many clean-ups. Please wait a minute.");

function dockerHost(req: Request): HostConfig {
  const host = getHost(String(req.params.hostId));
  if (host.provider !== "DOCKER") {
    throw new HttpError(`Host ${host.id} has no Docker socket (provider ${host.provider})`, 501, { expose: true });
  }
  return host;
}

/** ADMIN check that also audits denied attempts. */
function requireAdminAudited(req: Request, res: Response, next: NextFunction) {
  const user = req.session?.user;
  if (!user) return res.status(401).json({ error: "Authentication required" });
  if (user.role !== "ADMIN") {
    void recordAudit(req, {
      action: "image.remove",
      outcome: "denied",
      hostId: String(req.params.hostId ?? ""),
      detail: `role ${user.role} is not allowed to remove images`,
    });
    return res.status(403).json({ error: "Removing images requires the ADMIN role" });
  }
  return next();
}

router.get("/:hostId/disk", readLimiter, requireRole("ADMIN"), async (req, res, next) => {
  try {
    res.json(await getDiskUsage(dockerHost(req)));
  } catch (error) {
    next(error);
  }
});

router.get("/:hostId/images/dangling", readLimiter, requireRole("ADMIN"), async (req, res, next) => {
  try {
    res.json(await listDanglingImages(dockerHost(req)));
  } catch (error) {
    next(error);
  }
});

router.post("/:hostId/images/cleanup", cleanupLimiter, requireAdminAudited, async (req, res, next) => {
  const parsed = imageCleanupSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: "Invalid image list", details: parsed.error.issues.map((i) => i.message) });
  }
  let host: HostConfig;
  try {
    host = dockerHost(req);
  } catch (error) {
    return next(error);
  }
  try {
    const results = await removeDanglingImages(host, parsed.data.ids, async (id) => {
      const finishAudit = await startAudit(req, {
        action: "image.remove",
        hostId: host.id,
        target: id,
        detail: "dangling image",
      });
      return ({ outcome, reason }) =>
        outcome === "removed" ? finishAudit("success") : finishAudit("failure", { detail: `${outcome}: ${reason}` });
    });
    return res.json({ results });
  } catch (error) {
    await recordAudit(req, {
      action: "image.remove",
      outcome: "failure",
      hostId: host.id,
      detail: `${parsed.data.ids.length} image(s) requested: ${errorInfo(error).message}`,
    });
    return next(error);
  }
});

export { router as diskRouter };
