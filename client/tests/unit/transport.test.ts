import { test } from "node:test";
import assert from "node:assert/strict";
import {
  ApiError,
  apiFetch,
  apiFetchRaw,
  demoInstalled,
  installDemo,
  openEventStream,
  openOrDownloadApiUrl,
  type DemoTransport,
} from "../../src/lib/transport";
import { json, stubFetch } from "./_fetchStub";

/**
 * The demo plug: installDemo may be called once, before the first render, and
 * throws afterwards. With a demo installed nothing falls through to the
 * network, whatever the address is. One demo per process: install it once at
 * module scope (node --test runs each file in its own process).
 */

const calls: string[] = [];
let failNext: number | null = null;
const demo: DemoTransport = {
  fetch: async (url: string) => {
    calls.push(url);
    if (failNext !== null) {
      const status = failNext;
      failNext = null;
      return json(status, { error: "not found" });
    }
    return json(200, { demo: true, url });
  },
  openStream: (url: string) => {
    calls.push(`stream:${url}`);
    return { addEventListener: () => {}, close: () => {} } as unknown as EventSource;
  },
  openOrDownload: (url: string) => {
    calls.push(`open:${url}`);
  },
};
installDemo(demo);

test("installDemo throws when called a second time", () => {
  assert.equal(demoInstalled(), true);
  assert.throws(
    () =>
      installDemo({
        fetch: async () => json(200, {}),
        openStream: () => ({}) as unknown as EventSource,
        openOrDownload: () => {},
      }),
    /already installed/,
  );
});

test("with a demo installed, apiFetch answers from the demo and never calls fetch", async (t) => {
  const network = stubFetch(t, () => json(200, { real: true }));
  const res = await apiFetch("/hosts");
  assert.deepEqual(await res.json(), { demo: true, url: "/api/hosts" });
  assert.deepEqual(network, [], "global fetch must not be called");
  assert.deepEqual(calls, ["/api/hosts"]);
});

test("with a demo installed, absolute and unknown addresses stay in the demo too", async (t) => {
  const network = stubFetch(t, () => json(200, { real: true }));
  calls.length = 0;
  await apiFetchRaw("https://example.invalid/anything?x=1");
  await apiFetchRaw("/api/definitely-not-a-route");
  assert.deepEqual(network, []);
  assert.deepEqual(calls, ["https://example.invalid/anything?x=1", "/api/definitely-not-a-route"]);
});

test("with a demo installed, streams and open/download go to the demo", () => {
  calls.length = 0;
  const es = openEventStream("/api/hosts/local/events/stream", { withCredentials: true });
  assert.equal(typeof es.addEventListener, "function");
  openOrDownloadApiUrl("/api/hosts/local/stacks/shop/logs?tail=1000");
  openOrDownloadApiUrl("/api/logs/download?scope=container", { downloadName: "x.log" });
  assert.deepEqual(calls, [
    "stream:/api/hosts/local/events/stream",
    "open:/api/hosts/local/stacks/shop/logs?tail=1000",
    "open:/api/logs/download?scope=container",
  ]);
});

test("a demo error answer keeps the normal ApiError shape", async () => {
  failNext = 404;
  await assert.rejects(apiFetch("/nope"), (e: unknown) => e instanceof ApiError && e.status === 404);
});
