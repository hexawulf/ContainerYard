import test from "node:test";
import assert from "node:assert/strict";
import { groupEvents } from "../../src/lib/eventGroups";
import type { HostEventItem } from "../../src/hooks/useHostEvents";

/** The orders below were recorded from Docker 29 and Compose 5. The server does not keep "rename" and "attach". */
const OLD = `fefd35f65307${"a".repeat(52)}`;
const NEW = `5ff56432d70c${"b".repeat(52)}`;
const TEMP = "fefd35f65307_shop-web-1";
type Step = [second: number, containerId: string, action: string, name?: string, attributes?: Record<string, string>];

/** Steps are written oldest first, as they happen. The dashboard has the newest first. */
function list(steps: Step[]): HostEventItem[] {
  return steps
    .map(([second, containerId, action, containerName = "shop-web-1", attributes = {}], i) => ({
      id: i + 1,
      hostId: "local",
      containerId,
      containerName,
      action,
      attributes,
      createdAt: new Date(Date.UTC(2026, 0, 15, 12) + second * 1000).toISOString(),
    }))
    .reverse();
}

const RECREATE: Step[] = [
  [0, NEW, "create", TEMP],
  [0.02, OLD, "kill", undefined, { signal: "15" }],
  [0.29, OLD, "stop"],
  [0.3, OLD, "die", undefined, { exitCode: "0" }],
  [0.35, OLD, "destroy"],
  [1.34, NEW, "start"],
];
const HEALTHY: Step = [3.39, NEW, "health_status: healthy"];
const CLEAN: Step[] = [
  [0, NEW, "create", "job"],
  [0.4, NEW, "start", "job"],
  [0.6, NEW, "die", "job", { exitCode: "0" }],
  [0.7, NEW, "destroy", "job"],
];
/** Every event is a row of its own, in the same order. */
const allRaw = (steps: Step[], why: string) => {
  const events = list(steps);
  assert.deepEqual(
    groupEvents(events),
    events.map((event) => ({ type: "event", event })),
    why,
  );
};

test("a compose recreate is one group, with its duration, and with the health result as soon as it is known", () => {
  const events = list(RECREATE);
  assert.deepEqual(groupEvents(events), [
    { type: "group", key: NEW, title: "shop-web-1 recreated", detail: "1 s", createdAt: events[0].createdAt, events },
  ]);
  const healthy = list([...RECREATE, HEALTHY]);
  assert.deepEqual(groupEvents(healthy), [
    {
      type: "group",
      key: NEW,
      title: "shop-web-1 recreated",
      detail: "healthy, 3 s",
      createdAt: healthy[0].createdAt,
      events: healthy,
    },
  ]);
});

test("the last steps of the old container may come in another order", () => {
  // Docker 29 sends "stop" before "die", other versions the other way round, and live events can overtake each other.
  const [create, kill, stop, die, destroy, start] = RECREATE;
  for (const end of [
    [die, stop, destroy],
    [die, destroy, stop],
    [destroy, stop, die],
    [die, destroy],
  ]) {
    const events = list([create, kill, ...end, start, HEALTHY]);
    assert.deepEqual(
      groupEvents(events).map((row) =>
        row.type === "group" ? `${row.title}, ${row.detail}, ${row.events.length}` : "raw",
      ),
      [`shop-web-1 recreated, healthy, 3 s, ${events.length}`],
      end.map((s) => s[2]).join(" "),
    );
  }
  allRaw([create, kill, stop, die, die, destroy, start], "it ended twice");
  allRaw([create, kill, stop, destroy, start], "no exit code");
});

test("a short-lived container that ended without an error is one group", () => {
  const events = list(CLEAN);
  assert.deepEqual(groupEvents(events), [
    {
      type: "group",
      key: NEW,
      title: "Short-lived container finished",
      detail: "job, under 1 s",
      createdAt: events[0].createdAt,
      events,
    },
  ]);
});

test("events of others, and of the same container before and after, stay rows in their order", () => {
  const other = "c".repeat(64);
  const events = list([
    [-60, OLD, "start"],
    ...RECREATE.slice(0, 3),
    [0.295, other, "die", "worker", { exitCode: "1" }],
    ...RECREATE.slice(3),
    HEALTHY,
    [90, NEW, "health_status: unhealthy"],
    [95, NEW, "die", undefined, { exitCode: "137" }],
  ]);
  const rows = groupEvents(events);
  assert.deepEqual(
    rows.map((row) => (row.type === "group" ? row.title : `${row.event.containerName} ${row.event.action}`)),
    ["shop-web-1 die", "shop-web-1 health_status: unhealthy", "shop-web-1 recreated", "worker die", "shop-web-1 start"],
  );
  const shown = rows.flatMap((row) => (row.type === "group" ? row.events : [row.event]));
  assert.deepEqual(new Set(shown), new Set(events), "no event is lost");
  assert.equal(shown.length, events.length, "no event is there twice");
});

test("a recreate that failed or is not complete stays raw", () => {
  const without = (i: number) => RECREATE.filter((_, n) => n !== i);
  const withStep = (i: number, step: Step) => RECREATE.map((s, n) => (n === i ? step : s));
  for (const [i, what] of [
    [0, "create"],
    [3, "die"],
    [4, "destroy"],
    [5, "start"],
  ] as const)
    allRaw(without(i), `${what} was missed`);
  allRaw(RECREATE.slice(0, 3), "it still runs");
  allRaw(withStep(3, [0.3, OLD, "die", undefined, { exitCode: "137" }]), "non-zero exit");
  allRaw(withStep(3, [0.3, OLD, "die"]), "exit code not known");
  allRaw([...RECREATE.slice(0, 2), [0.2, OLD, "kill", undefined, { signal: "9" }], ...RECREATE.slice(2)], "killed");
  allRaw([...RECREATE.slice(0, 2), [0.2, OLD, "oom"], ...RECREATE.slice(2)], "out of memory");
  allRaw(
    [...RECREATE.slice(0, 2), [0.2, OLD, "health_status: unhealthy"], ...RECREATE.slice(2)],
    "the old one was unhealthy",
  );
  allRaw([...RECREATE, [9, NEW, "health_status: unhealthy"]], "the new one is unhealthy");
  allRaw(
    [
      ...RECREATE,
      [2, NEW, "die", undefined, { exitCode: "1" }],
      [3, NEW, "start"],
      [4, NEW, "die", undefined, { exitCode: "1" }],
    ],
    "crash loop",
  );
  allRaw([...RECREATE, [2, NEW, "oom"]], "the new one ran out of memory");
  allRaw([...RECREATE.slice(0, 5), [3600, NEW, "start"]], "an hour is no recreate");
  allRaw(
    [...RECREATE.slice(0, 5).map((s): Step => (s[1] === OLD ? [s[0], s[1], s[2], "other-1", s[4]] : s)), RECREATE[5]],
    "another name",
  );
  allRaw([[-1, `fefd35f65307${"c".repeat(52)}`, "start"], ...RECREATE], "two containers match the short id");
  allRaw(withStep(0, [0, NEW, "create", "shop-web-1"]), "nothing links the two containers");
});

test("a short-lived container that failed or is not complete stays raw", () => {
  const change = (i: number, step: Step) => CLEAN.map((s, n) => (n === i ? step : s));
  CLEAN.forEach((step, i) =>
    allRaw(
      CLEAN.filter((_, n) => n !== i),
      `${step[2]} was missed`,
    ),
  );
  allRaw(change(2, [0.6, NEW, "die", "job", { exitCode: "1" }]), "non-zero exit");
  allRaw(change(2, [0.6, NEW, "die", "job"]), "exit code not known");
  allRaw([...CLEAN.slice(0, 2), [0.5, NEW, "oom", "job"], ...CLEAN.slice(2)], "out of memory");
  allRaw([...CLEAN.slice(0, 2), [0.5, NEW, "kill", "job", { signal: "15" }], ...CLEAN.slice(2)], "somebody stopped it");
  allRaw(
    [...CLEAN.slice(0, 3), [0.65, NEW, "start", "job"], [0.67, NEW, "die", "job", { exitCode: "0" }], CLEAN[3]],
    "it ran twice",
  );
  allRaw(change(3, [3600, NEW, "destroy", "job"]), "not short");
  allRaw(
    CLEAN.map((s): Step => [s[0], s[1], s[2], TEMP, s[4]]),
    "a temporary Compose name",
  );
});

test("nothing in, nothing out; bad times and missing attributes do not break it", () => {
  assert.deepEqual(groupEvents([]), []);
  const events = list(CLEAN).map((e) => ({ ...e, createdAt: "not a time", attributes: null, containerName: null }));
  assert.deepEqual(
    groupEvents(events).map((row) => row.type),
    ["event", "event", "event", "event"],
  );
});
