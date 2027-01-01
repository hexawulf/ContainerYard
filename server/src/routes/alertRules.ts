import { Router } from "express";
import { prisma } from "../db/client";
import { alertConditionTypeSchema, alertRuleProblem, insertAlertRuleSchema } from "@shared/schema";
import { alertRuleForRole } from "../lib/redact";
import { auditChange, isNotFoundError, parseIntParam } from "./alertShared";

const router = Router();
const patchAlertRuleSchema = insertAlertRuleSchema.partial();

// ==================== Alert Rules ====================

router.get("/rules", async (req, res, next) => {
  if (!prisma) return res.json([]);
  try {
    const rules = await prisma.alertRule.findMany({
      orderBy: { createdAt: "desc" },
    });
    res.json(rules.map((rule) => alertRuleForRole(rule, req.session.user?.role)));
  } catch (error) {
    next(error);
  }
});

router.get("/rules/:id", async (req, res, next) => {
  if (!prisma) return res.status(503).json({ error: "Database unavailable" });
  try {
    const id = parseIntParam(String(req.params.id));
    if (id === null) return res.status(400).json({ error: "Invalid rule ID" });

    const rule = await prisma.alertRule.findUnique({ where: { id } });
    if (!rule) {
      return res.status(404).json({ error: "Rule not found" });
    }
    res.json(alertRuleForRole(rule, req.session.user?.role));
  } catch (error) {
    next(error);
  }
});

/** A rule for a channel that does not exist would fire without telling anybody. */
async function channelExists(id: number): Promise<boolean> {
  return (await prisma?.notificationChannel.findUnique({ where: { id }, select: { id: true } })) != null;
}

router.post("/rules", async (req, res, next) => {
  if (!prisma) return res.status(503).json({ error: "Database unavailable" });
  try {
    const result = insertAlertRuleSchema.safeParse(req.body);
    if (!result.success) {
      return res.status(400).json({
        error: "Invalid rule data",
        details: { name: "ZodError", issues: result.error.issues },
      });
    }
    if (!alertConditionTypeSchema.safeParse(result.data.conditionType).success) {
      return res.status(400).json({ error: `Unknown condition type: ${result.data.conditionType}` });
    }
    const problem = alertRuleProblem(result.data);
    if (problem) return res.status(400).json({ error: problem });
    if (!(await channelExists(result.data.channelId))) {
      return res.status(400).json({ error: "The notification channel does not exist" });
    }

    const rule = await prisma.alertRule.create({
      data: {
        name: result.data.name,
        description: result.data.description ?? null,
        conditionType: result.data.conditionType,
        operator: result.data.operator,
        threshold: result.data.threshold,
        durationMinutes: result.data.durationMinutes ?? 0,
        containerFilter: result.data.containerFilter ?? null,
        channelId: result.data.channelId,
        enabled: result.data.enabled ?? "true",
      },
    });
    auditChange(res, rule);
    res.status(201).json(rule);
  } catch (error) {
    next(error);
  }
});

router.patch("/rules/:id", async (req, res, next) => {
  if (!prisma) return res.status(503).json({ error: "Database unavailable" });
  try {
    const id = parseIntParam(String(req.params.id));
    if (id === null) {
      return res.status(400).json({ error: "Invalid rule ID" });
    }

    const parsed = patchAlertRuleSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({
        error: "Invalid rule data",
        details: { name: "ZodError", issues: parsed.error.issues },
      });
    }
    if (
      parsed.data.conditionType !== undefined &&
      !alertConditionTypeSchema.safeParse(parsed.data.conditionType).success
    ) {
      return res.status(400).json({ error: `Unknown condition type: ${parsed.data.conditionType}` });
    }
    if (parsed.data.channelId !== undefined && !(await channelExists(parsed.data.channelId))) {
      return res.status(400).json({ error: "The notification channel does not exist" });
    }

    const {
      name,
      description,
      conditionType,
      operator,
      threshold,
      durationMinutes,
      containerFilter,
      channelId,
      enabled,
    } = parsed.data;
    const data: {
      name?: string;
      description?: string | null;
      conditionType?: string;
      operator?: string;
      threshold?: string;
      durationMinutes?: number;
      containerFilter?: string | null;
      channelId?: number;
      enabled?: string;
    } = {};
    if (name !== undefined) data.name = name;
    if (description !== undefined) data.description = description;
    if (conditionType !== undefined) data.conditionType = conditionType;
    if (operator !== undefined) data.operator = operator;
    if (threshold !== undefined) data.threshold = threshold;
    if (durationMinutes !== undefined) data.durationMinutes = durationMinutes;
    if (containerFilter !== undefined) data.containerFilter = containerFilter;
    if (channelId !== undefined) data.channelId = channelId;
    if (enabled !== undefined) data.enabled = enabled;

    // A rule from an older version can be renamed or switched off as it is.
    if (conditionType !== undefined || operator !== undefined || threshold !== undefined || enabled === "true") {
      const existing = await prisma.alertRule.findUnique({ where: { id } });
      if (!existing) return res.status(404).json({ error: "Rule not found" });
      const problem = alertRuleProblem({ ...existing, ...data });
      if (problem) return res.status(400).json({ error: problem });
    }

    const rule = await prisma.alertRule.update({
      where: { id },
      data,
    });
    auditChange(res, rule, data);
    res.json(rule);
  } catch (error) {
    if (isNotFoundError(error)) {
      return res.status(404).json({ error: "Rule not found" });
    }
    next(error);
  }
});

router.delete("/rules/:id", async (req, res, next) => {
  if (!prisma) return res.status(503).json({ error: "Database unavailable" });
  try {
    const id = parseIntParam(String(req.params.id));
    if (id === null) return res.status(400).json({ error: "Invalid rule ID" });

    const rule = await prisma.alertRule.findUnique({ where: { id }, select: { id: true, name: true } });
    await prisma.alertRule.deleteMany({ where: { id } });
    if (rule) auditChange(res, rule);
    res.json({ success: true });
  } catch (error) {
    next(error);
  }
});

export { router as alertRulesRouter };
