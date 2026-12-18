import type { Application, Request, Response } from "express";
import { collectDefaultMetrics, register } from "prom-client";
import { env } from "./config/env";
import { tokensMatch } from "./middleware/csrf";
import { log } from "../vite";

let initialized = false;

export function registerMetrics(app: Application) {
  if (!initialized) {
    try {
      collectDefaultMetrics();
      initialized = true;
    } catch (err) {
      log(`Failed to initialize Prometheus default metrics: ${(err as Error).message}`, "warn");
      log('Metrics collection disabled. This may happen on some Node versions or platforms.', "warn");
      initialized = true; // Prevent retries
    }
  }

  app.get("/metrics", async (req: Request, res: Response) => {
    // Without METRICS_TOKEN configured the endpoint is not public at all: it
    // answers 404 like an unknown route. With the token set, the
    // x-metrics-token header is required (constant-time compare).
    if (!env.METRICS_TOKEN) {
      return res.status(404).json({ message: "Not found" });
    }
    const token = req.get("x-metrics-token");
    if (!tokensMatch(env.METRICS_TOKEN, token)) {
      return res.status(403).json({ message: "Forbidden" });
    }

    res.set("Content-Type", register.contentType);
    res.send(await register.metrics());
  });
}
