import { setTimeout as sleep } from "node:timers/promises";
import { dockerClient } from "./docker";
import { EventsUnsupported, openCadvisorEvents } from "./cadvisorEvents";
import { restartTracker } from "./restartTracker";
import { prisma } from "../db/client";
import { getHost } from "../config/hosts";
import type { HostConfig } from "../config/hosts";
import { isSafeLabel } from "../lib/redact";
import { log } from "../../vite";

/**
 * B4/F2: one events connection per host on the server, shared by all browser
 * clients. dockerode's getEvents() resolves with the raw NDJSON response
 * stream, so lines are parsed here; a host without a Docker socket has the
 * events of its cAdvisor, translated to the same form (cadvisorEvents.ts). The
 * server starts the hub for every host at boot: events and restarts are recorded whether or not a
 * browser is open. The hub reconnects with growing backoff when the stream ends
 * (Docker restart, daemon upgrade) and tells subscribers when the connection is
 * lost and when it is back, so they poll in between and then refetch. Events
 * are written to the ContainerEvent table (additive, nullable) and restarts are
 * mirrored into ContainerRestart so the existing restart readers keep working;
 * the old polling tracker now only covers hosts without a Docker socket.
 */

/** One parsed Docker events line (docker sends one JSON object per line). */
export interface DockerEventMessage {
  Type?: string;
  Action?: string;
  id?: string;
  Actor?: { ID?: string; Attributes?: Record<string, string> };
  time?: number;
  timeNano?: number;
  /** When the line came, if it had to wait for a name (cadvisorEvents.ts). */
  receivedAt?: number;
}

/** The row written to ContainerEvent (attributes stays a JSON string). */
export interface ContainerEventRow {
  hostId: string;
  containerId: string;
  containerName: string | null;
  action: string;
  attributes: string | null;
  createdAt: Date;
}

/** What subscribers receive: an event, or a change of the connection to the host. */
export type HubNotice =
  | { type: "event"; event: ContainerEventRow & { id?: number } }
  | { type: "connection"; connected: boolean }
  /** The host turned out to have no events. */
  | { type: "unsupported" };

/** Minimal stream shape so tests can pass a fake (EventEmitter works). */
export interface EventStreamLike {
  on(event: "data", cb: (chunk: Buffer | string) => void): unknown;
  on(event: "end" | "close" | "error", cb: (err?: unknown) => void): unknown;
  destroy?: () => void;
  pause?: () => unknown;
  resume?: () => unknown;
}

export interface DockerEventsHubDeps {
  getHost(hostId: string): HostConfig | undefined;
  openStream(host: HostConfig): Promise<EventStreamLike>;
  /** Returns the id of the stored row, when there is one. */
  saveEvent(row: ContainerEventRow): Promise<number | undefined>;
  recordRestart(row: { hostId: string; containerId: string; containerName: string }): Promise<void>;
  now?: () => Date;
  /** Injectable timers so tests can prove the backoff took effect. */
  schedule?: (fn: () => void, ms: number) => unknown;
  cancelSchedule?: (handle: unknown) => void;
}

const INITIAL_BACKOFF_MS = 1000;
const MAX_BACKOFF_MS = 30_000;
/** Refusals in a row before a host counts as one without events: a proxy also refuses while cAdvisor starts. */
const MAX_REFUSALS = 5;
/** A server that has no events may get them with an update. */
const UNSUPPORTED_RETRY_MS = 10 * 60_000;

/** Longest events line that is parsed. Docker's own lines are a few kilobytes: mostly the labels. */
const MAX_EVENT_LINE = 256 * 1024;
const MAX_ATTRIBUTE_VALUE = 255;
/** Rows kept per host, besides the limit of 30 days, and rows stored per host and hour. */
const MAX_EVENT_ROWS = 50_000;
const MAX_EVENTS_PER_HOUR = 5000;
/** The next event waits this long for the one before it to be stored. */
const MAX_HANDLING_MS = 5000;
/** Events of one host that may wait. Above it the stream pauses, until half of them are done. */
const MAX_WAITING_EVENTS = 500;

const KEPT_ATTRIBUTES = new Set(["name", "image", "exitCode", "signal"]);

/**
 * The attributes of an event that are stored. Docker adds all labels of the
 * container, up to the image in number and size, so only those that say what
 * the container is are kept.
 */
function keptAttributes(attributes: Record<string, unknown>): Record<string, string> {
  return Object.fromEntries(
    Object.entries(attributes)
      .filter(([key]) => KEPT_ATTRIBUTES.has(key) || (isSafeLabel(key) && key.length <= 100))
      .slice(0, 30)
      .map(([key, value]) => [key, String(value).slice(0, MAX_ATTRIBUTE_VALUE)]),
  );
}

/** Ids of created, never started containers to remember per host. */
const MAX_FRESH_CONTAINERS = 1000;

/**
 * Lifecycle actions worth storing and broadcasting. Docker also emits
 * exec_create/exec_start/exec_die for every healthcheck probe and every
 * `docker exec` — container-type events that fire several times a second on a
 * busy host. Broadcasting those would refetch every client list constantly,
 * so they are dropped here.
 */
const TRACKED_ACTIONS = new Set([
  "create",
  "start",
  "stop",
  "die",
  "kill",
  "restart",
  "pause",
  "unpause",
  "oom",
  "destroy",
]);

/** True for lifecycle and health actions; false for exec/probe noise. */
export function isTrackedAction(action: string): boolean {
  return TRACKED_ACTIONS.has(action) || action.startsWith("health_status");
}

/** Parse one NDJSON line; returns null for blank or unparseable lines. */
export function parseEventLine(line: string): DockerEventMessage | null {
  const trimmed = line.trim();
  if (!trimmed) return null;
  try {
    const parsed = JSON.parse(trimmed) as DockerEventMessage;
    if (typeof parsed !== "object" || parsed === null) return null;
    return parsed;
  } catch {
    return null;
  }
}

/** The container id of an event, from Actor.ID with the legacy id fallback. */
export function eventContainerId(msg: DockerEventMessage): string | null {
  const id = msg.Actor?.ID ?? msg.id;
  return typeof id === "string" && id.length > 0 ? id : null;
}

interface TrackedEvent {
  action: string;
  containerId: string;
  attributes: ReturnType<typeof keptAttributes>;
}

/** What the hub keeps of an event, or null when it is of no interest: networks, volumes, images, health checks that run. */
function trackedEvent(msg: DockerEventMessage): TrackedEvent | null {
  if (msg.Type && msg.Type !== "container") return null;
  const action = msg.Action;
  const containerId = eventContainerId(msg);
  if (!action || !containerId || !isTrackedAction(action)) return null;
  return { action, containerId, attributes: keptAttributes(msg.Actor?.Attributes ?? {}) };
}

async function openEventsStream(host: HostConfig): Promise<EventStreamLike> {
  if (!host.docker?.socketPath) return openCadvisorEvents(host);
  const client = dockerClient(host.docker.socketPath, "stream");
  const stream = (await client.getEvents()) as unknown as EventStreamLike;
  return stream;
}

function hasEventSource(host: HostConfig | undefined): host is HostConfig {
  return Boolean(host?.docker?.socketPath || host?.cadvisorUrl?.trim());
}

async function saveEventRow(row: ContainerEventRow): Promise<number | undefined> {
  if (!prisma) return undefined;
  const saved = await prisma.containerEvent.create({
    data: {
      hostId: row.hostId,
      containerId: row.containerId,
      containerName: row.containerName,
      action: row.action,
      attributes: row.attributes,
      createdAt: row.createdAt,
    },
  });
  return saved.id;
}

const defaultDeps: DockerEventsHubDeps = {
  getHost: (hostId) => {
    try {
      return getHost(hostId);
    } catch {
      return undefined;
    }
  },
  openStream: openEventsStream,
  saveEvent: saveEventRow,
  recordRestart: async (row) => {
    await restartTracker.recordRestart(row);
  },
};

interface HostStream {
  host: HostConfig;
  listeners: Set<(notice: HubNotice) => void>;
  stream: EventStreamLike | null;
  /** The events that are being stored. One after the other: a "stop" must not get the lower id, or be sent first. */
  handled: Promise<void>;
  /** How many of them are not stored yet. */
  waiting: number;
  /** When the current stream opened. */
  openedAt: number;
  /** The last try to open failed: the log has a line about it. */
  failing: boolean;
  /** Refusals in a row, for a host that never sent events. */
  refusals: number;
  /** The host has no events. */
  unsupported: boolean;
  backoffMs: number;
  reconnectTimer: unknown;
  starting: boolean;
  buffer: string;
  /** The current line passed MAX_EVENT_LINE: skip up to its end. */
  skipLine: boolean;
  /** Containers seen as "create" and not started yet: their first start is not a restart. */
  fresh: Set<string>;
  /** Rows written in the current hour. */
  stored: { hour: number; count: number };
}

export class DockerEventsHub {
  private readonly deps: DockerEventsHubDeps;
  private readonly hosts = new Map<string, HostStream>();
  private stopped = false;

  constructor(deps: DockerEventsHubDeps = defaultDeps) {
    this.deps = {
      ...deps,
      now: deps.now ?? (() => new Date()),
      schedule: deps.schedule ?? ((fn, ms) => setTimeout(fn, ms)),
      cancelSchedule: deps.cancelSchedule ?? ((h) => clearTimeout(h as NodeJS.Timeout)),
    };
  }

  /**
   * Subscribe to a host's events. Starts the shared connection on first use.
   * Returns the unsubscribe function, or null when the host has neither a
   * Docker socket nor a cAdvisor address.
   */
  subscribe(hostId: string, listener: (notice: HubNotice) => void): (() => void) | null {
    const entry = this.start(hostId);
    if (!entry) return null;
    entry.listeners.add(listener);
    return () => {
      entry.listeners.delete(listener);
    };
  }

  /**
   * Open a host's events connection without a subscriber. The server calls this
   * at boot, so the history has no holes while nobody looks at the dashboard.
   */
  start(hostId: string): HostStream | null {
    const host = this.deps.getHost(hostId);
    if (this.stopped || !hasEventSource(host)) return null;
    let entry = this.hosts.get(hostId);
    if (!entry) {
      entry = {
        host,
        handled: Promise.resolve(),
        waiting: 0,
        openedAt: 0,
        failing: false,
        refusals: 0,
        unsupported: false,
        listeners: new Set(),
        stream: null,
        backoffMs: INITIAL_BACKOFF_MS,
        reconnectTimer: null,
        starting: false,
        buffer: "",
        skipLine: false,
        fresh: new Set(),
        stored: { hour: 0, count: 0 },
      };
      this.hosts.set(hostId, entry);
    }
    void this.ensureStream(hostId, entry);
    return entry;
  }

  /** Close every connection and stay closed (server shutdown). */
  stop(): void {
    this.stopped = true;
    for (const entry of Array.from(this.hosts.values())) {
      if (entry.reconnectTimer) this.deps.cancelSchedule!(entry.reconnectTimer);
      entry.reconnectTimer = null;
      const stream = entry.stream;
      entry.stream = null;
      stream?.destroy?.();
    }
  }

  /** False when the host has no events: no source for them, or a cAdvisor that refused to send them. */
  canReport(hostId: string): boolean {
    return hasEventSource(this.deps.getHost(hostId)) && !this.hosts.get(hostId)?.unsupported;
  }

  /** True while the host's events connection is established. */
  isConnected(hostId: string): boolean {
    return Boolean(this.hosts.get(hostId)?.stream);
  }

  private broadcast(entry: HostStream, notice: HubNotice): void {
    for (const listener of Array.from(entry.listeners)) {
      try {
        listener(notice);
      } catch {
        // A broken listener must not take down the hub.
      }
    }
  }

  private async ensureStream(hostId: string, entry: HostStream): Promise<void> {
    if (entry.stream || entry.starting || entry.reconnectTimer) return;
    entry.starting = true;
    try {
      const stream = await this.deps.openStream(entry.host);
      if (this.stopped) {
        stream.destroy?.();
        return;
      }
      entry.stream = stream;
      entry.openedAt = this.deps.now!().getTime();
      entry.failing = false;
      entry.refusals = 0;
      entry.unsupported = false;
      entry.buffer = "";
      entry.skipLine = false;
      stream.on("data", (chunk) => this.onChunk(hostId, entry, chunk));
      const onGone = () => this.onStreamGone(hostId, entry, stream);
      stream.on("end", onGone);
      stream.on("close", onGone);
      stream.on("error", onGone);
      this.broadcast(entry, { type: "connection", connected: true });
    } catch (error) {
      // Once per outage: a host can be off for days.
      if (!entry.failing) {
        log(
          `Events stream for host ${hostId} failed to open: ${error instanceof Error ? error.message : String(error)}`,
          "warn",
        );
      }
      entry.failing = true;
      entry.refusals = error instanceof EventsUnsupported && entry.openedAt === 0 ? entry.refusals + 1 : 0;
      entry.unsupported = entry.refusals >= MAX_REFUSALS;
      if (entry.refusals === MAX_REFUSALS) this.broadcast(entry, { type: "unsupported" });
      entry.backoffMs = entry.unsupported ? UNSUPPORTED_RETRY_MS : Math.min(entry.backoffMs, MAX_BACKOFF_MS);
      this.scheduleReconnect(hostId, entry);
    } finally {
      entry.starting = false;
    }
  }

  private onChunk(hostId: string, entry: HostStream, chunk: Buffer | string): void {
    entry.buffer += typeof chunk === "string" ? chunk : chunk.toString("utf8");
    let newline = entry.buffer.indexOf("\n");
    while (newline !== -1) {
      const line = entry.buffer.slice(0, newline);
      entry.buffer = entry.buffer.slice(newline + 1);
      const msg = entry.skipLine || line.length > MAX_EVENT_LINE ? null : parseEventLine(line);
      entry.skipLine = false;
      try {
        const known = msg && trackedEvent(msg);
        if (known) this.enqueue(hostId, entry, known, msg.receivedAt ? new Date(msg.receivedAt) : this.deps.now!());
      } catch {
        log(`Host ${hostId} sent a container event that cannot be read`, "warn");
      }
      newline = entry.buffer.indexOf("\n");
    }
    if (entry.buffer.length > MAX_EVENT_LINE) {
      entry.buffer = "";
      entry.skipLine = true;
    }
  }

  /** Events wait in order. A host that sends faster than they can be stored has to wait, not fill the memory. */
  private enqueue(hostId: string, entry: HostStream, event: TrackedEvent, at: Date): void {
    if (++entry.waiting >= MAX_WAITING_EVENTS) entry.stream?.pause?.();
    entry.handled = entry.handled
      .then(async () => {
        const done = new AbortController();
        const limit = sleep(MAX_HANDLING_MS, undefined, { ref: false, signal: done.signal });
        await Promise.race([this.handleEvent(hostId, entry, event, at), limit]).finally(() => done.abort());
      })
      .catch(() => log(`Host ${hostId} sent a container event that cannot be read`, "warn"))
      .then(() => {
        if (--entry.waiting === MAX_WAITING_EVENTS / 2) entry.stream?.resume?.();
      });
  }

  private async handleEvent(
    hostId: string,
    entry: HostStream,
    { action, containerId, attributes }: TrackedEvent,
    at: Date,
  ): Promise<void> {
    const row: ContainerEventRow = {
      hostId,
      containerId,
      containerName: attributes.name ?? null,
      action,
      attributes: Object.keys(attributes).length > 0 ? JSON.stringify(attributes) : null,
      createdAt: at,
    };
    // cAdvisor has no "create", so there a new container would count as a restart.
    const isRestart = Boolean(entry.host.docker?.socketPath) && this.countsAsRestart(entry, action, containerId);
    let id: number | undefined;
    try {
      if (this.mayStore(hostId, entry, row.createdAt)) id = await this.deps.saveEvent(row);
    } catch (error) {
      log(
        `Failed to save container event ${action} for ${containerId}: ${error instanceof Error ? error.message : String(error)}`,
        "error",
      );
    }
    if (isRestart) {
      try {
        await this.deps.recordRestart({
          hostId,
          containerId,
          containerName: row.containerName ?? containerId,
        });
      } catch (error) {
        log(
          `Failed to mirror restart for ${containerId}: ${error instanceof Error ? error.message : String(error)}`,
          "error",
        );
      }
    }
    this.broadcast(entry, { type: "event", event: { ...row, id } });
  }

  /** A health check that flaps every second would write rows without an end; the event list still shows them live. */
  private mayStore(hostId: string, entry: HostStream, at: Date): boolean {
    const hour = Math.floor(at.getTime() / 3_600_000);
    if (entry.stored.hour !== hour) entry.stored = { hour, count: 0 };
    if (++entry.stored.count === MAX_EVENTS_PER_HOUR + 1) {
      log(
        `Host ${hostId} sent more than ${MAX_EVENTS_PER_HOUR} container events in this hour; the others are not stored`,
        "warn",
      );
    }
    return entry.stored.count <= MAX_EVENTS_PER_HOUR;
  }

  /**
   * A restart is a start of a container that ran before. `docker restart` sends
   * both "start" and "restart", so only "start" counts; the first start after
   * "create" is a new container, not a restart.
   */
  private countsAsRestart(entry: HostStream, action: string, containerId: string): boolean {
    if (action === "create") {
      if (entry.fresh.size >= MAX_FRESH_CONTAINERS) entry.fresh.clear();
      entry.fresh.add(containerId);
    } else if (action === "destroy") {
      entry.fresh.delete(containerId);
    }
    return action === "start" && !entry.fresh.delete(containerId);
  }

  private onStreamGone(hostId: string, entry: HostStream, stream: EventStreamLike): void {
    if (entry.stream !== stream) return; // stale stream, already replaced
    entry.stream = null;
    stream.destroy?.();
    // A proxy in front of cAdvisor can accept the request and close it at once, again and again.
    const lasted = this.deps.now!().getTime() - entry.openedAt;
    if (entry.host.docker?.socketPath || lasted > MAX_BACKOFF_MS) entry.backoffMs = INITIAL_BACKOFF_MS;
    // Subscribers poll until the connection is back, then refetch once: events
    // during the gap are lost.
    this.broadcast(entry, { type: "connection", connected: false });
    this.scheduleReconnect(hostId, entry);
  }

  private scheduleReconnect(hostId: string, entry: HostStream): void {
    if (entry.reconnectTimer || this.stopped) return;
    const delay = entry.backoffMs;
    entry.backoffMs = Math.min(entry.backoffMs * 2, MAX_BACKOFF_MS);
    entry.reconnectTimer = this.deps.schedule!(() => {
      entry.reconnectTimer = null;
      void this.ensureStream(hostId, entry);
    }, delay);
  }

  /** Delete events older than the retention window (30 days), and the oldest of a host with too many. */
  async pruneOldEvents(days = 30): Promise<void> {
    if (!prisma) return;
    const cutoff = new Date(this.deps.now!().getTime() - days * 24 * 60 * 60 * 1000);
    await prisma.containerEvent.deleteMany({ where: { createdAt: { lte: cutoff } } });
    for (const { hostId } of await prisma.containerEvent.groupBy({ by: ["hostId"] })) {
      const [last] = await prisma.containerEvent.findMany({
        where: { hostId },
        orderBy: { id: "desc" },
        skip: MAX_EVENT_ROWS,
        take: 1,
        select: { id: true },
      });
      if (last) await prisma.containerEvent.deleteMany({ where: { hostId, id: { lte: last.id } } });
    }
  }
}

export const dockerEventsHub = new DockerEventsHub();
