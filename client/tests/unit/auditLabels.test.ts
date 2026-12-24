import test from "node:test";
import assert from "node:assert/strict";
import { auditActionLabel, auditOutcome, shortId } from "../../src/lib/auditLabels";

test("audit actions read as words, unknown ones stay as they are", () => {
  assert.equal(auditActionLabel("container.stop"), "Stop container");
  assert.equal(auditActionLabel("image.remove"), "Remove image");
  assert.equal(auditActionLabel("alert.channel.create"), "Create channel");
  assert.equal(auditActionLabel("user.role_change"), "Change role");
  assert.equal(auditActionLabel("auth.login"), "Sign in");
  assert.equal(auditActionLabel("something.new.here"), "something.new.here");
});

test("outcomes get a word and a tone", () => {
  assert.deepEqual(auditOutcome("success"), { tone: "running", label: "done" });
  assert.deepEqual(auditOutcome("denied"), { tone: "warning", label: "denied" });
  assert.deepEqual(auditOutcome("failure"), { tone: "danger", label: "failed" });
  assert.deepEqual(auditOutcome("started"), { tone: "info", label: "started" });
  assert.equal(auditOutcome("odd").label, "odd");
});

test("only full ids are shortened", () => {
  assert.equal(shortId(`sha256:${"ab".repeat(32)}`), "abababababab");
  assert.equal(shortId("ab".repeat(32)), "abababababab");
  assert.equal(shortId("web"), "web");
  assert.equal(shortId("admin@example.invalid"), "admin@example.invalid");
});
