import { errorMessage, publicErrorText } from "../lib/httpError";
import { logReadSlot } from "../lib/readSlots";
import { Router, type RequestHandler } from "express";
import { log } from "../../vite";
import { getHost } from "../config/hosts";
import {
  listContainers as listDockerContainers,
  MAX_LOG_BYTES,
  performBulkAction,
  readContainerLogs,
} from "../services/docker";
import { summaryForRole } from "../lib/redact";
import { isOwnId } from "../services/ownContainers";
import { getCadvisorService } from "../services/cadvisor";
import { groupContainersByStack, getStackByName } from "../models/stacks";
import type { ContainerSummary } from "../models/containers";
import type { ContainerAction } from "@shared/schema";
import { verifySessionUser } from "../middleware/auth";
import { recordAudit, startAudit } from "../services/audit";
import { actionRateLimiter } from "./actions";

const router = Router();
const STACK_NAME_REGEX = /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}$/;

/** ADMIN gate for stack actions that also records denied attempts in the audit log. */
const requireAdminStackAudited: RequestHandler = async (req, res, next) => {
  try {
    const ok = await verifySessionUser(req, res);
    if (!ok) return;
    if (req.session.user!.role !== "ADMIN") {
      await recordAudit(req, {
        action: `stack.${String(req.body?.action ?? "unknown").slice(0, 32)}`,
        outcome: "denied",
        hostId: String(req.params.hostId ?? ""),
        target: String(req.params.name ?? ""),
        detail: "insufficient permissions",
      });
      res.status(403).json({ message: "Insufficient permissions" });
      return;
    }
    next();
  } catch (error) {
    next(error);
  }
};

// Helper to get all containers from a host
async function getAllContainersForHost(hostId: string): Promise<ContainerSummary[]> {
  const host = getHost(hostId);

  if (host.provider === "DOCKER") {
    return await listDockerContainers(host);
  }

  const service = getCadvisorService(host);
  if (!service) {
    throw new Error(`cAdvisor service unavailable for host ${hostId}`);
  }
  return await service.listContainers(host);
}

// Get all stacks for a specific host
router.get("/:hostId/stacks", async (req, res, next) => {
  try {
    // Compose labels (used for grouping) are kept; other label values are admin-only.
    const role = req.session.user?.role;
    const containers = (await getAllContainersForHost(req.params.hostId)).map((c) => summaryForRole(c, role));
    const { stacks, standaloneContainers } = groupContainersByStack(containers);
    res.json({ stacks, standaloneContainers });
  } catch (error) {
    next(error);
  }
});

// Get specific stack by name for a host
router.get("/:hostId/stacks/:name", async (req, res, next) => {
  try {
    if (!STACK_NAME_REGEX.test(req.params.name)) {
      return res.status(400).json({ error: "Invalid stack name" });
    }
    const role = req.session.user?.role;
    const containers = (await getAllContainersForHost(req.params.hostId)).map((c) => summaryForRole(c, role));
    const stack = getStackByName(containers, req.params.name);

    if (!stack) {
      return res.status(404).json({ error: "Stack not found" });
    }

    res.json(stack);
  } catch (error) {
    next(error);
  }
});

// Bulk action on all containers in a stack
router.post("/:hostId/stacks/:name/action", actionRateLimiter, requireAdminStackAudited, async (req, res, next) => {
  const { action } = req.body ?? {};
  const hostId = String(req.params.hostId);
  const stackName = String(req.params.name);
  try {
    if (!STACK_NAME_REGEX.test(stackName)) {
      return res.status(400).json({ error: "Invalid stack name" });
    }
    if (!action || !["start", "stop", "restart", "remove"].includes(action)) {
      return res.status(400).json({ error: "Invalid action" });
    }

    const host = getHost(hostId);
    if (host.provider !== "DOCKER") {
      return res.status(501).json({ error: "Bulk actions are only supported for Docker provider" });
    }

    const containers = await getAllContainersForHost(hostId);
    const stack = getStackByName(containers, stackName);

    if (!stack) {
      return res.status(404).json({ error: "Stack not found" });
    }

    const finishAudit = await startAudit(req, {
      action: `stack.${action}`,
      hostId,
      target: stackName,
      detail: `${stack.containers.length} containers`,
    });
    const results = await performBulkAction(host, stack.containers, action as ContainerAction);
    const done = results.filter((r) => r.outcome === "success");
    const failed = results.filter((r) => r.outcome === "failed");
    await finishAudit(failed.length ? "failure" : "success", {
      detail: [
        `${done.length} of ${results.length} containers${done.length ? `: ${done.map((r) => r.name).join(", ")}` : ""}`,
        ...failed.map((r) => `${r.name} failed (${r.reason})`),
      ].join("; "),
    });

    const affectedContainers = done.length;
    if (failed.length === 0) {
      return res.json({
        success: true,
        message: `Successfully performed ${action} on ${done.length} containers`,
        affectedContainers,
        results,
      });
    }
    const message = `${action} failed for ${failed.length} of ${results.length} containers: ${failed.map((r) => `${r.name} (${r.reason})`).join(", ")}`;
    // 207: some containers did change.
    res.status(done.length ? 207 : 500).json({ success: false, message, error: message, affectedContainers, results });
  } catch (error: unknown) {
    await recordAudit(req, {
      action: `stack.${action}`,
      outcome: "failure",
      hostId,
      target: stackName,
      detail: errorMessage(error),
    });
    next(error);
  }
});

// Get stack logs (combined logs from all containers in the stack)
router.get(
  "/:hostId/stacks/:name/logs",
  logReadSlot(async (req, res, next, signal) => {
    try {
      const hostId = String(req.params.hostId);
      const stackName = String(req.params.name);
      if (!STACK_NAME_REGEX.test(stackName)) {
        return res.status(400).json({ error: "Invalid stack name" });
      }
      const rawTail = Number(req.query.tail);
      const tail = Number.isNaN(rawTail) || rawTail <= 0 ? 500 : Math.min(rawTail, 5000);
      const since = typeof req.query.since === "string" ? req.query.since : undefined;

      const host = getHost(hostId);
      if (host.provider !== "DOCKER") {
        return res.status(501).json({ error: "Stack logs are only supported for Docker provider" });
      }

      const containers = await getAllContainersForHost(hostId);
      const stack = getStackByName(containers, stackName);

      if (!stack) {
        return res.status(404).json({ error: "Stack not found" });
      }

      const shortened: string[] = [];
      // Get logs from all containers in the stack
      const containerLogs = await Promise.allSettled(
        stack.containers.map(async (container) => {
          if (req.session.user?.role !== "ADMIN" && isOwnId(container.id)) {
            return `[${container.name}] The log of ContainerYard itself is for administrators`;
          }
          try {
            const { content, truncated } = await readContainerLogs(host, container.id, {
              tail: Math.max(1, Math.floor(tail / stack.containers.length)),
              since,
              signal,
              maxBytes: Math.floor(MAX_LOG_BYTES / stack.containers.length),
            });
            if (truncated) shortened.push(container.name);

            // Prefix each log line with container name
            return content
              .split("\n")
              .filter((line) => line.trim())
              .map((line) => `[${container.name}] ${line}`)
              .join("\n");
          } catch (error) {
            if (signal.aborted) return "";
            log(`Failed to get logs for container ${container.name}`, "error", error);
            return `[${container.name}] ${publicErrorText(error, "Logs are not available for this container")}`;
          }
        }),
      );

      // Combine all logs and sort by timestamp
      const allLogs = containerLogs
        .filter((result) => result.status === "fulfilled")
        .map((result) => (result as PromiseFulfilledResult<string>).value)
        .join("\n")
        .split("\n")
        .filter((line) => line.trim())
        .sort((a, b) => {
          // Extract timestamp from log lines (assuming Docker timestamp format)
          const timeA = a.match(/^\[.*?\]\s*(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d+Z)/);
          const timeB = b.match(/^\[.*?\]\s*(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d+Z)/);

          if (!timeA || !timeB) return 0;
          return new Date(timeA[1]).getTime() - new Date(timeB[1]).getTime();
        })
        .slice(-tail)
        .join("\n");

      res.setHeader("Content-Type", "text/plain");
      res.send(
        shortened.length ? `(Older lines are left out, too much text: ${shortened.join(", ")})\n${allLogs}` : allLogs,
      );
    } catch (error) {
      next(error);
    }
  }),
);

export { router as stacksRouter };
