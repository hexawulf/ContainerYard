/**
 * Routes that must not appear in search results. The server marks them
 * noindex in the HTML it sends (for crawlers that do not run JavaScript) and
 * the client keeps the robots meta right on in-app navigation.
 */
export const NOINDEX_PATHS: ReadonlySet<string> = new Set(["/login", "/styleguide"]);

/** True for a noindex route, with or without a trailing slash. */
export function isNoindexPath(pathname: string): boolean {
  const normalized = pathname.length > 1 ? pathname.replace(/\/+$/, "") : pathname;
  return NOINDEX_PATHS.has(normalized);
}
