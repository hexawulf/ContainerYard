import test from "node:test";
import assert from "node:assert/strict";
import { channelConfig, filterNames, otherFilterParts, parseConfig, withNames } from "../../src/lib/alertForms";

test("a channel edit keeps the settings the form does not show", () => {
  const stored = { url: "https://a.example", headers: { Authorization: "Bearer t" }, payload: { room: "ops" } };
  assert.deepEqual(JSON.parse(channelConfig(stored, "webhook", { url: "https://b.example", topic: "", title: "" })), {
    ...stored,
    url: "https://b.example",
  });
  const ntfy = { url: "https://n.example", topic: "old", title: "Old", priority: 4 };
  assert.deepEqual(JSON.parse(channelConfig(ntfy, "ntfy", { url: "https://n.example", topic: "new", title: "" })), {
    url: "https://n.example",
    topic: "new",
    priority: 4,
  });
  // Changed to a webhook: the ntfy fields go.
  assert.deepEqual(JSON.parse(channelConfig(ntfy, "webhook", { url: "https://n.example", topic: "x", title: "y" })), {
    url: "https://n.example",
    priority: 4,
  });
  assert.deepEqual(parseConfig("[1]"), {});
  assert.deepEqual(parseConfig("{nope"), {});
});

test("a rule edit keeps image and label filters", () => {
  const filter = JSON.stringify({ names: ["web"], images: ["nginx"], labels: { tier: "db" } });
  assert.equal(filterNames(filter), "web");
  assert.equal(otherFilterParts(filter), "images nginx and labels tier=db");
  assert.deepEqual(JSON.parse(withNames(filter, "api, web,")!), {
    names: ["api", "web"],
    images: ["nginx"],
    labels: { tier: "db" },
  });
  assert.deepEqual(JSON.parse(withNames(filter, "")!), { images: ["nginx"], labels: { tier: "db" } });
  assert.equal(withNames(JSON.stringify({ names: ["web"] }), " "), null);
  assert.equal(withNames(null, "web"), JSON.stringify({ names: ["web"] }));
  assert.equal(otherFilterParts(null), "");
});
