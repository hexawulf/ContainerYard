import fs from "node:fs";
import path from "node:path";
import type { Request, Response } from "express";
import { isNoindexPath } from "@shared/seo";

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

/**
 * Production fallback for every non-API GET that express.static did not serve.
 * index.html is read once: dist/public does not change while the server runs.
 */
export function createSpaFallback(distPath: string) {
  const indexFile = path.join(distPath, "index.html");
  const noindexHtml = noindexShell(fs.readFileSync(indexFile, "utf8"));

  return (req: Request, res: Response): void => {
    if (CRAWL_FILES.has(req.path)) {
      res.status(404).send("Not Found");
      return;
    }

    const status = VALID_ROUTES.has(req.path) || req.path.startsWith("/hosts/") ? 200 : 404;

    if (isNoindexPath(req.path)) {
      res.set("X-Robots-Tag", "noindex");
      res.status(status).type("html").send(noindexHtml);
      return;
    }

    res.status(status).sendFile(indexFile);
  };
}
