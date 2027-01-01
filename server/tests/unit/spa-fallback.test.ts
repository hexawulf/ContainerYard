import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import type { AddressInfo } from "node:net";
import { fileURLToPath } from "node:url";
import express from "express";
import { createSpaFallback, noindexShell, demoShell } from "../../src/spaFallback";
import { DEMO_CANONICAL } from "../../../shared/seo";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const realIndexHtml = fs.readFileSync(path.resolve(__dirname, "../../../client/index.html"), "utf8");
const ROBOTS_NOINDEX = /<meta name="robots" content="noindex" \/>/;

describe("noindexShell", () => {
  test("replaces the landing-page canonical of the real index.html with the robots meta", () => {
    assert.match(realIndexHtml, /<link rel="canonical"/, "fixture: index.html has a canonical");
    const html = noindexShell(realIndexHtml);
    assert.match(html, ROBOTS_NOINDEX);
    assert.doesNotMatch(html, /<link rel="canonical"/);
    assert.equal(html.match(/<meta name="robots"/g)?.length, 1);
  });

  test("adds the robots meta before </head> when there is no canonical", () => {
    const html = noindexShell("<html><head><title>x</title></head><body></body></html>");
    assert.match(html, /<meta name="robots" content="noindex" \/>\n {2}<\/head>/);
  });

  test("refuses HTML without </head> instead of serving an unmarked page", () => {
    assert.throws(() => noindexShell("<p>no head</p>"), /no <\/head>/);
  });
});

describe("createSpaFallback", () => {
  let dir: string;
  let server: http.Server;
  let base: string;

  before(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "cy-spa-"));
    fs.writeFileSync(path.join(dir, "index.html"), realIndexHtml);
    const app = express();
    app.use(express.static(dir));
    app.get(/^\/(?!api\/).*/, createSpaFallback(dir));
    server = http.createServer(app);
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  after(async () => {
    await new Promise<void>((r) => server.close(() => r()));
    fs.rmSync(dir, { recursive: true, force: true });
  });

  async function get(p: string) {
    const res = await fetch(base + p);
    return {
      status: res.status,
      type: res.headers.get("content-type"),
      robots: res.headers.get("x-robots-tag"),
      body: await res.text(),
    };
  }

  test("every route of the client answers 200 when it is opened directly", async () => {
    const app = fs.readFileSync(path.resolve(__dirname, "../../../client/src/App.tsx"), "utf8");
    const routes = Array.from(app.matchAll(/<Route path="([^"]+)"/g), (m) => m[1].replace(/:\w+/g, "local"));
    assert.ok(routes.length >= 7, "the routes were found in App.tsx");
    for (const route of routes) assert.equal((await get(route)).status, 200, route);
  });

  for (const p of ["/login", "/styleguide"]) {
    test(`${p}: 200, noindex in the HTML and the header, no canonical`, async () => {
      const r = await get(p);
      assert.equal(r.status, 200);
      assert.match(r.type ?? "", /^text\/html/);
      assert.equal(r.robots, "noindex");
      assert.match(r.body, ROBOTS_NOINDEX);
      assert.doesNotMatch(r.body, /<link rel="canonical"/);
    });
  }

  test("/login/ (trailing slash) is still noindex, with the unknown-route 404", async () => {
    const r = await get("/login/");
    assert.equal(r.status, 404);
    assert.equal(r.robots, "noindex");
    assert.match(r.body, ROBOTS_NOINDEX);
  });

  for (const [p, status] of [
    ["/", 200],
    ["/dashboard", 200],
    ["/hosts/local", 200],
    ["/nope", 404],
  ] as const) {
    test(`${p}: ${status}, the unchanged shell with its canonical and no noindex`, async () => {
      const r = await get(p);
      assert.equal(r.status, status);
      assert.equal(r.robots, null);
      assert.doesNotMatch(r.body, /<meta name="robots"/);
      assert.match(r.body, /<link rel="canonical" href="https:\/\/containeryard\.org\/" \/>/);
    });
  }

  for (const p of ["/sitemap.xml", "/robots.txt", "/llms.txt"]) {
    test(`${p} missing from dist: a plain 404, never the SPA shell`, async () => {
      const r = await get(p);
      assert.equal(r.status, 404);
      assert.equal(r.body, "Not Found");
    });
  }
});

describe("demoShell", () => {
  test("the real index.html gets the demo title, description and canonical, and stays indexable", () => {
    const html = demoShell(realIndexHtml);
    assert.match(html, /<title>ContainerYard demo/);
    assert.match(html, /<meta name="description" content="[^"]*made-up[^"]*"/);
    assert.match(html, new RegExp(`<link rel="canonical" href="${DEMO_CANONICAL.replace(/[/.]/g, "\\$&")}" />`));
    assert.match(html, /<meta property="og:url" content="https:\/\/containeryard\.org\/demo" \/>/);
    assert.doesNotMatch(html, /<meta name="robots"/);
  });
});

describe("createSpaFallback demo routes", () => {
  let dir: string;
  let server: http.Server;
  let base: string;

  before(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "cy-spa-demo-"));
    fs.writeFileSync(path.join(dir, "index.html"), realIndexHtml);
    const app = express();
    app.use(express.static(dir));
    app.get(/^\/(?!api\/).*/, createSpaFallback(dir));
    server = http.createServer(app);
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  after(async () => {
    await new Promise<void>((r) => server.close(() => r()));
    fs.rmSync(dir, { recursive: true, force: true });
  });

  async function get(p: string) {
    const res = await fetch(base + p);
    return { status: res.status, body: await res.text() };
  }

  for (const p of ["/demo", "/demo/", "/demo/dashboard", "/demo/alerts", "/demo/system", "/demo/hosts/local/logs"]) {
    test(`${p}: 200 with the demo title and the canonical ${DEMO_CANONICAL}`, async () => {
      const r = await get(p);
      assert.equal(r.status, 200);
      assert.match(r.body, /<title>ContainerYard demo/);
      assert.match(r.body, /rel="canonical" href="https:\/\/containeryard\.org\/demo"/);
    });
  }

  for (const p of ["/demo/no-such-page", "/demo/hosts/local/other", "/demonstration", "/demoX"]) {
    test(`${p}: 404`, async () => {
      assert.equal((await get(p)).status, 404);
    });
  }

  test("an unknown /demo address answers 404 with the demo shell, not the landing shell", async () => {
    const r = await get("/demo/no-such-page");
    assert.equal(r.status, 404);
    assert.match(r.body, /<title>ContainerYard demo/);
    assert.match(r.body, /rel="canonical" href="https:\/\/containeryard\.org\/demo"/);
    assert.doesNotMatch(r.body, /rel="canonical" href="https:\/\/containeryard\.org\/"/);
  });

  test("an encoded traversal in the host segment is not a demo route", async () => {
    // raw request: fetch() would normalize %2e%2e before sending
    const rawGet = (path: string) =>
      new Promise<number>((resolve, reject) => {
        const req = http.request(
          { host: "127.0.0.1", port: (server.address() as AddressInfo).port, path, method: "GET" },
          (res) => {
            res.resume();
            resolve(res.statusCode ?? 0);
          },
        );
        req.on("error", reject);
        req.end();
      });
    assert.equal(await rawGet("/demo/hosts/..%2flocal/logs"), 404);
    assert.equal(await rawGet("/demo/hosts/%2e%2e/logs"), 404);
    assert.equal(await rawGet("/demo/hosts/local/logs"), 200);
  });
});
