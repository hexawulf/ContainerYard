import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

// client/public/llms.txt is copied into dist/public and served by express.static.
const llms = readFileSync(new URL("../../public/llms.txt", import.meta.url), "utf8");

test("llms.txt starts with the app name and a one-line summary", () => {
  assert.ok(llms.startsWith("# ContainerYard\n\n> "));
  assert.doesNotMatch(llms, /<html/i);
});

test("llms.txt links only absolute https URLs, including the live site", () => {
  assert.ok(llms.includes("](https://containeryard.org/)"));
  assert.doesNotMatch(llms, /\]\((?!https:\/\/)/);
});
