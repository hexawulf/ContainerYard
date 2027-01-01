import "./_testEnv";
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { sendNotification } from "../../src/services/notifications";

interface Hit {
  path: string;
  headers: http.IncomingHttpHeaders;
  body: Record<string, unknown>;
}

let server: http.Server;
let base: string;
const hits: Hit[] = [];

before(async () => {
  // The receiver below is on loopback, so allow private targets for this file only.
  process.env.WEBHOOK_ALLOW_PRIVATE = "true";
  server = http.createServer((req, res) => {
    let raw = "";
    req.on("data", (c) => (raw += c));
    req.on("end", () => {
      const body = raw ? JSON.parse(raw) : {};
      hits.push({ path: req.url ?? "", headers: req.headers, body });
      if (req.url === "/fail" || body.topic === "fail") res.writeHead(500).end();
      else if (req.url === "/moved") res.writeHead(302, { Location: "http://169.254.169.254/" }).end();
      else res.writeHead(204).end();
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

after(async () => {
  delete process.env.WEBHOOK_ALLOW_PRIVATE;
  await new Promise<void>((r) => server.close(() => r()));
});

function channel(type: string, config: unknown) {
  return { id: 7, type, config: typeof config === "string" ? config : JSON.stringify(config) };
}

test("webhook: posts text + message + timestamp, merges payload, sends custom headers", async () => {
  await sendNotification(
    channel("webhook", { url: `${base}/hook`, payload: { channel: "#ops" }, headers: { "X-Token": "t1", "X-Num": 5 } }),
    "CPU high on web",
  );
  const hit = hits.at(-1)!;
  assert.equal(hit.path, "/hook");
  assert.equal(hit.body.text, "CPU high on web");
  assert.equal(hit.body.message, "CPU high on web");
  assert.equal(hit.body.channel, "#ops");
  assert.ok(!Number.isNaN(Date.parse(String(hit.body.timestamp))));
  assert.equal(hit.headers["x-token"], "t1");
  assert.equal(hit.headers["x-num"], "5");
});

test("webhook: a non-2xx answer is an error", async () => {
  await assert.rejects(sendNotification(channel("webhook", { url: `${base}/fail` }), "m"), /status 500/);
});

test("webhook: redirects are reported and not followed", async () => {
  const before = hits.length;
  await assert.rejects(sendNotification(channel("webhook", { url: `${base}/moved` }), "m"), /redirect 302/);
  assert.equal(hits.length, before + 1);
});

test("webhook: cloud metadata addresses stay blocked even with WEBHOOK_ALLOW_PRIVATE", async () => {
  await assert.rejects(
    sendNotification(channel("webhook", { url: "http://169.254.169.254/latest/meta-data/" }), "m"),
    (e: unknown) => e instanceof Error && e.name === "WebhookBlockedError",
  );
});

test("webhook: a missing url is rejected", async () => {
  await assert.rejects(sendNotification(channel("webhook", {}), "m"));
});

test("email and browser channels are rejected (7.0: no longer accepted)", async () => {
  // Changed assertion (was: "only log, delivery not implemented"): 7.0
  // rejects these types outright instead of pretending to deliver. The old
  // test proved they did not throw; the new one proves they fail loudly so
  // the worker can skip old rows without crashing. Documented in
  // evidence/b5-assertions.md.
  await assert.rejects(
    sendNotification(channel("email", { to: "ops@example.invalid" }), "m"),
    /Unsupported notification type: email/,
  );
  await assert.rejects(sendNotification(channel("browser", {}), "m"), /Unsupported notification type: browser/);
});

test("ntfy: posts JSON to the server root with topic, title, priority, tags and custom headers", async () => {
  const before = hits.length;
  await sendNotification(
    channel("ntfy", {
      url: `${base}/`,
      topic: "ops alerts",
      title: "ContainerYard",
      priority: "high",
      tags: "warning,container",
      headers: { Authorization: "Bearer tk" },
    }),
    "CPU high on web",
  );
  assert.equal(hits.length, before + 1);
  const hit = hits.at(-1)!;
  // ntfy reads JSON only at the root URL; at /{topic} it would show the JSON as text.
  assert.equal(hit.path, "/");
  assert.deepEqual(hit.body, {
    topic: "ops alerts",
    message: "CPU high on web",
    title: "ContainerYard",
    priority: 4,
    tags: ["warning", "container"],
  });
  assert.equal(hit.headers["authorization"], "Bearer tk");
});

test("ntfy: a missing topic or url is a clear error", async () => {
  await assert.rejects(sendNotification(channel("ntfy", { url: base }), "m"), /needs a url and a topic/);
  await assert.rejects(sendNotification(channel("ntfy", { topic: "ops" }), "m"), /needs a url and a topic/);
});

test("ntfy: goes through the SSRF guard like a webhook", async () => {
  await assert.rejects(
    sendNotification(channel("ntfy", { url: "http://169.254.169.254/latest", topic: "ops" }), "m"),
    (e: unknown) => e instanceof Error && e.name === "WebhookBlockedError",
  );
});

test("ntfy: a non-2xx answer is an error", async () => {
  await assert.rejects(sendNotification(channel("ntfy", { url: base, topic: "fail" }), "m"), /status 500/);
});

test("broken JSON config and unknown types are clear errors", async () => {
  await assert.rejects(sendNotification(channel("webhook", "{nope"), "m"), /Invalid JSON .* channel 7/);
  await assert.rejects(sendNotification(channel("sms", {}), "m"), /Unsupported notification type: sms/);
});
