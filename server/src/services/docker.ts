import Docker from "dockerode";
import type { HostConfig } from "../config/hosts";
import { dockerTime, parseContainerInstant, type RawDockerStats } from "../lib/parseDockerStats";
import { mapWithConcurrency } from "../lib/concurrency";
import { HttpError, errorInfo, publicErrorText } from "../lib/httpError";
import { DockerLogDemuxer } from "../lib/dockerDemux";
import { grepFilter } from "../lib/grepFilter";
import { LineSplitter } from "../lib/lineSplitter";
import { statsCache } from "../lib/ttlCache";
import { isOwnId, ownPart } from "./ownContainers";
import { aggregateHostSummary, type HostSummaryEntry } from "./hostSummary";
import type { ContainerAction } from "@shared/schema";
import { log } from "../../vite";
import {
  parseContainerStatus,
  parseUpStart,
  type ContainerDetail,
  type ContainerEnvVar,
  type ContainerMount,
  type ContainerStats,
  type ContainerSummary,
  type NormalizedNetwork,
  type NormalizedPort,
} from "../models/containers";

/** At most this many container stats calls in flight at the Docker socket. */
const STATS_CONCURRENCY = 5;

type DockerClient = InstanceType<typeof Docker>;

// One Dockerode instance per socket path and time limit, created on first use.
const clientCache = new Map<string, DockerClient>();

// Docker container IDs are hex; container names match [a-zA-Z0-9][a-zA-Z0-9_.-]+.
// Validated before every dockerode getContainer(id) call so a path segment or
// query string in `containerId` can never traverse `/containers/<id>/...` on
// the Docker socket.
export const CONTAINER_REF = /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}$/;

export function assertDockerContainerRef(containerId: string): void {
  if (typeof containerId !== "string" || !CONTAINER_REF.test(containerId)) {
    throw new HttpError("Invalid container id", 400);
  }
}

/**
 * Returns a Dockerode client for the given host config.
 * Throws 400 if the host has no Docker socket (e.g. CADVISOR_ONLY hosts).
 */
export function getDockerClientForHost(host: HostConfig, call: DockerCall = "call"): DockerClient {
  if (!host.docker?.socketPath) {
    throw new HttpError(`Host "${host.id}" (provider: ${host.provider}) does not have a Docker socket configured`, 400);
  }
  return dockerClient(host.docker.socketPath, call);
}

/**
 * How long Docker may be silent before a call fails. A call that never returns
 * would stop the alert worker and the metrics for good, because each waits for
 * its last round. Streams are quiet for hours, so they have no limit; an action
 * waits for the container's own stop time.
 */
export const DOCKER_TIMEOUT_MS = { call: 20_000, diskUsage: 120_000, action: 10 * 60_000, stream: 0 };

export type DockerCall = keyof typeof DOCKER_TIMEOUT_MS;

/** Returns a cached Dockerode client for an explicit socket path. */
export function dockerClient(socketPath: string, call: DockerCall = "call"): DockerClient {
  const timeout = DOCKER_TIMEOUT_MS[call];
  const key = `${timeout}:${socketPath}`;
  let client = clientCache.get(key);
  if (!client) {
    client = new Docker({ socketPath, timeout });
    if (timeout > 0) limitWholeCalls(client, timeout * 1.5);
    clientCache.set(key, client);
  }
  return client;
}

type Dial = (options: { isStream?: boolean }, callback: (error: unknown, data?: unknown) => void) => void;

/**
 * The timeout of docker-modem ends a silent connection, but when the answer had
 * already begun, or when Docker cuts the connection, the caller hears nothing.
 * So each call that collects its answer also has a limit for the whole of it.
 */
function limitWholeCalls(client: DockerClient, limitMs: number): void {
  const modem = client.modem as unknown as { dial: Dial };
  const dial = modem.dial.bind(modem);
  modem.dial = (options, callback) => {
    if (options.isStream) return dial(options, callback);
    let done = false;
    const once = (error: unknown, data?: unknown) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      callback(error, data);
    };
    const timer = setTimeout(() => once(new Error("Docker did not finish its answer")), limitMs);
    dial(options, once);
  };
}

/** Docker omits IP and PublicPort for unpublished ports, whatever the typings say. */
type DockerPortLike = Pick<Docker.Port, "PrivatePort" | "Type"> & { IP?: string; PublicPort?: number };

function normalizePorts(ports: DockerPortLike[] | undefined): NormalizedPort[] {
  if (!ports) return [];
  return ports.map((port) => ({
    ip: port.IP ?? null,
    privatePort: port.PrivatePort,
    publicPort: port.PublicPort ?? null,
    protocol: port.Type,
  }));
}

type NetworkSettingsLike = {
  Networks?: Record<
    string,
    {
      IPAddress?: string;
      Gateway?: string;
      MacAddress?: string;
    }
  >;
};

function normalizeNetworks(networkSettings: NetworkSettingsLike | undefined | null): NormalizedNetwork[] {
  if (!networkSettings?.Networks) return [];
  return Object.entries(networkSettings.Networks).map(([name, network]) => ({
    name,
    ipAddress: network.IPAddress || null,
    gateway: network.Gateway || null,
    macAddress: network.MacAddress || null,
  }));
}

/** Docker returns Cmd as an array; very old engines returned a plain string. */
export function commandString(cmd: unknown): string | null {
  if (Array.isArray(cmd)) return cmd.join(" ");
  return typeof cmd === "string" ? cmd : null;
}

function normalizeEnv(env?: string[] | null): ContainerEnvVar[] {
  if (!env) return [];
  return env
    .map((item) => {
      const [key, ...rest] = item.split("=");
      return {
        key,
        value: rest.join("=") ?? "",
      };
    })
    .filter((entry) => entry.key);
}

interface DockerMountLike {
  Source?: string;
  Destination: string;
  Mode?: string;
  RW?: boolean;
}

function normalizeMounts(mounts: DockerMountLike[] | undefined): ContainerMount[] {
  if (!mounts) return [];
  return mounts.map((mount) => ({
    source: mount.Source,
    destination: mount.Destination,
    mode: mount.Mode,
    rw: mount.RW,
  }));
}

function toContainerSummary(info: Docker.ContainerInfo, host: HostConfig): ContainerSummary {
  const labels = info.Labels ?? {};
  return {
    id: info.Id,
    hostId: host.id,
    provider: host.provider,
    name: info.Names?.[0]?.replace(/^\//, "") ?? info.Id,
    image: info.Image,
    state: info.State,
    status: info.Status ?? info.State,
    node: host.nodeLabel,
    createdAt: new Date(info.Created * 1000).toISOString(),
    labels,
    networks: normalizeNetworks(info.NetworkSettings),
    ports: normalizePorts(info.Ports),
    composeProject: labels["com.docker.compose.project"] ?? null,
    health: parseContainerStatus(info.Status).health,
    startedAt: parseUpStart(info.Status, Date.now()),
  };
}

export async function listContainers(host: HostConfig): Promise<ContainerSummary[]> {
  try {
    const client = getDockerClientForHost(host);
    const containers = await client.listContainers({ all: true });
    return containers.map((container) => toContainerSummary(container, host));
  } catch (error: unknown) {
    const { code } = errorInfo(error);
    // Check for permission errors when accessing docker socket
    if (code === "EACCES" || code === "EPERM") {
      throw new HttpError(
        `Docker access denied: Cannot read from ${host.docker?.socketPath || "/var/run/docker.sock"}. ` +
          `Please ensure the user has permission to access the Docker socket. ` +
          `Try: sudo usermod -aG docker $USER && newgrp docker, or adjust socket permissions.`,
        503,
        { code: "DOCKER_PERMISSION_DENIED" },
      );
    }

    // Check if docker daemon is not running or socket doesn't exist
    if (code === "ECONNREFUSED" || code === "ENOENT") {
      throw new HttpError(
        `Docker daemon unreachable: Cannot connect to ${host.docker?.socketPath || "/var/run/docker.sock"}. ` +
          `Please ensure Docker is running and the socket path is correct.`,
        503,
        { code: "DOCKER_UNAVAILABLE" },
      );
    }

    // Re-throw other errors
    throw error;
  }
}

export async function getContainerDetail(host: HostConfig, containerId: string): Promise<ContainerDetail> {
  assertDockerContainerRef(containerId);
  try {
    const client = getDockerClientForHost(host);
    const container = client.getContainer(containerId);
    const inspect = await container.inspect();

    // Unpublished ports have null bindings in the real API.
    const portMap = inspect.NetworkSettings?.Ports as Record<string, Docker.PortBinding[] | null> | undefined;
    const ports: NormalizedPort[] = portMap
      ? Object.entries(portMap).flatMap(([containerPort, bindings]) => {
          const [privatePort, protocol] = containerPort.split("/");
          if (!bindings || bindings.length === 0) {
            return [
              {
                ip: null,
                privatePort: Number(privatePort),
                publicPort: null,
                protocol,
              },
            ];
          }
          return bindings.map((binding) => ({
            ip: binding.HostIp ?? null,
            privatePort: Number(privatePort),
            publicPort: binding.HostPort ? Number(binding.HostPort) : null,
            protocol,
          }));
        })
      : [];

    const labels = inspect.Config?.Labels ?? {};
    const summary: ContainerSummary = {
      id: inspect.Id,
      hostId: host.id,
      provider: host.provider,
      name: inspect.Name?.replace(/^\//, "") ?? inspect.Id,
      image: inspect.Config?.Image ?? "",
      state: inspect.State?.Status ?? "unknown",
      status: inspect.State?.Status ?? "unknown",
      node: host.nodeLabel,
      createdAt: inspect.Created ? new Date(inspect.Created).toISOString() : new Date().toISOString(),
      labels,
      networks: normalizeNetworks(inspect.NetworkSettings),
      ports,
      composeProject: labels["com.docker.compose.project"] ?? null,
      health: inspect.State?.Health?.Status ?? null,
    };

    return {
      ...summary,
      command: commandString(inspect.Config?.Cmd),
      env: normalizeEnv(inspect.Config?.Env ?? []),
      mounts: normalizeMounts(inspect.Mounts),
      startedAt: dockerTime(inspect.State?.StartedAt),
    };
  } catch (error: unknown) {
    if (errorInfo(error).statusCode === 404) {
      throw new HttpError(`Container ${containerId} not found on host ${host.id}`, 404);
    }
    throw error;
  }
}

export async function getContainerStats(host: HostConfig, containerId: string): Promise<ContainerStats> {
  assertDockerContainerRef(containerId);
  const id = await fullContainerId(host, containerId);
  return statsCache.get(`ctr:${host.id}:${id}`, () => loadContainerStats(host, id));
}

/**
 * The full id of a container that is named by its name or the start of its id,
 * as Docker would read it. A reference that fits no container, or several,
 * comes back unchanged: Docker then gives the error.
 */
async function fullContainerId(host: HostConfig, ref: string): Promise<string> {
  assertDockerContainerRef(ref);
  if (/^[a-f0-9]{64}$/.test(ref)) return ref;
  const all = await getDockerClientForHost(host).listContainers({ all: true });
  const named = all.find((c) => c.Id === ref || c.Names?.includes(`/${ref}`));
  const started = all.filter((c) => c.Id.startsWith(ref));
  return named?.Id ?? (started.length === 1 ? started[0].Id : ref);
}

async function loadContainerStats(host: HostConfig, containerId: string): Promise<ContainerStats> {
  try {
    const client = getDockerClientForHost(host);
    const container = client.getContainer(containerId);
    const raw: RawDockerStats = await container.stats({ stream: false });

    const parsed = parseContainerInstant(raw);

    return {
      id: containerId,
      hostId: host.id,
      provider: host.provider,
      cpuPercent: parsed.cpuPct,
      memoryUsage: parsed.memBytes,
      memoryLimit: raw.memory_stats?.limit ?? 0,
      memoryPercent: parsed.memPct,
      networkRx: parsed.netRx,
      networkTx: parsed.netTx,
      blockRead: parsed.blkRead,
      blockWrite: parsed.blkWrite,
      timestamp: parsed.ts,
      // Docker answers for a stopped container too, with the time "never".
      stopped: raw.read !== undefined && dockerTime(raw.read) === null,
    };
  } catch (error: unknown) {
    if (errorInfo(error).statusCode === 404) {
      throw new HttpError(`Container ${containerId} not found on host ${host.id}`, 404);
    }
    throw error;
  }
}

/**
 * Convert a "since" value to a Unix timestamp (seconds) for the Docker API.
 * Accepts seconds-ago as a number or digit string ("3600"), durations
 * ("90s", "15m", "2h", "1d") and ISO timestamps. Returns undefined for
 * empty/invalid input. (Previously "3600s" became NaN and Docker silently
 * ignored the filter.)
 */
export function parseSince(since: number | string | undefined, now = Date.now()): number | undefined {
  if (since === undefined || since === null || since === "") return undefined;
  const nowSec = Math.floor(now / 1000);
  if (typeof since === "number") {
    return Number.isFinite(since) && since > 0 ? nowSec - Math.floor(since) : undefined;
  }
  const s = since.trim();
  if (/^\d+$/.test(s)) {
    const n = Number(s);
    return n > 0 ? nowSec - n : undefined;
  }
  const m = /^(\d+)\s*([smhd])$/i.exec(s);
  if (m) {
    const mult = { s: 1, m: 60, h: 3600, d: 86400 }[m[2].toLowerCase() as "s" | "m" | "h" | "d"];
    return nowSec - Number(m[1]) * mult;
  }
  const t = Date.parse(s);
  return Number.isNaN(t) ? undefined : Math.floor(t / 1000);
}

export interface LogOptions {
  tail?: number;
  since?: number | string;
  stdout?: boolean;
  stderr?: boolean;
  grep?: string;
  /** Most text to return (default MAX_LOG_BYTES); the end of the log is kept. */
  maxBytes?: number;
  /** Ends the read, also in the middle of an answer. */
  signal?: AbortSignal;
}

export const MAX_LOG_TAIL = 5000;

/**
 * Bounds a requested log tail to 1..MAX_LOG_TAIL. Docker treats a negative
 * tail as "all lines", so an unclamped value would buffer the whole log.
 */
export function clampLogTail(value: unknown, fallback = 500): number {
  const n = typeof value === "number" ? value : parseInt(String(value ?? ""), 10);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(Math.max(Math.trunc(n), 1), MAX_LOG_TAIL);
}

/** Most text one log answer holds. Docker counts lines, and one line can be 16 KB. */
export const MAX_LOG_BYTES = 4 * 1024 * 1024;

export async function getContainerLogs(
  host: HostConfig,
  containerId: string,
  options: LogOptions = {},
): Promise<string> {
  return (await readContainerLogs(host, containerId, options)).content;
}

/** The end of a container's log; `truncated` when the start was left out because of its size. */
export async function readContainerLogs(
  host: HostConfig,
  containerId: string,
  options: LogOptions = {},
): Promise<{ content: string; truncated: boolean }> {
  assertDockerContainerRef(containerId);
  try {
    const { tail = 500, since, stdout = true, stderr = true, maxBytes = MAX_LOG_BYTES, signal } = options;
    const stream = await openLogSnapshot(
      getDockerClientForHost(host),
      containerId,
      {
        stdout,
        stderr,
        tail: clampLogTail(tail),
        timestamps: true,
        follow: false,
        since: parseSince(since),
      },
      signal,
    );

    const demuxer = new DockerLogDemuxer();
    let pieces: string[] = [];
    let size = 0;
    let truncated = false;
    const keep = (text: string) => {
      pieces.push(text);
      size += text.length;
      if (size < 2 * maxBytes) return;
      pieces = [pieces.join("").slice(-maxBytes)];
      size = maxBytes;
      truncated = true;
    };
    for await (const chunk of stream) keep(demuxer.push(chunk as Buffer));
    keep(demuxer.end());

    let content = pieces.join("");
    if (truncated || content.length > maxBytes) {
      truncated = true;
      content = content.slice(-maxBytes);
      content = content.slice(content.indexOf("\n") + 1); // the first line is only a part
    }
    if (options.grep) content = content.split("\n").filter(grepFilter(options.grep)).join("\n");
    return { content, truncated };
  } catch (error: unknown) {
    if (errorInfo(error).statusCode === 404) {
      throw new HttpError(`Container ${containerId} not found`, 404);
    }
    throw error;
  }
}

/**
 * The app's own log holds what an error answer keeps from a VIEWER, for example
 * paths of the host. So it is for administrators, as it is on the host logs page.
 */
export async function assertMayReadLog(host: HostConfig, ref: string, role: string | undefined): Promise<void> {
  if (role !== "ADMIN" && isOwnId(await fullContainerId(host, ref))) {
    throw new HttpError("The log of ContainerYard itself is for administrators", 403, { expose: true });
  }
}

/** container.logs() of dockerode collects the whole answer unless it follows the log; this asks for the stream. */
function openLogSnapshot(
  client: DockerClient,
  containerId: string,
  options: Docker.ContainerLogsOptions,
  signal?: AbortSignal,
): Promise<NodeJS.ReadableStream> {
  return new Promise((resolve, reject) => {
    client.modem.dial(
      {
        path: `/containers/${containerId}/logs?`,
        method: "GET",
        isStream: true,
        statusCodes: { 200: true, 404: "no such container", 500: "server error" },
        options,
        abortSignal: signal,
      },
      (error: unknown, stream: unknown) => (error ? reject(error) : resolve(stream as NodeJS.ReadableStream)),
    );
  });
}

export async function streamContainerLogs(
  host: HostConfig,
  containerId: string,
  options: LogOptions,
  onData: (line: string) => void,
  onError: (err: Error) => void,
  /** Docker ended the log: the container stopped, restarted or was removed. */
  onEnd: () => void,
): Promise<() => void> {
  assertDockerContainerRef(containerId);
  try {
    const { stdout = true, stderr = true, grep } = options;
    const client = getDockerClientForHost(host, "stream");
    const container = client.getContainer(containerId);
    // Dockerode returns a Node.js stream despite the type signature saying ReadableStream
    const stream = (await container.logs({
      stdout,
      stderr,
      follow: true,
      tail: 100,
      timestamps: true,
    })) as unknown as NodeJS.ReadableStream & { destroy(): void };

    const keep = grepFilter(grep);
    // One demuxer per stream: frames can straddle chunk boundaries.
    const demuxer = new DockerLogDemuxer();
    const splitter = new LineSplitter();
    const deliver = (lines: string[]) => {
      for (const line of lines) if (line && keep(line)) onData(line);
    };
    stream.on("data", (chunk: Buffer) => deliver(splitter.push(demuxer.push(chunk))));
    stream.on("error", onError);
    let ended = false;
    const finish = () => {
      if (ended) return;
      ended = true;
      deliver([...splitter.push(demuxer.end()), ...splitter.end()]);
      onEnd();
    };
    stream.on("end", finish);
    stream.on("close", finish);

    return () => {
      stream.destroy();
    };
  } catch (error: unknown) {
    if (errorInfo(error).statusCode === 404) {
      throw new HttpError(`Container ${containerId} not found`, 404);
    }
    throw error;
  }
}

export interface BulkActionResult {
  id: string;
  name: string;
  outcome: "success" | "failed";
  /** Why it failed, as far as the user may know. */
  reason?: string;
}

/** The same action on several containers; one that fails does not hide what happened to the others. */
export async function performBulkAction(
  host: HostConfig,
  containers: Array<{ id: string; name: string }>,
  action: ContainerAction,
): Promise<BulkActionResult[]> {
  return Promise.all(
    containers.map(async ({ id, name }): Promise<BulkActionResult> => {
      try {
        await performAction(host, id, action);
        return { id, name, outcome: "success" };
      } catch (error) {
        log(`Failed to ${action} container ${name}`, "error", error);
        return { id, name, outcome: "failed", reason: publicErrorText(error, "Docker reported an error") };
      }
    }),
  );
}

export interface ActionResult {
  id: string;
  name?: string;
  /** Container state after the action; undefined after "remove". */
  state?: string;
  /** True when Docker reported the container was already in the target state. */
  noop?: boolean;
}

export async function performAction(
  host: HostConfig,
  containerId: string,
  action: ContainerAction,
): Promise<ActionResult> {
  assertDockerContainerRef(containerId);
  try {
    return await runAction(host, containerId, action);
  } finally {
    // State changed: the next stats/summary read must be fresh, not cached.
    invalidateHostStatsCache(host);
  }
}

/** Drop cached stats/summary for a host (and its socket). */
function invalidateHostStatsCache(host: HostConfig): void {
  statsCache.invalidate(`ctr:${host.id}:`);
  statsCache.invalidate(`hoststats:${host.id}`);
  if (host.docker?.socketPath) statsCache.invalidate(`summary:${host.docker.socketPath}`);
}

async function runAction(host: HostConfig, containerId: string, action: ContainerAction): Promise<ActionResult> {
  let name: string | undefined;
  let id: string;
  try {
    const client = getDockerClientForHost(host);
    const info = await client.getContainer(containerId).inspect();
    name = info.Name?.replace(/^\//, "");
    id = info.Id ?? containerId;
    if (action === "stop" || action === "pause" || action === "remove") {
      const part = await ownPart(client, { id, name, labels: info.Config?.Labels ?? {} });
      if (part) {
        throw new HttpError(
          `${name ?? id} is ${part}, and this page cannot start it again. Use the shell of the host.`,
          409,
        );
      }
    }
  } catch (error: unknown) {
    if (errorInfo(error).statusCode === 404) {
      throw new HttpError(`Container ${containerId} not found on host ${host.id}`, 404);
    }
    throw error;
  }

  // By id from here on: a name can move to another container at any time.
  const container = getDockerClientForHost(host, "action").getContainer(id);
  let noop = false;
  try {
    switch (action) {
      case "start":
        await container.start();
        break;
      case "stop":
        await container.stop();
        break;
      case "restart":
        await container.restart();
        break;
      case "pause":
        await container.pause();
        break;
      case "unpause":
        await container.unpause();
        break;
      case "remove":
        await container.remove({ force: true });
        return { id, name, noop: false };
      default:
        throw new HttpError(`Unsupported action: ${action}`, 400);
    }
  } catch (error: unknown) {
    const info = errorInfo(error);
    if (info.statusCode === 404) {
      throw new HttpError(`Container ${containerId} not found on host ${host.id}`, 404);
    }
    // 304 = already started / already stopped: treat as success.
    if (info.statusCode === 304 && (action === "start" || action === "stop")) {
      noop = true;
    } else if (info.statusCode === 409) {
      // e.g. pause on a stopped container, unpause on one that is not paused
      const reason = info.jsonMessage ?? info.reason ?? "conflict";
      throw new HttpError(`Cannot ${action} ${name ?? containerId}: ${reason}`, 409);
    } else {
      throw error;
    }
  }

  let state: string | undefined;
  try {
    const after = await container.inspect();
    state = after.State?.Status;
  } catch {
    // ignore: state is informational
  }
  return { id, name, state, noop };
}

interface ContainerStatSample {
  name: string;
  id: string;
  state: string;
  cpuPct: number;
  memBytes: number;
  memLimit: number;
}

/** The two dockerode calls the summary needs; lets tests pass a fake client. */
export interface SummaryDockerClient {
  listContainers(opts: { all: boolean }): Promise<Array<{ Id: string; Names?: string[]; State: string }>>;
  getContainer(id: string): { stats(opts: { stream: false }): Promise<RawDockerStats> };
}

export async function dockerHostSummary(socketPath: string) {
  return statsCache.get(`summary:${socketPath}`, () =>
    summarizeDockerClient(dockerClient(socketPath) as unknown as SummaryDockerClient),
  );
}

export async function summarizeDockerClient(d: SummaryDockerClient) {
  const infos = await d.listContainers({ all: false });
  const samples: Array<ContainerStatSample | null> = new Array(infos.length).fill(null);
  // One stats path for every caller: parseContainerInstant (working-set
  // memory, same formula as the per-container detail), with bounded
  // concurrency so a host with many containers cannot fan out unbounded
  // parallel stats calls at the Docker socket.
  await mapWithConcurrency(infos, STATS_CONCURRENCY, async (i, idx) => {
    try {
      const s = await d.getContainer(i.Id).stats({ stream: false });
      const parsed = parseContainerInstant(s);
      samples[idx] = {
        name: i.Names?.[0]?.replace(/^\//, "") ?? i.Id,
        id: i.Id,
        state: i.State,
        cpuPct: parsed.cpuPct,
        memBytes: parsed.memBytes,
        memLimit: s?.memory_stats?.limit ?? 0,
      };
    } catch {
      // A container that exits between the list and the stats call (restart,
      // image update) must not turn the whole host summary into an error.
      samples[idx] = null;
    }
  });
  const stats = samples.filter((s): s is ContainerStatSample => s !== null);
  const entries: Array<HostSummaryEntry<ContainerStatSample>> = stats.map((s) => ({
    sample: s,
    keys: [s.id],
    cpuPct: s.cpuPct,
    memBytes: s.memBytes,
    memLimitBytes: s.memLimit,
  }));
  return aggregateHostSummary(entries);
}
