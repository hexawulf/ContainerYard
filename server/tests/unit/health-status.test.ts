import "./_testEnv";
import test from "node:test";
import assert from "node:assert/strict";
import { parseContainerStatus } from "../../src/models/containers";

/**
 * D6: Docker healthcheck state and exit codes, parsed from the Status string
 * the list API returns (no extra inspect call per container).
 */

test("parseContainerStatus reads health from the Status string", () => {
  assert.deepEqual(parseContainerStatus("Up 2 hours (healthy)"), { health: "healthy", exitCode: null });
  assert.deepEqual(parseContainerStatus("Up 5 minutes (unhealthy)"), { health: "unhealthy", exitCode: null });
  assert.deepEqual(parseContainerStatus("Up 1 minute (health: starting)"), { health: "starting", exitCode: null });
  assert.deepEqual(parseContainerStatus("Up 3 days"), { health: null, exitCode: null });
  assert.deepEqual(parseContainerStatus("Created"), { health: null, exitCode: null });
  assert.deepEqual(parseContainerStatus(""), { health: null, exitCode: null });
});

test("parseContainerStatus reads the exit code of finished containers", () => {
  assert.deepEqual(parseContainerStatus("Exited (0) 2 hours ago"), { health: null, exitCode: 0 });
  assert.deepEqual(parseContainerStatus("Exited (1) 5 minutes ago"), { health: null, exitCode: 1 });
  assert.deepEqual(parseContainerStatus("Exited (137) 1 minute ago"), { health: null, exitCode: 137 });
  assert.deepEqual(parseContainerStatus("Restarting (1) 3 seconds ago"), { health: null, exitCode: null });
});
