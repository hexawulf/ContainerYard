import type { HostEventItem } from "@/hooks/useHostEvents";

/**
 * Two runs of events say one thing each: Compose replaced a container, and a
 * short-lived container ended well. Only a run with every step there, and no
 * other step in it, is a group. Anything else stays as it came: a failure, a
 * run with a gap, and a run that is not over.
 */

export type EventRow =
  | { type: "event"; event: HostEventItem }
  | { type: "group"; key: string; title: string; detail: string; createdAt: string; events: HostEventItem[] };

/** A run that took longer is not one action. */
const LONGEST_MS = 10 * 60_000;
/** Compose gives the new container this name until the old one is gone. */
const TEMPORARY_NAME = /^([0-9a-f]{12})_(.+)$/;

const cleanExit = (event: HostEventItem) => event.action === "die" && event.attributes?.exitCode === "0";
const politeKill = (event: HostEventItem) => event.action === "kill" && event.attributes?.signal !== "9";
const actions = (events: HostEventItem[]) => events.map((e) => e.action).join(" ");

function took(first: HostEventItem, last: HostEventItem): number {
  return Date.parse(last.createdAt) - Date.parse(first.createdAt);
}

function duration(ms: number): string {
  if (ms < 1000) return "under 1 s";
  const seconds = Math.round(ms / 1000);
  return seconds < 60 ? `${seconds} s` : `${Math.floor(seconds / 60)} min ${seconds % 60} s`;
}

function group(title: string, detail: string, oldestFirst: HostEventItem[]): EventRow {
  const events = [...oldestFirst].reverse();
  const newest = oldestFirst[oldestFirst.length - 1];
  return { type: "group", key: oldestFirst[0].containerId, title, detail, createdAt: newest.createdAt, events };
}

/** `history` has the events of all containers from the "create" on, oldest first. `mine` has those of the new container. */
function recreated(
  create: HostEventItem,
  history: HostEventItem[],
  all: HostEventItem[],
  mine: HostEventItem[],
): EventRow | null {
  const [, shortId, name] = TEMPORARY_NAME.exec(create.containerName ?? "") ?? [];
  if (!shortId) return null;
  const oldIds = new Set(all.filter((e) => e.containerId.startsWith(shortId)).map((e) => e.containerId));
  const old = history.filter((e) => oldIds.has(e.containerId));
  const steps = old.filter((e) => !politeKill(e));
  const [, start, next] = mine;
  // Every step once, in any order: it differs between Docker versions, and live events can overtake each other.
  const oldEndedWell =
    oldIds.size === 1 &&
    /^destroy die( stop)?$/.test(
      steps
        .map((e) => e.action)
        .sort()
        .join(" "),
    ) &&
    steps.some(cleanExit) &&
    old.every((e) => e.containerName === name);
  if (!oldEndedWell || start?.action !== "start" || start.containerName !== name) return null;
  if (history.indexOf(start) < history.indexOf(old[old.length - 1])) return null;

  // What comes after the start tells whether the new one works. Without news it is only "recreated".
  const healthy = next?.action === "health_status: healthy";
  if (next && !healthy && !politeKill(next) && next.action !== "stop") return null;
  const last = healthy ? next : start;
  const ms = took(create, last);
  if (!(ms >= 0 && ms <= LONGEST_MS)) return null;
  const members = new Set([create, start, last, ...old]);
  return group(
    `${name} recreated`,
    `${healthy ? "healthy, " : ""}${duration(ms)}`,
    history.filter((e) => members.has(e)),
  );
}

function finished(mine: HostEventItem[]): EventRow | null {
  if (actions(mine) !== "create start die destroy" || !mine.some(cleanExit)) return null;
  const name = mine[0].containerName ?? mine[0].containerId.slice(0, 12);
  const ms = took(mine[0], mine[3]);
  if (TEMPORARY_NAME.test(name) || !(ms >= 0 && ms <= LONGEST_MS)) return null;
  return group("Short-lived container finished", `${name}, ${duration(ms)}`, mine);
}

/** Rows for the list, newest first like the events. A group stands where its newest event was. */
export function groupEvents(newestFirst: HostEventItem[]): EventRow[] {
  const all = [...newestFirst].reverse();
  const groupOf = new Map<HostEventItem, EventRow>();
  all.forEach((create, i) => {
    if (create.action !== "create") return;
    const history = all.slice(i);
    const mine = history.filter((e) => e.containerId === create.containerId);
    const row = recreated(create, history, all, mine) ?? finished(mine);
    if (row?.type === "group") row.events.forEach((e) => groupOf.set(e, row));
  });
  return newestFirst.flatMap((event): EventRow[] => {
    const row = groupOf.get(event);
    if (row?.type !== "group") return [{ type: "event", event }];
    return row.events[0] === event ? [row] : [];
  });
}
