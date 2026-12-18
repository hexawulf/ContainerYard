import { dockerClient } from "./docker";
import { restartTracker } from "./restartTracker";
import { prisma } from "../db/client";
import { getHost } from "../config/hosts";
import type { HostConfig } from "../config/hosts";
import { log } from "../../vite";

/**
 * B4/F2: one Docker events connection per host on the server, shared by all
 * browser clients. dockerode's getEvents() resolves with the raw NDJSON
 * response stream, so lines are parsed here. The hub keeps the connection
 * open once started, reconnects with growing backoff when the stream ends
 * (Docker restart, daemon upgrade), and tells subscribers when a gap
 * happened so they can resync. Events are written to the ContainerEvent
 * table (additive, nullable) and start/restart actions are mirrored into
 * ContainerRestart so the existing restart readers keep working; the old
 * polling tracker now only covers hosts without a Docker socket.
 */

/** One parsed Docker events line (docker sends one JSON object per line). */
export interface DockerEventMessage {
  Type?: string;
  Action?: string;
  id?: string;
  Actor?: { ID?: string; Attributes?: Record<string, string> };
  time?: number;
  timeNano?: number;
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

/** What subscribers receive: a real event, or a notice that the stream gapped. */
export type HubNotice =
  | { type: "event"; event: ContainerEventRow }
  | { type: "resync" };

/** Minimal stream shape so tests can pass a fake (EventEmitter works). */
export interface EventStreamLike {
  on(event: "data", cb: (chunk: Buffer | string) => void): unknown;
  on(event: "end" | "close" | "error", cb: (err?: unknown) => void): unknown;
  destroy?: () => void;
}

export interface DockerEventsHubDeps {
  getHost(hostId: string): HostConfig | undefined;
  openStream(socketPath: string): Promise<EventStreamLike>;
  saveEvent(row: ContainerEventRow): Promise<void>;
  recordRestart(row: { hostId: string; containerId: string; containerName: string }): Promise<void>;
  now?: () => Date;
  /** Injectable timers so tests can prove the backoff took effect. */
  schedule?: (fn: () => void, ms: number) => unknown;
  cancelSchedule?: (handle: unknown) => void;
}

const INITIAL_BACKOFF_MS = 1000;
const MAX_BACKOFF_MS = 30_000;

/** Actions that mean "this container came up": mirrored into ContainerRestart. */
const RESTART_ACTIONS = new Set(["start", "restart"]);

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

async function openDockerEventsStream(socketPath: string): Promise<EventStreamLike> {
  const client = dockerClient(socketPath);
  const stream = (await client.getEvents()) as unknown as EventStreamLike;
  return stream;
}

async function saveEventRow(row: ContainerEventRow): Promise<void> {
  if (!prisma) return;
  await prisma.containerEvent.create({
    data: {
      hostId: row.hostId,
      containerId: row.containerId,
      containerName: row.containerName,
      action: row.action,
      attributes: row.attributes,
      createdAt: row.createdAt,
    },
  });
}

const defaultDeps: DockerEventsHubDeps = {
  getHost: (hostId) => {
    try {
      return getHost(hostId);
    } catch {
      return undefined;
    }
  },
  openStream: openDockerEventsStream,
  saveEvent: saveEventRow,
  recordRestart: async (row) => {
    await restartTracker.recordRestart(row);
  },
};

interface HostStream {
  listeners: Set<(notice: HubNotice) => void>;
  stream: EventStreamLike | null;
  backoffMs: number;
  reconnectTimer: unknown;
  starting: boolean;
  buffer: string;
}

export class DockerEventsHub {
  private readonly deps: DockerEventsHubDeps;
  private readonly hosts = new Map<string, HostStream>();

  constructor(deps: DockerEventsHubDeps = defaultDeps) {
    this.deps = {
      ...deps,
      now: deps.now ?? (() => new Date()),
      schedule: deps.schedule ?? ((fn, ms) => setTimeout(fn, ms)),
      cancelSchedule: deps.cancelSchedule ?? ((h) => clearTimeout(h as NodeJS.Timeout)),
    };
  }

  /**
   * Subscribe to a host's events. Starts the shared Docker connection on
   * first use. Returns the unsubscribe function, or null when the host has
   * no Docker socket (cAdvisor-only hosts have no events).
   */
  subscribe(hostId: string, listener: (notice: HubNotice) => void): (() => void) | null {
    const host = this.deps.getHost(hostId);
    if (!host?.docker?.socketPath) return null;
    let entry = this.hosts.get(hostId);
    if (!entry) {
      entry = {
        listeners: new Set(),
        stream: null,
        backoffMs: INITIAL_BACKOFF_MS,
        reconnectTimer: null,
        starting: false,
        buffer: "",
      };
      this.hosts.set(hostId, entry);
    }
    entry.listeners.add(listener);
    void this.ensureStream(hostId, host.docker.socketPath, entry);
    return () => {
      entry.listeners.delete(listener);
    };
  }

  /** True while the host's Docker events connection is established. */
  isConnected(hostId: string): boolean {
    return this.hosts.get(hostId)?.stream !== null;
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

  private async ensureStream(hostId: string, socketPath: string, entry: HostStream): Promise<void> {
    if (entry.stream || entry.starting || entry.reconnectTimer) return;
    entry.starting = true;
    try {
      const stream = await this.deps.openStream(socketPath);
      entry.stream = stream;
      entry.backoffMs = INITIAL_BACKOFF_MS;
      entry.buffer = "";
      stream.on("data", (chunk) => this.onChunk(hostId, entry, chunk));
      const onGone = () => this.onStreamGone(hostId, socketPath, entry, stream);
      stream.on("end", onGone);
      stream.on("close", onGone);
      stream.on("error", onGone);
    } catch (error) {
      log(`Docker events stream for host ${hostId} failed to open: ${error instanceof Error ? error.message : String(error)}`, "warn");
      this.scheduleReconnect(hostId, socketPath, entry);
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
      const msg = parseEventLine(line);
      if (msg) void this.handleMessage(hostId, entry, msg);
      newline = entry.buffer.indexOf("\n");
    }
  }

  private async handleMessage(hostId: string, entry: HostStream, msg: DockerEventMessage): Promise<void> {
    // Only container events are surfaced; network/volume/image events are noise here.
    if (msg.Type && msg.Type !== "container") return;
    const action = msg.Action;
    const containerId = eventContainerId(msg);
    if (!action || !containerId || !isTrackedAction(action)) return;
    const attributes = msg.Actor?.Attributes ?? {};
    const row: ContainerEventRow = {
      hostId,
      containerId,
      containerName: typeof attributes.name === "string" ? attributes.name : null,
      action,
      attributes: Object.keys(attributes).length > 0 ? JSON.stringify(attributes) : null,
      createdAt: this.deps.now!(),
    };
    try {
      await this.deps.saveEvent(row);
    } catch (error) {
      log(`Failed to save Docker event ${action} for ${containerId}: ${error instanceof Error ? error.message : String(error)}`, "error");
    }
    if (RESTART_ACTIONS.has(action)) {
      try {
        await this.deps.recordRestart({
          hostId,
          containerId,
          containerName: row.containerName ?? containerId,
        });
      } catch (error) {
        log(`Failed to mirror restart for ${containerId}: ${error instanceof Error ? error.message : String(error)}`, "error");
      }
    }
    this.broadcast(entry, { type: "event", event: row });
  }

  private onStreamGone(hostId: string, socketPath: string, entry: HostStream, stream: EventStreamLike): void {
    if (entry.stream !== stream) return; // stale stream, already replaced
    entry.stream = null;
    stream.destroy?.();
    // Subscribers must resync: events during the gap were lost.
    this.broadcast(entry, { type: "resync" });
    this.scheduleReconnect(hostId, socketPath, entry);
  }

  private scheduleReconnect(hostId: string, socketPath: string, entry: HostStream): void {
    if (entry.reconnectTimer) return;
    const delay = entry.backoffMs;
    entry.backoffMs = Math.min(entry.backoffMs * 2, MAX_BACKOFF_MS);
    entry.reconnectTimer = this.deps.schedule!(() => {
      entry.reconnectTimer = null;
      void this.ensureStream(hostId, socketPath, entry);
    }, delay);
  }

  /** Delete events older than the retention window (30 days). */
  async pruneOldEvents(days = 30): Promise<void> {
    if (!prisma) return;
    const cutoff = new Date(this.deps.now!().getTime() - days * 24 * 60 * 60 * 1000);
    await prisma.containerEvent.deleteMany({ where: { createdAt: { lte: cutoff } } });
  }
}

export const dockerEventsHub = new DockerEventsHub();
