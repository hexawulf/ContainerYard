import express, { type Express, type RequestHandler } from "express";
import { attachUserToResponse, globalRateLimiter } from "./auth";
import { verifyCsrf } from "./csrf";

/** The largest real body is a clean-up of 100 images, about 8 KB. */
const MAX_BODY = "64kb";

/**
 * Everything a request passes before it reaches a router. The order matters:
 * a body is parsed last, so a request that is over its limit or has no CSRF
 * token costs no parsing. Compressed bodies are refused (415): the client never
 * sends one, and a small one can unpack to a thousand times its size.
 */
export function applyRequestPipeline(app: Express, session: RequestHandler): void {
  // Container details and logs belong to one signed-in user: neither a CDN nor
  // the browser may keep them. The event streams set their own value.
  app.use("/api", (_req, res, next) => {
    res.setHeader("Cache-Control", "private, no-store");
    next();
  });
  app.use(session);
  // After the session: signed-in users get the higher dashboard ceiling.
  app.use(globalRateLimiter);
  app.use(attachUserToResponse);
  // CSRF: every mutating /api request must carry the session's x-csrf-token.
  app.use("/api", verifyCsrf);
  app.use("/api", express.json({ limit: MAX_BODY, inflate: false }));
}
