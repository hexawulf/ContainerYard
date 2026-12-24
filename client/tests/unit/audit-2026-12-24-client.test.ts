/** Findings of the audit of 2026-12-24 in the browser code. */
import test from "node:test";
import assert from "node:assert/strict";
import * as ansi from "../../src/lib/ansi";

test("WEB-002: a line of unfinished escape sequences costs no time", () => {
  const started = performance.now();
  ansi.severityOf("\x1b]".repeat(65_536));
  assert.ok(performance.now() - started < 500, `${Math.round(performance.now() - started)} ms`);
});

test("WEB-002: titles and links in a line are still removed", () => {
  assert.equal(ansi.stripAnsi("a\x1b]0;title\x07b\x1b]8;;https://example.invalid\x1b\\c"), "abc");
  assert.equal(ansi.stripAnsi("\x1b[31mred\x1b[0m"), "red");
});

test("WEB-002: a very long line is cut, with a note", () => {
  const text = ansi.stripAnsi("x".repeat(100_000));
  assert.ok(text.length < 17_000);
  assert.match(text, /line cut, 100000 characters/);
});

test("INJECTION-008: a deeply nested line is not laid out", () => {
  const deep = ansi.tryParseJsonLine(`${"[".repeat(7000)}${"]".repeat(7000)}`);
  assert.ok(deep);
  assert.match(ansi.prettyJson(deep), /nested too deeply/);
  assert.equal(ansi.prettyJson({ a: [1] }), JSON.stringify({ a: [1] }, null, 2));
  assert.ok(ansi.prettyJson(Array.from({ length: 50_000 }, () => 1)).length < 70_000);
});
