import "./_testEnv";
import test from "node:test";
import assert from "node:assert/strict";
import { groupContainersByStack } from "../../src/models/stacks";
import type { ContainerSummary } from "../../src/models/containers";

/**
 * D6: stack health must come from Docker, not just from running counts.
 * - an unhealthy member makes the stack unhealthy (today: plain "healthy")
 * - a finished one-shot (exit 0) must not degrade the stack (today: "partial")
 * - a failed one-shot (exit != 0) makes the stack unhealthy
 * Existing semantics stay: all-running is healthy, mixed running/paused/
 * restarting is partial, all-exited with unknown exit codes stays unhealthy.
 */

function c(
  name: string,
  state: string,
  status: string,
  composeProject: string | null,
  health?: string | null,
): ContainerSummary {
  return {
    id: `${name}-id`,
    hostId: "local",
    provider: "DOCKER",
    name,
    image: "img",
    state,
    status,
    node: "local",
    createdAt: "2026-12-01T00:00:00.000Z",
    labels: {},
    networks: [],
    ports: [],
    composeProject,
    health,
  };
}

function healthOf(containers: ContainerSummary[]): string {
  const { stacks } = groupContainersByStack(containers);
  return stacks[0].healthStatus;
}

test("D6: an unhealthy member makes the whole stack unhealthy", () => {
  const health = healthOf([
    c("web", "running", "Up 2 hours (healthy)", "shop", "healthy"),
    c("worker", "running", "Up 5 minutes (unhealthy)", "shop", "unhealthy"),
  ]);
  assert.equal(health, "unhealthy");
});

test("D6: a finished one-shot (exit 0) does not degrade the stack", () => {
  const health = healthOf([
    c("web", "running", "Up 2 hours", "shop"),
    c("migrate", "exited", "Exited (0) 2 hours ago", "shop"),
  ]);
  assert.equal(health, "healthy");
});

test("D6: a stack of finished one-shots (all exit 0) is healthy", () => {
  const health = healthOf([
    c("migrate", "exited", "Exited (0) 2 hours ago", "jobs"),
    c("backup", "exited", "Exited (0) 1 hour ago", "jobs"),
  ]);
  assert.equal(health, "healthy");
});

test("D6: a failed one-shot (exit != 0) makes the stack unhealthy", () => {
  const health = healthOf([
    c("web", "running", "Up 2 hours", "shop"),
    c("migrate", "exited", "Exited (1) 5 minutes ago", "shop"),
  ]);
  assert.equal(health, "unhealthy");
});

test("D6: a crash-looping member keeps the stack partial", () => {
  const health = healthOf([
    c("web", "running", "Up 2 hours", "shop"),
    c("flaky", "restarting", "Restarting (1) 3 seconds ago", "shop"),
  ]);
  assert.equal(health, "partial");
});

test("D6: a starting healthcheck keeps the stack partial", () => {
  const health = healthOf([
    c("web", "running", "Up 10 seconds (health: starting)", "shop", "starting"),
  ]);
  assert.equal(health, "partial");
});

test("D6: existing semantics are preserved", () => {
  // All running without healthchecks -> healthy.
  assert.equal(
    healthOf([c("a", "running", "Up 1 hour", "s"), c("b", "running", "Up 1 hour", "s")]),
    "healthy",
  );
  // Mixed running/paused -> partial.
  assert.equal(
    healthOf([c("a", "running", "Up 1 hour", "s"), c("b", "paused", "Up 1 hour (Paused)", "s")]),
    "partial",
  );
  // All exited with unparseable exit codes -> legacy fallback: unhealthy.
  assert.equal(
    healthOf([c("a", "exited", "Exited", "s"), c("b", "exited", "Exited", "s")]),
    "unhealthy",
  );
});
