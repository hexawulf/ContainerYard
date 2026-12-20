import { test } from "node:test";
import assert from "node:assert/strict";
import { loadWithRetry } from "../../src/lib/loadWithRetry";

/** A loader that fails the first `times` calls. */
function failing(times: number) {
  const state = { calls: 0 };
  const load = async () => {
    state.calls += 1;
    if (state.calls <= times) throw new Error(`failed ${state.calls}`);
    return "app";
  };
  return { state, load };
}

test("a chunk that loads is asked for once", async () => {
  const { state, load } = failing(0);
  assert.equal(await loadWithRetry(load, [1, 1]), "app");
  assert.equal(state.calls, 1);
});

test("a dropped request is tried again", async () => {
  const { state, load } = failing(2);
  assert.equal(await loadWithRetry(load, [1, 1]), "app");
  assert.equal(state.calls, 3);
});

test("it gives up with the last error, so the page can say so", async () => {
  const { state, load } = failing(99);
  await assert.rejects(loadWithRetry(load, [1, 1]), /failed 3/);
  assert.equal(state.calls, 3);
});
