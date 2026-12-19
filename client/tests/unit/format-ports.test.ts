import test from "node:test";
import assert from "node:assert/strict";
import { formatPorts } from "../../src/lib/utils";

/**
 * D9: ports read host -> container, the way Docker writes them
 * (docker ps shows 0.0.0.0:5108->5008/tcp), not container -> host.
 */

test("formatPorts shows the host port first", () => {
  assert.equal(
    formatPorts([{ privatePort: 5008, publicPort: 5108, protocol: "tcp" }]),
    "5108 → 5008/tcp",
  );
});

test("formatPorts lists several mappings and unpublished ports", () => {
  assert.equal(
    formatPorts([
      { privatePort: 80, publicPort: 8080, protocol: "tcp" },
      { privatePort: 53, publicPort: null, protocol: "udp" },
    ]),
    "8080 → 80/tcp, 53/udp",
  );
});

test("formatPorts handles empty and undefined input", () => {
  assert.equal(formatPorts([]), "—");
  assert.equal(formatPorts(undefined), "—");
});
