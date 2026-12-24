import { Router } from "express";
import { prisma } from "../db/client";
import { alertHistoryForRole } from "../lib/redact";
import { closedAlertsBefore } from "../services/retention";
import { parseIntParam } from "./alertShared";

const router = Router();

// ==================== Alert History ====================

router.get("/history", async (req, res, next) => {
  if (!prisma) return res.json([]);
  try {
    const rawLimit = req.query.limit ? parseInt(String(req.query.limit), 10) : 100;
    const limit = Number.isNaN(rawLimit) ? 100 : Math.min(Math.max(rawLimit, 1), 1000);

    const history = await prisma.alertHistory.findMany({
      orderBy: { createdAt: "desc" },
      take: limit,
    });
    res.json(history.map((row) => alertHistoryForRole(row, req.session.user?.role)));
  } catch (error) {
    next(error);
  }
});

router.post("/history/:id/acknowledge", async (req, res, next) => {
  if (!prisma) return res.status(503).json({ error: "Database unavailable" });
  try {
    const id = parseIntParam(String(req.params.id));
    if (id === null) return res.status(400).json({ error: "Invalid alert ID" });

    // Who acknowledged comes from the session, never from the request body.
    const acknowledgedBy = req.session.user?.email ?? "unknown";

    // Only an unacknowledged alert can be acknowledged, so the first record
    // is never overwritten (the where clause makes this atomic).
    const { count } = await prisma.alertHistory.updateMany({
      where: { id, acknowledgedAt: null },
      data: {
        acknowledgedAt: new Date(),
        acknowledgedBy,
      },
    });
    const alert = await prisma.alertHistory.findUnique({ where: { id } });
    if (!alert) {
      return res.status(404).json({ error: "Alert not found" });
    }
    if (count === 0) {
      return res.status(409).json({ error: "Alert already acknowledged", alert });
    }
    res.json(alert);
  } catch (error) {
    next(error);
  }
});

router.delete("/history", async (req, res, next) => {
  if (!prisma) return res.status(503).json({ error: "Database unavailable" });
  try {
    const rawDays = req.query.days ? parseInt(String(req.query.days), 10) : 30;
    const days = Number.isNaN(rawDays) ? 30 : Math.min(Math.max(rawDays, 1), 3650);
    const cutoff = new Date(Date.now() - days * 24 * 60 * 60 * 1000);

    const { count } = await prisma.alertHistory.deleteMany({
      where: closedAlertsBefore(cutoff),
    });
    res.json({ success: true, deleted: count, olderThanDays: days });
  } catch (error) {
    next(error);
  }
});

export { router as alertHistoryRouter };
