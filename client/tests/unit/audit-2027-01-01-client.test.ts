/** Findings of the audit of 2027-01-01 in the web client. */
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import {
  createLogReader,
  parseAnsiLine,
  severityOf,
  stripAnsi,
  tryParseJsonLine,
  type LogLine,
} from "../../src/lib/ansi";
import { forgetGoogleUser } from "../../src/lib/forgetGoogleUser";
import { appendLogLines, createLogBatcher } from "../../src/lib/logBuffer";
import { endSession, forgetAccount, queryClient } from "../../src/lib/queryClient";
import { json, stubFetch } from "./_fetchStub";

test("WEB-002: a new line in a full log reads one line, not the whole buffer", () => {
  let reads = 0;
  const read = createLogReader((raw): LogLine => (reads++, { raw, severity: severityOf(raw), isJson: false }));
  let lines = Array.from({ length: 5000 }, (_, i) => `line ${i} ERROR`);
  assert.equal(read(lines)[7].severity, "error");
  assert.equal(reads, 5000);
  lines = appendLogLines(lines, ["INFO one more"]);
  const out = read(lines);
  assert.equal(reads, 5001);
  assert.deepEqual([out.length, out[0].raw, out[4999].severity], [5000, "line 1 ERROR", "info"]);
  read(lines.slice(-1));
  read(lines);
  assert.equal(reads, 5001 + 4999, "what left the page is forgotten");
});

test("WEB-002: a full buffer of coloured lines is read in a moment", () => {
  const coloured = (i: number) => `${i} ${"\x1b[31mx\x1b[0m".repeat(1600)}`;
  const lines = appendLogLines(
    [],
    Array.from({ length: 5000 }, (_, i) => coloured(i)),
  );
  // The best of three: other tests run at the same time.
  const took = Math.min(
    ...[1, 2, 3].map(() => {
      const start = performance.now();
      createLogReader()(lines);
      return performance.now() - start;
    }),
  );
  assert.ok(took < 1000, `${Math.round(took)} ms`);
});

test("WEB-002: the buffer has a limit in characters and keeps the newest lines", () => {
  const lines = appendLogLines(
    ["old"],
    Array.from({ length: 1000 }, (_, i) => `${i}${"x".repeat(16_000)}`),
  );
  assert.ok(lines.join("").length <= 8_000_000);
  assert.match(lines[lines.length - 1], /^999x/);
  assert.match(lines[0], /^50\dx/);
  assert.deepEqual(appendLogLines(["a"], ["y".repeat(20)], 10, 5), ["y".repeat(20)], "the newest line stays");
  assert.deepEqual(appendLogLines(["a", "b"], ["c"], 2), ["b", "c"]);
  // A hidden tab draws no frames.
  let batch: string[] = [];
  const batcher = createLogBatcher(
    (b) => (batch = b),
    () => 1,
    () => {},
  );
  for (let i = 0; i < 2000; i++) batcher.push(`${i}${"x".repeat(16_000)}`);
  batcher.flush();
  assert.ok(batch.join("").length <= 16_000_000);
  assert.match(batch[batch.length - 1], /^1999x/);
});

test("WEB-002: one line has a limited number of coloured pieces, and no text is lost", () => {
  const line = "\x1b[31ma\x1b[32mb".repeat(1000);
  const parts = parseAnsiLine(line);
  assert.ok(parts.length <= 501, `${parts.length}`);
  assert.equal(parts.map((p) => p.text).join(""), "ab".repeat(1000));
  assert.equal(stripAnsi(line), "ab".repeat(1000));
  assert.deepEqual(tryParseJsonLine('2027-01-01T00:00:00Z \x1b[32m{"a":1}\x1b[0m'), { a: 1 });
});

const cached = () => {
  queryClient.setQueryData(["/api/auth/me"], { user: { id: "old" } });
  queryClient.setQueryData(["/api/auth/config"], { firebase: null });
  for (const key of ["/api/hosts", "/api/alerts/channels", "/api/log-bookmarks"])
    queryClient.setQueryData([key], ["secret"]);
};
const kept = () =>
  queryClient
    .getQueryCache()
    .getAll()
    .map((q) => String(q.queryKey[0]))
    .sort();

const logout = (status: number) => (url: string) =>
  url.endsWith("/csrf") ? json(200, { csrfToken: "t" }) : json(status, {});

test("WEB-003: logging out clears everything, also when the session was already over", async (t) => {
  for (const status of [200, 401]) {
    cached();
    stubFetch(t, logout(status));
    await endSession();
    assert.deepEqual(kept(), ["/api/auth/config", "/api/auth/me"], `status ${status}`);
    assert.equal(queryClient.getQueryData(["/api/auth/me"]), null);
  }
});

test("WEB-003: when the server does not answer, the user hears that the session may go on", async (t) => {
  cached();
  stubFetch(t, logout(503));
  await assert.rejects(endSession());
  assert.deepEqual(queryClient.getQueryData(["/api/auth/me"]), { user: { id: "old" } });
  const button = fs.readFileSync(new URL("../../src/components/header/LogoutButton.tsx", import.meta.url), "utf8");
  assert.match(button, /Could not log out/);
});

test("WEB-003: a sign-in starts without the answers of the last user", () => {
  cached();
  forgetAccount();
  assert.deepEqual(kept(), ["/api/auth/config", "/api/auth/me"]);
  const login = fs.readFileSync(new URL("../../src/pages/Login.tsx", import.meta.url), "utf8");
  assert.match(login, /const completeLogin = async [^\n]+\n\s+forgetAccount\(\);/);
});

test("WEB-001: the Google user is never stored, and one from an older version is removed", () => {
  const names: string[] = [];
  forgetGoogleUser({ deleteDatabase: (name: string) => void names.push(name) } as unknown as IDBFactory);
  assert.deepEqual(names, ["firebaseLocalStorageDb"]);
  forgetGoogleUser({
    deleteDatabase: () => {
      throw new Error("blocked");
    },
  } as unknown as IDBFactory);
  forgetGoogleUser(undefined);
  const source = (path: string) => fs.readFileSync(new URL(`../../src/${path}`, import.meta.url), "utf8");
  assert.match(source("lib/firebase.ts"), /persistence: inMemoryPersistence/);
  assert.match(source("lib/firebase.ts"), /finally \{\s+await signOut\(auth\)/);
  assert.doesNotMatch(source("lib/firebase.ts"), /getAuth|browserLocalPersistence|indexedDB/);
  assert.match(source("main.tsx"), /forgetGoogleUser\(\)/);
});
