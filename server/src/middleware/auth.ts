import type { NextFunction, Request, Response } from "express";
import { rateLimit } from "express-rate-limit";
import type { Role } from "@prisma/client";
import { prisma } from "../db/client";
import { env } from "../config/env";
import { TtlCache } from "../lib/ttlCache";
import { getFirebaseAllowedEmails, isFirebaseEnabled } from "../services/firebaseAuth";
import { isSessionTooOld } from "../lib/sessionAge";
import { isAuthDisabled } from "../lib/authDisabled";
import { rateLimitKey, rateLimitNetworkKey, rateLimitUserKey } from "../lib/rateLimitKey";

const USER_SESSION_CACHE_TTL_MS = 2_000;
const userSessionCache = new TtlCache({
  ttlMs: USER_SESSION_CACHE_TTL_MS,
  staleMs: USER_SESSION_CACHE_TTL_MS,
  maxEntries: 1000,
});

export function invalidateUserSessionCache(userId?: string): void {
  userSessionCache.invalidate(userId ? `user:${userId}` : "user:");
}

// Server auth is only ever disabled by AUTH_DISABLED, never in production
// (see lib/authDisabled.ts; env.ts enforces the production refusal at startup).
const AUTH_DISABLED = isAuthDisabled();

// Requests per account, or per client address without a login, in 15 minutes. A logged-in dashboard polls stats and
// summaries for every host (~80 requests/minute with four hosts), so signed-in
// sessions get a higher ceiling; anonymous traffic keeps the strict one. Each
// kind has its own counter, so polling never uses up the anonymous allowance.
const GLOBAL_LIMIT_ANONYMOUS = 1000;
const GLOBAL_LIMIT_AUTHENTICATED = 10000;

function globalRequestLimit(req: Request): number {
  return req.session?.user?.id ? GLOBAL_LIMIT_AUTHENTICATED : GLOBAL_LIMIT_ANONYMOUS;
}

// Must be mounted after the session middleware so req.session is populated.
export const globalRateLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  keyGenerator: rateLimitUserKey,
  max: (req) => globalRequestLimit(req as Request),
  standardHeaders: "draft-7",
  legacyHeaders: false,
});

export const loginRateLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  keyGenerator: rateLimitKey,
  // The library only looks for its own helper in the source of the key function.
  // rateLimitKey counts an IPv6 address by its /64 network, so the check is off here.
  validate: { keyGeneratorIpFallback: false },
  max: 10,
  standardHeaders: "draft-7",
  legacyHeaders: false,
  message: { message: "Too many login attempts. Please try again later." },
});

/**
 * One subscriber can hold a whole IPv6 /48, that is 65,536 of the /64 networks
 * the limiter above counts, so such a block has a limit of its own.
 */
export const loginNetworkRateLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  keyGenerator: (req) => rateLimitNetworkKey(req) ?? "none",
  skip: (req) => rateLimitNetworkKey(req) === null,
  max: 50,
  standardHeaders: false,
  legacyHeaders: false,
  message: { message: "Too many login attempts. Please try again later." },
});

/**
 * A CSRF request without a session stores a new one. Counted per IPv4 address or
 * IPv6 /48, so one network cannot fill Redis and push out the sessions of others.
 */
export const newSessionRateLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  keyGenerator: (req) => rateLimitNetworkKey(req) ?? rateLimitKey(req),
  skip: (req) => Boolean((req as Request).session?.csrfToken),
  max: 300,
  standardHeaders: false,
  legacyHeaders: false,
  message: { message: "Too many new sessions. Please try again later." },
});

export const passwordChangeRateLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  keyGenerator: rateLimitUserKey,
  max: 10,
  standardHeaders: "draft-7",
  legacyHeaders: false,
  message: { message: "Too many password change attempts. Please try again later." },
});

async function destroyRevokedSession(req: Request, res: Response): Promise<void> {
  await new Promise<void>((resolve) => {
    if (!req.session?.destroy) {
      resolve();
      return;
    }
    req.session.destroy(() => resolve());
  });
  clearSessionCookie(res);
}

/** With the attributes it was set with: a browser ignores the removal of a __Secure- cookie without Secure. */
export function clearSessionCookie(res: Response): void {
  res.clearCookie(env.COOKIE_NAME, {
    domain: env.COOKIE_DOMAIN,
    path: "/",
    httpOnly: true,
    secure: true,
    sameSite: env.COOKIE_SAMESITE,
  });
}

export async function verifySessionUser(req: Request, res: Response): Promise<boolean> {
  // requireAuth is mounted on several routers and again on single routes, so
  // one request passes through here up to six times. The database check is
  // done once per request; later passes reuse its result.
  if (res.locals.sessionVerified === true && req.session?.user?.id) {
    return true;
  }

  if (AUTH_DISABLED) {
    if (!req.session.user) {
      req.session.user = {
        id: "auth-disabled",
        email: env.ADMIN_EMAIL,
        role: "ADMIN",
        sessionVersion: 0,
      };
    }
    res.locals.user = req.session.user;
    res.locals.sessionVerified = true;
    return true;
  }

  const sessionUser = req.session?.user;
  if (!sessionUser?.id) {
    res.status(401).json({ message: "Authentication required" });
    return false;
  }

  if (isSessionTooOld(req.session)) {
    await destroyRevokedSession(req, res);
    res.status(401).json({ message: "Authentication required" });
    return false;
  }
  if (!req.session.loginAt) {
    // Saved at once: a stream would write it back when it ends, also after the sign-out.
    req.session.loginAt = Date.now();
    await new Promise<void>((resolve, reject) => {
      if (!req.session.save) return resolve();
      req.session.save((error) => (error ? reject(error) : resolve()));
    });
  }

  if (!prisma) {
    res.status(503).json({ message: "Authentication service temporarily unavailable" });
    return false;
  }

  const dbUser = await userSessionCache.get(`user:${sessionUser.id}`, () =>
    prisma!.user.findUnique({
      where: { id: sessionUser.id },
      select: { id: true, email: true, role: true, sessionVersion: true },
    }),
  );

  if (!dbUser || (sessionUser.sessionVersion ?? 0) !== dbUser.sessionVersion) {
    await destroyRevokedSession(req, res);
    res.status(401).json({ message: "Authentication required" });
    return false;
  }

  // Re-check Google allowlist and enabled status on every request (PD-18 equivalent).
  if (sessionUser.authMethod === "google") {
    const allowed = getFirebaseAllowedEmails();
    if (!isFirebaseEnabled() || !allowed.includes(dbUser.email.toLowerCase())) {
      await destroyRevokedSession(req, res);
      res.status(401).json({ message: "Authentication required" });
      return false;
    }
  }

  // Refresh role and email from the database so demotions/updates apply immediately.
  req.session.user = {
    id: dbUser.id,
    email: dbUser.email,
    role: dbUser.role,
    sessionVersion: dbUser.sessionVersion,
    ...(sessionUser.authMethod ? { authMethod: sessionUser.authMethod } : {}),
  };
  res.locals.user = req.session.user;
  res.locals.sessionVerified = true;
  return true;
}

export async function requireAuth(req: Request, res: Response, next: NextFunction) {
  try {
    const ok = await verifySessionUser(req, res);
    if (!ok) return;
    return next();
  } catch (error) {
    return next(error);
  }
}

export function requireRole(...roles: Role[]) {
  return async (req: Request, res: Response, next: NextFunction) => {
    try {
      const ok = await verifySessionUser(req, res);
      if (!ok) return;

      if (!roles.includes(req.session.user!.role)) {
        return res.status(403).json({ message: "Insufficient permissions" });
      }

      return next();
    } catch (error) {
      return next(error);
    }
  };
}

export function attachUserToResponse(req: Request, res: Response, next: NextFunction) {
  if (req.session?.user) {
    res.locals.user = req.session.user;
  }
  next();
}
