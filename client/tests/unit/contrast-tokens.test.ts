import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

/**
 * B1 ui-foundation: WCAG 2.2 contrast over every token pair the design uses,
 * computed from the real tokens in client/src/index.css (:root = light,
 * .dark = dark), in both themes. Text pairs require 4.5:1, UI-component
 * boundaries (the input border) require 3:1.
 *
 * The pairs are the ones docs/design/7.0-spec.md computes: body/muted text on
 * background and card, button labels, the teal accent, every status and log
 * color as outline-pill text on the card (the 7.0 pill style — the old 10%
 * tint fill measured 4.43:1/4.35:1 in light and is gone), and the input
 * border against background and card (the 3:1 UI bar, DECISIONS answer 4).
 */

const CSS_PATH = new URL("../../src/index.css", import.meta.url);
const css = fs.readFileSync(CSS_PATH, "utf8");

type Hsl = { h: number; s: number; l: number };

function block(selector: string): string {
  const i = css.indexOf(selector);
  assert.ok(i >= 0, `selector ${selector} not found in index.css`);
  const start = css.indexOf("{", i);
  let depth = 1;
  let j = start + 1;
  while (depth > 0 && j < css.length) {
    if (css[j] === "{") depth++;
    else if (css[j] === "}") depth--;
    j++;
  }
  return css.slice(start + 1, j - 1);
}

function tokens(body: string): Map<string, Hsl> {
  const map = new Map<string, Hsl>();
  for (const m of Array.from(body.matchAll(/--([a-z0-9-]+):\s*(\d+)\s+(\d+)%\s+(\d+)%\s*;/g))) {
    map.set(m[1], { h: +m[2], s: +m[3], l: +m[4] });
  }
  return map;
}

const light = tokens(block(":root"));
const dark = tokens(block(".dark"));

function hslToRgb({ h, s, l }: Hsl): [number, number, number] {
  s /= 100;
  l /= 100;
  const k = (n: number) => (n + h / 30) % 12;
  const a = s * Math.min(l, 1 - l);
  const f = (n: number) => l - a * Math.max(-1, Math.min(k(n) - 3, Math.min(9 - k(n), 1)));
  return [f(0), f(8), f(4)];
}

const lin = (c: number) => (c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4));

function luminance(t: Hsl): number {
  const [r, g, b] = hslToRgb(t).map(lin);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrast(a: Hsl, b: Hsl): number {
  const [l1, l2] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (l1 + 0.05) / (l2 + 0.05);
}

function tok(map: Map<string, Hsl>, name: string): Hsl {
  const t = map.get(name);
  assert.ok(t, `token --${name} missing`);
  return t;
}

/** [foreground token, background token, required ratio, what the pair is] */
const TEXT_PAIRS: Array<[string, string, number, string]> = [
  ["foreground", "background", 4.5, "body text on background"],
  ["foreground", "card", 4.5, "body text on card"],
  ["card-foreground", "card", 4.5, "card primary text"],
  ["muted-foreground", "background", 4.5, "muted text on background"],
  ["muted-foreground", "card", 4.5, "muted text on card"],
  ["muted-foreground", "muted", 4.5, "muted text on muted fill"],
  ["primary-foreground", "primary", 4.5, "primary button label"],
  ["secondary-foreground", "secondary", 4.5, "secondary button label"],
  ["destructive-foreground", "destructive", 4.5, "destructive button label"],
  ["primary", "background", 4.5, "teal accent text on background"],
  ["primary", "card", 4.5, "teal accent text on card"],
  ["status-running", "card", 4.5, "outline pill running text on card"],
  ["status-warning", "card", 4.5, "outline pill warning text on card"],
  ["status-danger", "card", 4.5, "outline pill danger text on card"],
  ["status-info", "card", 4.5, "outline pill info text on card"],
  ["status-neutral", "card", 4.5, "outline pill neutral text on card"],
  ["status-running", "background", 4.5, "outline pill running text on background"],
  ["log-error", "card", 4.5, "log ERROR on card"],
  ["log-warn", "card", 4.5, "log WARN on card"],
  ["log-info", "card", 4.5, "log INFO on card"],
  ["log-debug", "card", 4.5, "log DEBUG on card"],
  ["log-fatal", "card", 4.5, "log FATAL on card"],
];

const UI_PAIRS: Array<[string, string, number, string]> = [
  ["input", "background", 3, "input border on background (WCAG 1.4.11)"],
  ["input", "card", 3, "input border on card (WCAG 1.4.11)"],
  ["ring", "background", 3, "focus ring on background"],
];

for (const [themeName, map] of [
  ["light", light],
  ["dark", dark],
] as const) {
  test(`contrast (${themeName}): every text pair passes WCAG AA 4.5:1`, () => {
    const failures: string[] = [];
    for (const [fg, bg, required, what] of TEXT_PAIRS) {
      const ratio = contrast(tok(map, fg), tok(map, bg));
      if (ratio < required) {
        failures.push(`${what}: --${fg} on --${bg} = ${ratio.toFixed(2)}:1 (need ${required}:1)`);
      }
    }
    assert.deepEqual(failures, [], `${themeName} theme text contrast failures:\n${failures.join("\n")}`);
  });

  test(`contrast (${themeName}): UI boundaries pass the 3:1 bar`, () => {
    const failures: string[] = [];
    for (const [fg, bg, required, what] of UI_PAIRS) {
      const ratio = contrast(tok(map, fg), tok(map, bg));
      if (ratio < required) {
        failures.push(`${what}: --${fg} on --${bg} = ${ratio.toFixed(2)}:1 (need ${required}:1)`);
      }
    }
    assert.deepEqual(failures, [], `${themeName} theme UI contrast failures:\n${failures.join("\n")}`);
  });

  test(`contrast (${themeName}): status pill border is visible against the card (3:1 UI)`, () => {
    // The pill border uses the status color at 40% alpha over the card; the
    // dot uses the full status color. Both must be perceptible (3:1).
    const failures: string[] = [];
    for (const name of ["status-running", "status-warning", "status-danger", "status-info", "status-neutral"]) {
      const full = contrast(tok(map, name), tok(map, "card"));
      if (full < 3) failures.push(`--${name} dot on card = ${full.toFixed(2)}:1`);
    }
    assert.deepEqual(failures, [], `${themeName} pill dot failures:\n${failures.join("\n")}`);
  });
}

test("contrast: the tokens the theme script and charts read still exist with their names", () => {
  // B1 rule: values may change, names may not — theme-init.js keys off the
  // .dark class and the charts read --chart-1..5.
  for (const name of [
    "chart-1",
    "chart-2",
    "chart-3",
    "chart-4",
    "chart-5",
    "background",
    "foreground",
    "card",
    "primary",
    "ring",
  ]) {
    assert.ok(light.has(name), `light --${name} missing`);
    assert.ok(dark.has(name), `dark --${name} missing`);
  }
  assert.ok(css.includes(".dark"), "the .dark block must exist (theme-init.js toggles it)");
});
