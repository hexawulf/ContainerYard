import "./_testEnv";
import test from "node:test";
import assert from "node:assert/strict";

/**
 * B0: log() must have levels. "warn" and "error" go to stderr, info to
 * stdout, errors keep their stack trace, and URL credentials never reach
 * a log line. These tests capture console.* to prove the routing.
 */

interface Captured {
  stdout: string[];
  stderr: string[];
}

function captureConsole(fn: () => void | Promise<void>): Promise<Captured> {
  const captured: Captured = { stdout: [], stderr: [] };
  const origLog = console.log;
  const origWarn = console.warn;
  const origError = console.error;
  console.log = (...args: unknown[]) => captured.stdout.push(args.map(String).join(" "));
  console.warn = (...args: unknown[]) => captured.stderr.push(args.map(String).join(" "));
  console.error = (...args: unknown[]) => captured.stderr.push(args.map(String).join(" "));
  const restore = () => {
    console.log = origLog;
    console.warn = origWarn;
    console.error = origError;
  };
  try {
    const result = fn();
    if (result instanceof Promise) {
      return result.then(
        () => {
          restore();
          return captured;
        },
        (err) => {
          restore();
          throw err;
        },
      );
    }
    restore();
    return Promise.resolve(captured);
  } catch (err) {
    restore();
    return Promise.reject(err);
  }
}

test("log() routes info to stdout, warn and error to stderr", async () => {
  const { log } = await import("../../vite");
  const captured = await captureConsole(() => {
    log("an info message");
    log("a warning message", "warn");
    log("an error message", "error");
  });
  assert.equal(captured.stdout.length, 1, `info must go to stdout, got stdout=${JSON.stringify(captured.stdout)}`);
  assert.ok(captured.stdout[0].includes("an info message"));
  assert.equal(
    captured.stderr.length,
    2,
    `warn and error must go to stderr, got stderr=${JSON.stringify(captured.stderr)}`,
  );
  assert.ok(
    captured.stderr.some((l) => l.includes("a warning message")),
    "warn line missing from stderr",
  );
  assert.ok(
    captured.stderr.some((l) => l.includes("an error message")),
    "error line missing from stderr",
  );
});

test("log() keeps the stack trace of an error passed with an error-level line", async () => {
  const { log } = await import("../../vite");
  const boom = new Error("boom-message");
  const captured = await captureConsole(() => {
    log("operation failed", "error", boom);
  });
  assert.equal(captured.stdout.length, 0, "error must not go to stdout");
  assert.equal(captured.stderr.length, 1);
  const line = captured.stderr[0];
  assert.ok(line.includes("operation failed"), "message missing");
  assert.ok(line.includes("boom-message"), "error message missing");
  assert.ok(line.includes("at "), `stack frames missing from: ${line}`);
});

test("log() scrubs URL credentials from every line, whatever the level", async () => {
  const { log } = await import("../../vite");
  const captured = await captureConsole(() => {
    log("connecting to http://user:pa55w0rd@cadvisor.example:8080/metrics", "info");
    log("failed for https://t0k3n:@hook.example/x", "warn");
    log("error at http://usr:secret@h:1/x", "error", new Error("see http://usr:secret@h:1/x"));
  });
  const all = [...captured.stdout, ...captured.stderr].join("\n");
  assert.ok(!all.includes("pa55w0rd"), `password leaked: ${all}`);
  assert.ok(!all.includes("t0k3n"), `token leaked: ${all}`);
  assert.ok(!all.includes("secret"), `secret leaked: ${all}`);
  assert.ok(!all.includes("user:"), `userinfo leaked: ${all}`);
  assert.ok(all.includes("cadvisor.example:8080"), "host must stay visible");
});
