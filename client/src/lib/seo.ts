/**
 * Per-route SEO tags for the SPA shell. Every route is served the same
 * index.html, so the canonical link and robots meta must be updated on route
 * change; otherwise Google sees the landing-page canonical on every URL.
 * The server already sends noindex routes marked (server/src/spaFallback.ts);
 * this keeps the tags right when the user navigates inside the app.
 */
import { isNoindexPath, isDemoPath, DEMO_CANONICAL, SITE_ORIGIN } from "@shared/seo";

export { isNoindexPath };

export function canonicalHref(pathname: string): string {
  // Every demo page names /demo as its canonical address, so there is one
  // good search result instead of five.
  if (isDemoPath(pathname)) return DEMO_CANONICAL;
  return SITE_ORIGIN + pathname;
}

/** Minimal DOM surface used by applyRouteSeo (lets unit tests run without a browser). */
export interface SeoDocument {
  head: { appendChild(el: unknown): unknown };
  querySelector(selector: string): { setAttribute(name: string, value: string): void; remove(): void } | null;
  createElement(tag: string): { setAttribute(name: string, value: string): void };
}

export function applyRouteSeo(doc: SeoDocument, pathname: string): void {
  let canonical = doc.querySelector('link[rel="canonical"]');
  if (!canonical) {
    const el = doc.createElement("link");
    el.setAttribute("rel", "canonical");
    doc.head.appendChild(el);
    canonical = doc.querySelector('link[rel="canonical"]');
  }
  canonical?.setAttribute("href", canonicalHref(pathname));

  const robots = doc.querySelector('meta[name="robots"]');
  if (isNoindexPath(pathname)) {
    if (robots) {
      robots.setAttribute("content", "noindex");
    } else {
      const el = doc.createElement("meta");
      el.setAttribute("name", "robots");
      el.setAttribute("content", "noindex");
      doc.head.appendChild(el);
    }
  } else if (robots) {
    robots.remove();
  }
}
