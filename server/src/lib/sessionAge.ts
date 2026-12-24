import type { SessionData } from "express-session";

/**
 * A login lasts this long, however much it is used. The session store renews
 * its own expiry with every request, so without the login time a copied cookie
 * would work for ever.
 */
export const LOGIN_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;

/** Sessions from before the login time was stored have none; they get one on their next request. */
export function isSessionTooOld(session: Pick<SessionData, "loginAt">, now = Date.now()): boolean {
  return session.loginAt !== undefined && now - session.loginAt >= LOGIN_MAX_AGE_MS;
}
