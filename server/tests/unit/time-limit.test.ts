/** Time limits of requests must hold when garbage is collected: Node 22 can collect the signal of a running request. */
import "./_testEnv";
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";
import { readBoundedText } from "../../src/lib/boundedBody";
import { withTimeLimit } from "../../src/lib/timeLimit";
import { getCadvisorService } from "../../src/services/cadvisor";
import { createPideckAgentProvider } from "../../src/services/hostLogs/pideckAgentProvider";
import { listen, until } from "./_http";

setFlagsFromString("--expose-gc");
const collect = runInNewContext("gc") as () => void;
let collecting: NodeJS.Timeout;
before(() => void (collecting = setInterval(collect, 20)));
after(() => clearInterval(collecting));

const never = new Promise<never>(() => {});
const tooLarge = () => new Error("too large");
const isTimeout = (error: Error) => error.name === "TimeoutError";
/** The result, or "hung" when there is none after ms. */
const within = <T>(ms: number, task: Promise<T>) =>
  Promise.race([task, new Promise<"hung">((r) => setTimeout(r, ms, "hung"))]);

for (const [what, answers] of [
  ["sends no headers", false],
  ["stops in the middle of its answer", true],
] as const) {
  test(`a server that ${what} is left when the time is over`, async () => {
    let open = 0;
    const url = await listen((_req, res) => {
      open++;
      res.on("close", () => open--);
      if (answers) res.writeHead(200).write("{");
    });
    const read = () =>
      withTimeLimit(300, async (signal) => readBoundedText(await fetch(url, { signal }), 1000, tooLarge, signal));
    const all = Promise.allSettled(Array.from({ length: 30 }, read));
    const results = await within(10_000, all);
    assert.notEqual(results, "hung");
    for (const r of results as PromiseSettledResult<string>[])
      assert.ok(r.status === "rejected" && isTimeout(r.reason as Error));
    await until(() => open === 0, "no connection is left open", 10_000);
  });
}

test("the outer signal ends the task too, and its reason is kept", async () => {
  const outer = new AbortController();
  const task = withTimeLimit(
    60_000,
    (signal) => new Promise((_, reject) => signal.addEventListener("abort", () => reject(signal.reason as Error))),
    outer.signal,
  );
  outer.abort(new Error("the client left"));
  await assert.rejects(task, /the client left/);
  await assert.rejects(
    withTimeLimit(60_000, () => never, outer.signal),
    /the client left/,
  );
});

test("an answer in time arrives as it is, and the timer ends", async () => {
  const url = await listen((_req, res) => void res.end("hello"));
  let seen: AbortSignal | undefined;
  const text = await withTimeLimit(2000, async (signal) => {
    seen = signal;
    return readBoundedText(await fetch(url, { signal }), 1000, tooLarge, signal);
  });
  assert.equal(text, "hello");
  await new Promise((r) => setTimeout(r, 2300));
  assert.equal(seen!.aborted, false);
});

test("a log agent that stops in the middle of its answer", async () => {
  const url = await listen((_req, res) => void res.writeHead(200).write("{"));
  process.env.TIME_LIMIT_TEST_TOKEN = "x".repeat(32);
  after(() => void delete process.env.TIME_LIMIT_TEST_TOKEN);
  const provider = createPideckAgentProvider({
    hostId: "slow",
    config: { type: "pideck-agent", url, tokenEnv: "TIME_LIMIT_TEST_TOKEN", timeoutMs: 300 },
  });
  const result = await within(10_000, Promise.allSettled([provider.list()]));
  assert.notEqual(result, "hung");
});

test("a cAdvisor question ends with its caller", async () => {
  const cadvisorUrl = await listen((_req, res) => void res.writeHead(200).write("{"));
  const host = { id: "slow", name: "Slow", provider: "CADVISOR_ONLY" as const, nodeLabel: "slow", cadvisorUrl };
  const ask = (n: number) =>
    withTimeLimit(300, (signal) =>
      getCadvisorService(host)!.identify(`/docker/${String(n).padStart(64, "0")}`, signal),
    );
  const result = await within(10_000, Promise.allSettled(Array.from({ length: 20 }, (_, n) => ask(n))));
  assert.notEqual(result, "hung");
});
