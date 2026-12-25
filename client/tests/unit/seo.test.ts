import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { applyRouteSeo, canonicalHref, isNoindexPath, type SeoDocument } from "../../src/lib/seo";

type Node = { tag: string; attrs: Record<string, string>; removed?: boolean };

function fakeDoc(initial: Node[] = []) {
  const nodes = initial.slice();
  const match = (n: Node, selector: string) =>
    !n.removed &&
    ((selector === 'link[rel="canonical"]' && n.tag === "link" && n.attrs.rel === "canonical") ||
      (selector === 'meta[name="robots"]' && n.tag === "meta" && n.attrs.name === "robots"));
  const wrap = (n: Node) => ({
    setAttribute: (k: string, v: string) => void (n.attrs[k] = v),
    remove: () => void (n.removed = true),
  });
  const doc: SeoDocument = {
    head: { appendChild: (el) => nodes.push(el as Node) },
    querySelector: (s) => {
      const n = nodes.find((x) => match(x, s));
      return n ? wrap(n) : null;
    },
    createElement: (tag) => {
      const n: Node = { tag, attrs: {} };
      return Object.assign(wrap(n), { __node: n });
    },
  };
  // appendChild receives the wrapper from createElement; unwrap it
  const origAppend = doc.head.appendChild;
  doc.head.appendChild = (el) => origAppend((el as { __node?: Node }).__node ?? el);
  return { doc, nodes };
}

test("isNoindexPath flags login and styleguide only", () => {
  assert.equal(isNoindexPath("/login"), true);
  assert.equal(isNoindexPath("/login/"), true);
  assert.equal(isNoindexPath("/styleguide"), true);
  assert.equal(isNoindexPath("/"), false);
  assert.equal(isNoindexPath("/dashboard"), false);
});

test("canonicalHref is the official host + pathname", () => {
  assert.equal(canonicalHref("/login"), "https://containeryard.org/login");
  assert.equal(canonicalHref("/hosts/a/logs"), "https://containeryard.org/hosts/a/logs");
});

test("canonicalHref names /demo for every demo page", () => {
  assert.equal(canonicalHref("/demo"), "https://containeryard.org/demo");
  assert.equal(canonicalHref("/demo/alerts"), "https://containeryard.org/demo");
});

test("canonicalHref uses the same host as the static canonical in index.html", () => {
  const html = readFileSync(new URL("../../index.html", import.meta.url), "utf8");
  assert.ok(html.includes(`<link rel="canonical" href="${canonicalHref("/")}" />`));
});

test("applyRouteSeo updates the canonical and adds noindex on /login", () => {
  const { doc, nodes } = fakeDoc([{ tag: "link", attrs: { rel: "canonical", href: "https://containeryard.org/" } }]);
  applyRouteSeo(doc, "/login");
  assert.equal(nodes[0].attrs.href, "https://containeryard.org/login");
  const robots = nodes.find((n) => n.tag === "meta" && n.attrs.name === "robots");
  assert.equal(robots?.attrs.content, "noindex");
});

test("applyRouteSeo removes noindex again on an indexable route", () => {
  const { doc, nodes } = fakeDoc([{ tag: "meta", attrs: { name: "robots", content: "noindex" } }]);
  applyRouteSeo(doc, "/");
  assert.equal(nodes.find((n) => n.tag === "meta")?.removed, true);
  const canonical = nodes.find((n) => n.tag === "link");
  assert.equal(canonical?.attrs.href, "https://containeryard.org/");
});
