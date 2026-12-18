import "./_testEnv";
import test from "node:test";
import assert from "node:assert/strict";
import { restartTracker } from "../../src/services/restartTracker";
import type { ContainerSummary } from "../../src/models/containers";

/**
 * D13 (paused only): unpausing a container is not a restart. Real restarts
 * (exited -> running, restarting -> running) must still be recorded.
 */

function makeContainer(id: string, state: string): ContainerSummary {
  return {
    id,
    hostId: "local",
    provider: "DOCKER",
    name: id,
    image: "img",
    state,
    status: state,
    node: "local",
    createdAt: "2026-12-01T00:00:00.000Z",
    labels: {},
    networks: [],
    ports: [],
    composeProject: null,
  };
}

test("D13: pause then unpause records no restart", async () => {
  const id = `d13-unpause-${Date.now()}`;
  await restartTracker.trackContainers([makeContainer(id, "running")]);
  await restartTracker.trackContainers([makeContainer(id, "paused")]);
  const events = await restartTracker.trackContainers([makeContainer(id, "running")]);
  assert.equal(events.length, 0, "unpause must not count as a restart");
});

test("D13: exited -> running is still recorded as a restart", async () => {
  const id = `d13-restart-${Date.now()}`;
  await restartTracker.trackContainers([makeContainer(id, "running")]);
  await restartTracker.trackContainers([makeContainer(id, "exited")]);
  const events = await restartTracker.trackContainers([makeContainer(id, "running")]);
  assert.equal(events.length, 1);
  assert.equal(events[0].previousState, "exited");
  assert.equal(events[0].currentState, "running");
});

test("D13: restarting -> running is still recorded as a restart", async () => {
  const id = `d13-crashloop-${Date.now()}`;
  await restartTracker.trackContainers([makeContainer(id, "running")]);
  await restartTracker.trackContainers([makeContainer(id, "restarting")]);
  const events = await restartTracker.trackContainers([makeContainer(id, "running")]);
  assert.equal(events.length, 1);
});
