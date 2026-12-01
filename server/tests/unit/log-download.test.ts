import "./_testEnv";
import test from "node:test";
import assert from "node:assert/strict";
import { formatLogsAsNdjson, parseDownloadQuery } from "../../src/routes/logDownload";

test("parseDownloadQuery reads grep and format (log | ndjson)", () => {
  const q1 = parseDownloadQuery({
    scope: "container",
    hostId: "local",
    containerId: "abc123",
    tail: "250",
    since: "3600",
    grep: "ERROR",
    format: "ndjson",
  });
  assert.equal(q1.grep, "ERROR");
  assert.equal(q1.format, "ndjson");
  assert.equal(q1.tail, 250);

  const q2 = parseDownloadQuery({
    scope: "container",
    format: "anything-else",
  });
  assert.equal(q2.format, "log");
  assert.equal(q2.grep, undefined);
});

test("formatLogsAsNdjson converts Docker timestamped lines into valid NDJSON records", () => {
  const raw = [
    "2026-12-01T14:00:01.123456789Z INFO server listening on :5008",
    "plain line without timestamp",
    "",
  ].join("\n");

  const ndjson = formatLogsAsNdjson(raw);
  const rows = ndjson.split("\n").map((line) => JSON.parse(line) as { ts: string | null; line: string });
  assert.equal(rows.length, 2);
  assert.deepEqual(rows[0], {
    ts: "2026-12-01T14:00:01.123456789Z",
    line: "INFO server listening on :5008",
  });
  assert.deepEqual(rows[1], {
    ts: null,
    line: "plain line without timestamp",
  });
});
