import type { Request, Response } from "express";
import { prisma } from "../db/client";
import { isAuthDisabled } from "./authDisabled";
import { isSessionTooOld } from "./sessionAge";
import { getFirebaseAllowedEmails, isFirebaseEnabled } from "../services/firebaseAuth";

export const MAX_SSE_STREAMS_PER_USER = 6;

const activeStreamsByUser = new Map<string, number>();

/**
 * Reserves an SSE stream slot for the given user key.
 * Returns a release callback when under the per-user limit, or null when the limit is reached.
 */
export function acquireSseStreamSlot(
  userKey: string,
  maxStreams = MAX_SSE_STREAMS_PER_USER
): (() => void) | null {
  const current = activeStreamsByUser.get(userKey) ?? 0;
  if (current >= maxStreams) {
    return null;
  }
  activeStreamsByUser.set(userKey, current + 1);
  let released = false;
  return () => {
    if (released) return;
    released = true;
    const next = (activeStreamsByUser.get(userKey) ?? 1) - 1;
    if (next <= 0) {
      activeStreamsByUser.delete(userKey);
    } else {
      activeStreamsByUser.set(userKey, next);
    }
  };
}

/**
 * True when the client disconnected before the handler got this far. "close"
 * has fired by then, so a listener registered now would never run: the slot
 * and whatever the stream starts would be held until the process ends. Check
 * it in the same tick as the listener is registered, and listen on the
 * response: a request with a body has sent its own "close" when it was read.
 */
export function isClientGone(req: Request, res: Response): boolean {
  return res.destroyed || req.socket?.destroyed === true;
}

/** Bytes a stream may queue for a client that does not keep up. */
export const MAX_SSE_BACKLOG_BYTES = 4 * 1024 * 1024;

/**
 * Writes one SSE frame. A client that stops reading is disconnected once its
 * backlog passes the limit, so it cannot grow the server's memory; an
 * EventSource reconnects by itself.
 */
export function writeSse(res: Response, frame: string): void {
  if (res.writableEnded || res.destroyed) return;
  if (res.writableLength > MAX_SSE_BACKLOG_BYTES) {
    res.destroy();
    return;
  }
  res.write(frame);
}

export function getActiveSseStreamCount(userKey: string): number {
  return activeStreamsByUser.get(userKey) ?? 0;
}

export function resetSseStreamCountsForTests(): void {
  activeStreamsByUser.clear();
}

/** A store that does not answer in this time ends the stream: nobody could be signed out otherwise. */
const SESSION_CHECK_TIMEOUT_MS = 5000;

/**
 * True while the request's session still exists in the session store. Logout
 * destroys it there, and the store expires it at maxAge, but a long-lived SSE
 * request keeps its own copy of req.session, so the store must be asked.
 */
export function sessionStillStored(req: Request, timeoutMs = SESSION_CHECK_TIMEOUT_MS): Promise<boolean> {
  const store = req.sessionStore;
  const sid = req.sessionID;
  if (!store || !sid) return Promise.resolve(false);
  return new Promise((resolve) => {
    const done = (valid: boolean) => {
      clearTimeout(timer);
      resolve(valid);
    };
    const timer = setTimeout(() => resolve(false), timeoutMs);
    try {
      store.get(sid, (err, data) => done(!err && Boolean(data) && !isSessionTooOld(data!)));
    } catch {
      done(false);
    }
  });
}

/**
 * Verifies during long-lived SSE heartbeats that the session user still exists,
 * has the same sessionVersion, and retains required role privileges.
 */
export async function isSseSessionValid(
  req: Request,
  options?: { requireRole?: "ADMIN" | "VIEWER" }
): Promise<boolean> {
  const sessionUser = req.session?.user;
  if (!sessionUser?.id) return false;
  if (sessionUser.id === "auth-disabled") return isAuthDisabled();
  if (!prisma) return false;
  try {
    // The in-memory req.session outlives logout and expiry; the store does not.
    if (!(await sessionStillStored(req))) return false;
    const dbUser = await prisma.user.findUnique({
      where: { id: sessionUser.id },
      select: { email: true, role: true, sessionVersion: true },
    });
    if (!dbUser) return false;
    const expectedVersion = sessionUser.sessionVersion ?? 0;
    if (dbUser.sessionVersion !== expectedVersion) return false;
    if (options?.requireRole === "ADMIN" && dbUser.role !== "ADMIN") return false;
    if (sessionUser.authMethod === "google") {
      if (!isFirebaseEnabled() || !getFirebaseAllowedEmails().includes(dbUser.email.toLowerCase())) {
        return false;
      }
    }
    return true;
  } catch {
    return false;
  }
}
