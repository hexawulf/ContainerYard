import fs from "node:fs";
import path from "node:path";
import type { Request, Response } from "express";
import { isNoindexPath, isDemoPath, demoRouteStatus, DEMO_CANONICAL } from "@shared/seo";

/** Client routes that answer 200; anything else gets the SPA shell with a 404. */
const VALID_ROUTES = new Set(["/", "/login", "/dashboard", "/alerts", "/system", "/styleguide"]);

/** Crawl files live in dist/public; if one is missing it is a plain 404, never the SPA shell. */
const CRAWL_FILES = new Set(["/sitemap.xml", "/robots.txt", "/llms.txt"]);

const ROBOTS_NOINDEX = '<meta name="robots" content="noindex" />';
const CANONICAL_TAG = /<link rel="canonical"[^>]*>/;

/**
 * The SPA shell for a noindex route. The robots meta takes the place of the
 * landing page's canonical link: a noindex page must not name the indexable
 * landing page as its canonical, and crawlers that do not run JavaScript
 * never see the tags the client sets.
 */
export function noindexShell(html: string): string {
  if (CANONICAL_TAG.test(html)) {
    return html.replace(CANONICAL_TAG, ROBOTS_NOINDEX);
  }
  if (!html.includes("</head>")) {
    throw new Error("index.html has no </head>; cannot add the robots meta");
  }
  return html.replace("</head>", `  ${ROBOTS_NOINDEX}\n  </head>`);
}

const DEMO_TITLE = "ContainerYard demo — self-hosted Docker dashboard with made-up data";
const DEMO_DESCRIPTION =
  "Try the real ContainerYard dashboard in your browser: a demo with made-up containers, logs, events and alerts. No login, no server behind it; changes stay in this tab and reset on reload.";

function replaceContent(html: string, selector: string, content: string): string {
  const re = new RegExp(`(<${selector}[^>]*content=")[^"]*(")`);
  if (!re.test(html)) throw new Error(`index.html has no <${selector}> content tag`);
  return html.replace(re, `$1${content}$2`);
}

/**
 * The HTML the server sends for every valid /demo address, right without
 * JavaScript: its own title, description and the canonical
 * https://containeryard.org/demo (every demo page points there).
 */
export function demoShell(html: string): string {
  let out = html.replace(/<title>[^<]*<\/title>/, `<title>${DEMO_TITLE}</title>`);
  out = replaceContent(out, 'meta name="description"', DEMO_DESCRIPTION);
  out = out.replace(CANONICAL_TAG, `<link rel="canonical" href="${DEMO_CANONICAL}" />`);
  out = replaceContent(out, 'meta property="og:title"', DEMO_TITLE);
  out = replaceContent(out, 'meta property="og:description"', DEMO_DESCRIPTION);
  out = replaceContent(out, 'meta property="og:url"', DEMO_CANONICAL);
  out = replaceContent(out, 'meta name="twitter:title"', DEMO_TITLE);
  out = replaceContent(out, 'meta name="twitter:description"', DEMO_DESCRIPTION);
  return out;
}

/**
 * Production fallback for every non-API GET that express.static did not serve.
 * index.html is read once: dist/public does not change while the server runs.
 */
export function createSpaFallback(distPath: string) {
  const indexFile = path.join(distPath, "index.html");
  const noindexHtml = noindexShell(fs.readFileSync(indexFile, "utf8"));
  const demoHtml = demoShell(fs.readFileSync(indexFile, "utf8"));

  return (req: Request, res: Response): void => {
    if (CRAWL_FILES.has(req.path)) {
      res.status(404).send("Not Found");
      return;
    }

    let status: number;
    if (VALID_ROUTES.has(req.path) || req.path.startsWith("/hosts/")) {
      status = 200;
    } else if (isDemoPath(req.path)) {
      status = demoRouteStatus(req.path);
    } else {
      status = 404;
    }

    if (isDemoPath(req.path)) {
      // Every address below /demo — known pages with 200, unknown ones with
      // 404 — gets the demo shell, so the canonical always points at /demo.
      res.status(status).type("html").send(demoHtml);
      return;
    }

    if (isNoindexPath(req.path)) {
      res.set("X-Robots-Tag", "noindex");
      res.status(status).type("html").send(noindexHtml);
      return;
    }

    res.status(status).sendFile(indexFile);
  };
}
