import { rateLimit } from "express-rate-limit";
import { rateLimitUserKey } from "./rateLimitKey";

/** Rows of one kind a user may keep: as many as the list shows. */
export const MAX_ROWS_PER_USER = 500;

/** For the small per-user lists (bookmarks, saved searches), which any VIEWER can write to. */
export const userWriteLimiter = rateLimit({
  windowMs: 60 * 1000,
  keyGenerator: rateLimitUserKey,
  max: 30,
  standardHeaders: "draft-7",
  legacyHeaders: false,
  message: { error: "Too many entries at once. Please wait a minute." },
});
