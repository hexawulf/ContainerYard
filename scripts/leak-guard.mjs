// Author:      0xWulf <dev@0xwulf.dev>
// Description: Looks for things that must not be public in all files that git knows, and in dist/:
//              private network addresses, home folders, e-mail addresses of persons, keys and tokens.
//              A hit is shown with its place, never with its text.
//              CY_PRIVATE_NAMES_FILE can name a file outside the repository with one more word per
//              line (host names, for example); the words of that file are not shown either.
// Usage:       node scripts/leak-guard.mjs [folder]   (default: this repository)
// Modified:    2027-01-01
import { execFileSync } from "node:child_process";
import console from "node:console";
import fs from "node:fs";
import path from "node:path";
import process from "node:process";

const root = path.resolve(process.argv[2] ?? ".");
const CONTACT = "dev@0xwulf.dev";
/** Addresses for examples (RFC 2606) and of accounts that are not persons. */
const isHarmless = (mail) =>
  mail === CONTACT ||
  mail.startsWith("noreply@") ||
  /@users\.noreply\.github\.com$|[@.]example(\.(com|org|net|invalid))?$|\.(invalid|test|local)$/.test(mail);

const RULES = [
  ["private network address", /\b(?:192\.168|10\.77)\.\d{1,3}\.\d{1,3}\b/g],
  ["home folder", /\/home\/(?!node\b|user\b|youruser\b|runner\b)[a-z][\w-]*/g],
  [
    "e-mail address",
    /(?<![\w.%+-])[\w.%+-]{1,64}@(?:[a-z0-9-]{1,63}\.){1,8}[a-z]{2,24}\b/gi,
    (m) => !isHarmless(m.toLowerCase()),
  ],
  ["private key", /-----BEGIN [A-Z ]*PRIVATE KEY(?: BLOCK)?-----\s*(?:\\n)?[A-Za-z0-9+/=]{20}/g],
  [
    "token",
    /\b(?:gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{40,}|dckr_pat_[A-Za-z0-9_-]{20,}|AKIA[0-9A-Z]{16}|AIza[\w-]{35}|sk-ant-[\w-]{20,}|xox[abprs]-[\w-]{20,}|\d{8,10}:AA[\w-]{33})/g,
  ],
];
const names = process.env.CY_PRIVATE_NAMES_FILE
  ? fs
      .readFileSync(process.env.CY_PRIVATE_NAMES_FILE, "utf8")
      .split("\n")
      .map((l) => l.trim())
      .filter(Boolean)
  : [];
for (const name of names)
  RULES.push(["private name", new RegExp(`(?<![\\w-])${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\w-])`, "gi")]);

const walk = (dir) =>
  fs.existsSync(dir)
    ? fs
        .readdirSync(dir, { recursive: true, withFileTypes: true })
        .filter((e) => e.isFile())
        .map((e) => path.join(e.parentPath, e.name))
    : [];
const tracked = execFileSync("git", ["ls-files", "-z"], { cwd: root, encoding: "utf8", maxBuffer: 1e8 })
  .split("\0")
  .filter(Boolean)
  .map((f) => path.join(root, f));
const files = [...tracked, ...walk(path.join(root, "dist"))].filter((f) => fs.existsSync(f) && fs.statSync(f).isFile());

let hits = 0;
let read = 0;
for (const file of files) {
  const text = fs.readFileSync(file);
  if (text.subarray(0, 8000).includes(0)) continue; // a picture or a font
  read++;
  const content = text.toString("utf8");
  for (const [what, pattern, counts = () => true] of RULES) {
    for (const match of content.matchAll(pattern)) {
      if (!counts(match[0])) continue;
      hits++;
      console.error(`${path.relative(root, file)}:${content.slice(0, match.index).split("\n").length}: ${what}`);
    }
  }
}
if (read === 0) throw new Error("no file was read");
console.log(`Leak guard: ${hits} found in ${read} files (${names.length} private names)`);
process.exitCode = hits > 0 ? 1 : 0;
