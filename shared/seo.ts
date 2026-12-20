/**
 * Routes that must not appear in search results. The server marks them
 * noindex in the HTML it sends (for crawlers that do not run JavaScript) and
 * the client keeps the robots meta right on in-app navigation.
 */
const NOINDEX_PATHS: ReadonlySet<string> = new Set(["/login", "/styleguide"]);

/** True for a noindex route, with or without a trailing slash. */
export function isNoindexPath(pathname: string): boolean {
  const normalized = pathname.length > 1 ? pathname.replace(/\/+$/, "") : pathname;
  return NOINDEX_PATHS.has(normalized);
}

/** Base path of the public demo. */
const DEMO_BASE = "/demo";

/** Canonical address of the demo: every page below /demo points here. */
export const DEMO_CANONICAL = "https://containeryard.org/demo";

/** True for /demo and everything below it (with or without trailing slash). */
export function isDemoPath(pathname: string): boolean {
  const normalized = pathname.length > 1 ? pathname.replace(/\/+$/, "") : pathname;
  return normalized === DEMO_BASE || normalized.startsWith(DEMO_BASE + "/");
}

/**
 * HTTP status the server answers for an address inside the demo: 200 for the
 * demo pages themselves, 404 for anything unknown below /demo/.
 */
export function demoRouteStatus(pathname: string): 200 | 404 {
  const normalized = pathname.length > 1 ? pathname.replace(/\/+$/, "") : pathname;
  if (normalized === DEMO_BASE) return 200;
  if (["/demo/dashboard", "/demo/alerts", "/demo/system"].includes(normalized)) return 200;
  if (/^\/demo\/hosts\/[A-Za-z0-9][A-Za-z0-9_.-]*\/logs$/.test(normalized)) return 200;
  return 404;
}
