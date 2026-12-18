import test from "node:test";
import assert from "node:assert/strict";
import {
/* eslint-disable no-control-regex -- test fixtures contain real ESC bytes */
  parseAnsiLine,
  stripAnsi,
  severityOf,
  severityClass,
  tryParseJsonLine,
  SEVERITY_RANK,
} from "../../src/lib/ansi";

/**
 * B3/F3: log text is always escaped (segments are plain text rendered as React
 * text nodes), ANSI colour codes become classes, unknown codes are dropped.
 */

test("parseAnsiLine keeps plain text untouched", () => {
  assert.deepEqual(parseAnsiLine("hello world"), [{ text: "hello world" }]);
});

test("parseAnsiLine converts SGR color codes to classes and removes the escapes", () => {
  const segments = parseAnsiLine("\x1b[31mERROR\x1b[0m something failed");
  assert.deepEqual(segments, [
    { text: "ERROR", className: "log-error" },
    { text: " something failed" },
  ]);
  assert.equal(stripAnsi("\x1b[31mERROR\x1b[0m something failed"), "ERROR something failed");
});

test("parseAnsiLine supports bold and reset", () => {
  const segments = parseAnsiLine("\x1b[1;33mWARN\x1b[0m plain");
  assert.deepEqual(segments, [
    { text: "WARN", className: "log-warn font-semibold" },
    { text: " plain" },
  ]);
});

test("parseAnsiLine drops unknown and unsupported codes without applying classes", () => {
  // 256-color foreground, RGB, underline, invalid code: all dropped, text kept.
  const segments = parseAnsiLine("\x1b[38;5;196mred\x1b[4munder\x1b[999mbold\x1b[0m done");
  const text = segments.map((s) => s.text).join("");
  assert.equal(text, "redunderbold done");
  for (const s of segments) {
    assert.ok(!s.className || !s.className.includes("38"), `no arbitrary class: ${JSON.stringify(s)}`);
    assert.ok(!/\x1b/.test(s.text), "no escape bytes in text");
  }
});

test("parseAnsiLine drops non-SGR escape sequences (cursor movement) entirely", () => {
  const segments = parseAnsiLine("a\x1b[2Kb\x1b[1;1Hcd");
  assert.equal(segments.map((s) => s.text).join(""), "abcd");
});

test("log text is never interpreted as markup: HTML in a line stays literal text", () => {
  const evil = '<img src=x onerror="alert(1)"> \x1b[31mred\x1b[0m';
  const segments = parseAnsiLine(evil);
  const text = segments.map((s) => s.text).join("");
  assert.ok(text.includes('<img src=x onerror="alert(1)">'), "markup stays literal text");
  // No segment class may contain characters that could break out of a class attribute.
  for (const s of segments) {
    if (s.className) assert.match(s.className, /^[a-z0-9-]+( [a-z0-9-]+)*$/);
  }
});

test("severityOf detects keywords after ANSI stripping", () => {
  assert.equal(severityOf("\x1b[31mERROR\x1b[0m disk full"), "error");
  assert.equal(severityOf("2026-12-18T10:00:00Z WARN retrying"), "warn");
  assert.equal(severityOf("all good"), null);
  // Lowercase levels are the common real-world format (logrus: level=info).
  assert.equal(severityOf('level=info msg="request served" status=200'), "info");
  assert.equal(severityOf("error disk full"), "error");
  assert.equal(severityOf('{"level":"debug","msg":"json line"}'), "debug");
  assert.equal(severityClass(severityOf("ERROR x")), "log-error");
  assert.ok(SEVERITY_RANK.fatal < SEVERITY_RANK.error && SEVERITY_RANK.error < SEVERITY_RANK.warn);
});

test("tryParseJsonLine parses JSON bodies with and without docker timestamps", () => {
  assert.deepEqual(tryParseJsonLine('{"level":"info","msg":"hi"}'), { level: "info", msg: "hi" });
  assert.deepEqual(tryParseJsonLine('2026-12-18T10:00:00.123456789Z {"a":1}'), { a: 1 });
  assert.equal(tryParseJsonLine("not json at all"), null);
  assert.equal(tryParseJsonLine('{"broken": '), null);
  assert.deepEqual(tryParseJsonLine("\x1b[32m{\"ok\":true}\x1b[0m"), { ok: true });
});

test("every class the parser emits resolves to a real style (config color or index.css utility)", async () => {
  // Guards the class names themselves: a class that no stylesheet defines
  // renders nothing, silently. text-* classes must resolve through the real
  // tailwind config color tree (read as text: the config pulls in a CJS
  // plugin, so it cannot be imported from this ESM test); bare utilities
  // (log-warn ...) must exist as .name rules in client/src/index.css;
  // font-semibold is a core Tailwind utility (the only allowlisted core class).
  const { readFileSync } = await import("node:fs");
  const { fileURLToPath } = await import("node:url");
  const path = await import("node:path");
  const here = path.dirname(fileURLToPath(import.meta.url));
  const css = readFileSync(path.join(here, "../../src/index.css"), "utf8");
  const configText = readFileSync(path.join(here, "../../../tailwind.config.ts"), "utf8");
  const colorsBlock = configText.slice(configText.indexOf("colors:"));

  const emitted = new Set<string>();
  const collect = (className: string | undefined) => {
    if (!className) return;
    for (const cls of className.split(/\s+/)) emitted.add(cls);
  };
  // every SGR foreground code, plain, bold and bright
  for (let code = 30; code <= 37; code++) {
    collect(parseAnsiLine(`\x1b[${code}mx\x1b[0m`)[0]?.className);
    collect(parseAnsiLine(`\x1b[1;${code}mx\x1b[0m`)[0]?.className);
    collect(parseAnsiLine(`\x1b[${code + 60}mx\x1b[0m`)[0]?.className);
  }
  // every severity class
  for (const sev of ["fatal", "error", "warn", "info", "debug", "trace"] as const) {
    collect(severityClass(sev));
  }

  const resolveTextColor = (cls: string): boolean => {
    const parts = cls.slice("text-".length).split("-");
    if (parts.length === 1) {
      return new RegExp(String.raw`\n\s*${parts[0]}:\s*["']`).test(colorsBlock);
    }
    const [group, key] = [parts.slice(0, -1).join("-"), parts[parts.length - 1]];
    const groupMatch = colorsBlock.match(new RegExp(String.raw`${group}:\s*\{([^}]*)\}`, "s"));
    return Boolean(groupMatch && new RegExp(String.raw`\n\s*${key}:\s*["']`).test(groupMatch[1]));
  };

  const problems: string[] = [];
  for (const cls of Array.from(emitted)) {
    if (cls === "font-semibold") continue; // core Tailwind utility
    if (cls.startsWith("text-")) {
      if (!resolveTextColor(cls)) problems.push(`${cls}: no matching color in tailwind.config.ts`);
    } else if (!new RegExp(String.raw`\.${cls}\s*[,{]`).test(css)) {
      problems.push(`${cls}: no .${cls} rule in client/src/index.css`);
    }
  }
  assert.deepEqual(problems, [], `unresolvable classes: ${problems.join("; ")}`);
  assert.ok(emitted.size >= 8, "fixture must exercise the real class surface");
});
