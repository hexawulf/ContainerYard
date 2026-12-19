import test from "node:test";
import assert from "node:assert/strict";
import { eventKind, eventLabel, eventTone, timelineMarkType } from "../../src/lib/eventKind";

/** B4/F2: raw Docker actions map to the coarse UI kinds. */

test("eventKind maps Docker actions to UI kinds", () => {
  assert.equal(eventKind("start"), "start");
  assert.equal(eventKind("restart"), "restart");
  assert.equal(eventKind("health_status: unhealthy"), "health");
  assert.equal(eventKind("health_status: healthy"), "health");
  assert.equal(eventKind("die"), "stop");
  assert.equal(eventKind("stop"), "stop");
  assert.equal(eventKind("kill"), "stop");
  assert.equal(eventKind("destroy"), "stop");
  assert.equal(eventKind("oom"), "stop");
  assert.equal(eventKind("pause"), "stop");
  assert.equal(eventKind("create"), "other");
  assert.equal(eventKind("unpause"), "other");
  assert.equal(eventKind("exec_create"), "other");
});

test("timelineMarkType returns a mark type only for the four marked kinds", () => {
  assert.equal(timelineMarkType("start"), "start");
  assert.equal(timelineMarkType("die"), "stop");
  assert.equal(timelineMarkType("restart"), "restart");
  assert.equal(timelineMarkType("health_status: unhealthy"), "health");
  assert.equal(timelineMarkType("create"), null);
  assert.equal(timelineMarkType("unpause"), null);
});

test("eventLabel keeps the raw action and prefers the container name", () => {
  assert.equal(
    eventLabel({
      id: 1,
      hostId: "local",
      containerId: "abcdef0123456789",
      containerName: "web",
      action: "start",
      attributes: null,
      createdAt: "2026-12-18T12:00:00.000Z",
    }),
    "start · web",
  );
  assert.equal(
    eventLabel({
      id: 2,
      hostId: "local",
      containerId: "abcdef0123456789",
      containerName: null,
      action: "health_status: unhealthy",
      attributes: null,
      createdAt: "2026-12-18T12:00:00.000Z",
    }),
    "health unhealthy · abcdef012345",
  );
});

test("eventTone colours a healthy transition as good news and unhealthy as danger", () => {
  // Docker emits the action with a space after the colon; "unhealthy"
  // ends with "healthy", so the bad word must be tested explicitly.
  assert.equal(eventTone("health_status: healthy"), "running");
  assert.equal(eventTone("health_status: unhealthy"), "danger");
  assert.equal(eventTone("start"), "running");
  assert.equal(eventTone("restart"), "warning");
  assert.equal(eventTone("die"), "muted");
  assert.equal(eventTone("pause"), "muted");
  assert.equal(eventTone("exec_create"), "muted");
});
