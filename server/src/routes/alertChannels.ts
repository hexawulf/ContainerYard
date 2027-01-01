import { Router } from "express";
import { rateLimit } from "express-rate-limit";
import { log } from "../../vite";
import { errorMessage } from "../lib/httpError";
import { prisma } from "../db/client";
import { insertNotificationChannelSchema } from "@shared/schema";
import { channelConfigForRole } from "../lib/redact";
import { sendNotification, UnsupportedChannelTypeError } from "../services/notifications";
import { WebhookBlockedError } from "../lib/safeWebhook";
import { rateLimitUserKey } from "../lib/rateLimitKey";
import { auditChange, isNotFoundError, parseIntParam, webhookConfigError } from "./alertShared";

const router = Router();
const patchChannelSchema = insertNotificationChannelSchema.partial();

const channelTestRateLimiter = rateLimit({
  windowMs: 60 * 1000,
  keyGenerator: rateLimitUserKey,
  max: 10,
  standardHeaders: "draft-7",
  legacyHeaders: false,
  message: { error: "Too many test notifications. Please wait a minute." },
});

// ==================== Notification Channels ====================

router.get("/channels", async (req, res, next) => {
  if (!prisma) return res.json([]);
  try {
    const channels = await prisma.notificationChannel.findMany({
      orderBy: { createdAt: "desc" },
    });
    const role = req.session.user?.role;
    res.json(channels.map((c) => ({ ...c, config: channelConfigForRole(c.config, role) })));
  } catch (error) {
    next(error);
  }
});

router.get("/channels/:id", async (req, res, next) => {
  if (!prisma) return res.status(503).json({ error: "Database unavailable" });
  try {
    const id = parseIntParam(String(req.params.id));
    if (id === null) return res.status(400).json({ error: "Invalid channel ID" });

    const channel = await prisma.notificationChannel.findUnique({ where: { id } });
    if (!channel) {
      return res.status(404).json({ error: "Channel not found" });
    }
    res.json({ ...channel, config: channelConfigForRole(channel.config, req.session.user?.role) });
  } catch (error) {
    next(error);
  }
});

router.post("/channels", async (req, res, next) => {
  if (!prisma) return res.status(503).json({ error: "Database unavailable" });
  try {
    const result = insertNotificationChannelSchema.safeParse(req.body);
    if (!result.success) {
      return res.status(400).json({
        error: "Invalid channel data",
        details: { name: "ZodError", issues: result.error.issues },
      });
    }
    const webhookError = webhookConfigError(result.data.type, result.data.config);
    if (webhookError) {
      return res.status(400).json({ error: webhookError });
    }

    const channel = await prisma.notificationChannel.create({
      data: {
        name: result.data.name,
        type: result.data.type,
        config: result.data.config,
        enabled: result.data.enabled ?? "true",
      },
    });
    auditChange(res, channel);
    res.status(201).json(channel);
  } catch (error) {
    next(error);
  }
});

router.patch("/channels/:id", async (req, res, next) => {
  if (!prisma) return res.status(503).json({ error: "Database unavailable" });
  try {
    const id = parseIntParam(String(req.params.id));
    if (id === null) {
      return res.status(400).json({ error: "Invalid channel ID" });
    }

    const parsed = patchChannelSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({
        error: "Invalid channel data",
        details: { name: "ZodError", issues: parsed.error.issues },
      });
    }

    const { name, type, config, enabled } = parsed.data;
    if (type !== undefined || config !== undefined) {
      const existing = await prisma.notificationChannel.findUnique({ where: { id } });
      if (!existing) {
        return res.status(404).json({ error: "Channel not found" });
      }
      const webhookError = webhookConfigError(type ?? existing.type, config ?? existing.config);
      if (webhookError) {
        return res.status(400).json({ error: webhookError });
      }
    }

    const data: { name?: string; type?: string; config?: string; enabled?: string } = {};
    if (name !== undefined) data.name = name;
    if (type !== undefined) data.type = type;
    if (config !== undefined) data.config = config;
    if (enabled !== undefined) data.enabled = enabled;

    const channel = await prisma.notificationChannel.update({
      where: { id },
      data,
    });
    auditChange(res, channel, data);
    res.json(channel);
  } catch (error) {
    if (isNotFoundError(error)) {
      return res.status(404).json({ error: "Channel not found" });
    }
    next(error);
  }
});

router.delete("/channels/:id", async (req, res, next) => {
  if (!prisma) return res.status(503).json({ error: "Database unavailable" });
  try {
    const id = parseIntParam(String(req.params.id));
    if (id === null) return res.status(400).json({ error: "Invalid channel ID" });

    const rules = await prisma.alertRule.findMany({ where: { channelId: id }, select: { name: true }, take: 4 });
    if (rules.length > 0) {
      const names =
        rules
          .slice(0, 3)
          .map((rule) => `"${rule.name}"`)
          .join(", ") + (rules.length > 3 ? " and others" : "");
      return res
        .status(409)
        .json({ error: `Alert rules still use this channel: ${names}. Change or delete them first.` });
    }
    const channel = await prisma.notificationChannel.findUnique({ where: { id }, select: { id: true, name: true } });
    await prisma.notificationChannel.deleteMany({ where: { id } });
    if (channel) auditChange(res, channel);
    res.json({ success: true });
  } catch (error) {
    next(error);
  }
});

router.post("/channels/:id/test", channelTestRateLimiter, async (req, res, next) => {
  if (!prisma) return res.status(503).json({ error: "Database unavailable" });
  try {
    const id = parseIntParam(String(req.params.id));
    if (id === null) return res.status(400).json({ error: "Invalid channel ID" });

    const channel = await prisma.notificationChannel.findUnique({ where: { id } });
    if (!channel) {
      return res.status(404).json({ error: "Channel not found" });
    }

    if (channel.enabled !== "true") {
      return res.status(400).json({ error: "Channel is disabled" });
    }

    const testMessage = `🧪 Test notification from ContainerYard\n\nThis is a test message to verify your ${channel.type} notification channel "${channel.name}" is working correctly.\n\nTime: ${new Date().toLocaleString()}`;

    if (channel.type !== "webhook" && channel.type !== "ntfy") {
      // Old email/browser rows: shown as unsupported in the UI, and a test
      // send answers 400 instead of pretending to deliver.
      return res.status(400).json({ error: `Channel type "${channel.type}" is no longer supported` });
    }

    try {
      await sendNotification(channel, testMessage);
      res.json({ success: true, message: "Test notification sent successfully" });
    } catch (error: unknown) {
      if (error instanceof UnsupportedChannelTypeError) {
        return res.status(400).json({ error: error.message });
      }
      log(
        `Alert channel test delivery failed (channelId=${id}, type=${channel.type}): ${errorMessage(error) ?? "unknown error"}`,
        "error",
      );
      const isProd = process.env.NODE_ENV === "production";
      const safeDetail =
        error instanceof WebhookBlockedError || !isProd ? errorMessage(error) : "Delivery failed (check server logs)";
      res.status(error instanceof WebhookBlockedError ? 400 : 500).json({
        error: "Failed to send test notification",
        details: safeDetail,
      });
    }
  } catch (error) {
    next(error);
  }
});

export { router as alertChannelsRouter };
