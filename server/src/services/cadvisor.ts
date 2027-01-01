import { Gate } from "../lib/gate";
import { HttpError, errorInfo, errorMessage } from "../lib/httpError";
import {
  effectiveMemoryLimit,
  MAX_ANSWER_BYTES,
  MAX_CONTAINER_BYTES,
  parseCadvisorContainer,
  parseMachineMemory,
  readCadvisorJson,
  type CadvisorContainer,
} from "../lib/cadvisorData";
import type { HostConfig } from "../config/hosts";
import { withTimeLimit } from "../lib/timeLimit";
import { statsCache } from "../lib/ttlCache";
import { scrubUrlCredentials } from "../lib/scrubUrl";
import { aggregateHostSummary, type HostSummaryEntry } from "./hostSummary";
import { log } from "../../vite";
import type { ContainerDetail, ContainerStats, ContainerSummary } from "../models/containers";

/**
 * Most containers read from one host. Every id becomes rows in the metrics
 * table, so a host that invents ids could fill the disk.
 */
const MAX_CONTAINERS = 1000;
/** Most entries looked at. cAdvisor lists all cgroups, and only some of them are containers. */
const MAX_ENTRIES = 10_000;
const crowdedHosts = new Set<string>();

const HOST_MEMORY_TTL_MS = 60 * 60_000;
/** A host that does not say how much memory it has is asked again after this time. */
const HOST_MEMORY_RETRY_MS = 5 * 60_000;
/** The first question may hold up an answer this long; later ones never do. */
const HOST_MEMORY_WAIT_MS = 3_000;
const hostMemories = new Map<string, { bytes: number | undefined; askAt: number; first: Promise<void> }>();

/**
 * Memory of the machine behind a cAdvisor address, or undefined when it does
 * not say. Never fails. A known value stays in use while it is asked for again:
 * without it, memory alerts would resolve and fire once more.
 */
async function hostMemory(baseUrl: string): Promise<number | undefined> {
  const base = baseUrl.replace(/\/+$/, "");
  let entry = hostMemories.get(base);
  if (!entry || Date.now() >= entry.askAt) {
    const current = (entry ??= { bytes: undefined, askAt: 0, first: Promise.resolve() });
    hostMemories.set(base, current);
    const isFirst = current.askAt === 0;
    current.askAt = Date.now() + HOST_MEMORY_RETRY_MS;
    const asked = readHostMemory(base).then((bytes) => {
      if (bytes === undefined) return;
      current.bytes = bytes;
      current.askAt = Date.now() + HOST_MEMORY_TTL_MS;
    });
    if (isFirst)
      current.first = Promise.race([asked, new Promise<void>((r) => setTimeout(r, HOST_MEMORY_WAIT_MS).unref())]);
  }
  await entry.first;
  return entry.bytes;
}

async function readHostMemory(base: string): Promise<number | undefined> {
  try {
    return await withTimeLimit(REQUEST_TIMEOUT_MS, async (signal) => {
      const response = await fetch(`${base}/api/v1.3/machine`, { redirect: "error", signal });
      if (!response.ok) {
        await response.body?.cancel();
        return undefined;
      }
      return parseMachineMemory(await readCadvisorJson(response, signal));
    });
  } catch {
    return undefined;
  }
}

/** The Docker containers in an answer, with checked values. */
function dockerContainersOf(data: unknown, hostLabel: string): CadvisorContainer[] {
  const containers: CadvisorContainer[] = [];
  for (const raw of Array.isArray(data) ? data.slice(0, MAX_ENTRIES) : []) {
    // The name first: it is cheap to check, and it sorts out most entries.
    const name = (raw as { name?: unknown } | null)?.name;
    if (typeof name !== "string" || name.length > 1024 || !isDockerContainerPath(name)) continue;
    const container = parseCadvisorContainer(raw);
    if (!container) continue;
    if (containers.length >= MAX_CONTAINERS) {
      if (!crowdedHosts.has(hostLabel)) {
        crowdedHosts.add(hostLabel);
        log(`[cAdvisor] ${hostLabel} reports more than ${MAX_CONTAINERS} containers; the others are left out`, "warn");
      }
      break;
    }
    containers.push(container);
  }
  return containers;
}

// Possible cAdvisor API endpoints to try, in order of preference
const CADVISOR_ENDPOINTS = [
  "/api/v1.3/subcontainers",
  "/api/v1.0/subcontainers",
  "/api/v2.0/subcontainers",
  "/subcontainers",
];

const REQUEST_TIMEOUT_MS = 10_000;

/**
 * Answers of one server that are read at the same time. A list can need some
 * hundred megabytes of memory while it is read, and a server can send slowly
 * on purpose.
 */
const listGates = new Map<string, Gate>();
const containerGates = new Map<string, Gate>();

function gateFor(gates: Map<string, Gate>, url: string, atOnce: number): Gate {
  const { origin } = new URL(url);
  let gate = gates.get(origin);
  if (!gate) gates.set(origin, (gate = new Gate(atOnce, 50)));
  return gate;
}

/** One answer about containers, as JSON. The time limit includes the wait for a free place. */
async function readContainers(
  url: string,
  { single = false, signal }: { single?: boolean; signal?: AbortSignal } = {},
): Promise<unknown> {
  const gate = single ? gateFor(containerGates, url, 5) : gateFor(listGates, url, 2);
  const read = async (ends: AbortSignal) => {
    const response = await requestContainers(url, ends);
    if (!response.ok) {
      await response.body?.cancel();
      throw new HttpError(`cAdvisor request failed: ${response.status}`, response.status);
    }
    return readCadvisorJson(response, ends, single ? MAX_CONTAINER_BYTES : MAX_ANSWER_BYTES);
  };
  return withTimeLimit(REQUEST_TIMEOUT_MS, (ends) => gate.run(() => read(ends), ends), signal);
}

/** cAdvisor servers (or proxies in front of them) that only take GET. */
const getOnlyOrigins = new Set<string>();
const POST_REFUSED = new Set([400, 403, 405, 501]);

/**
 * Read container data. Without a body cAdvisor sends about 60 samples per
 * container (14 MB for a small NAS), which can time out over a slow link. Only
 * the last two are used, so the v1.3 API is asked for two. A server that
 * refuses the POST is asked with a plain GET, then and from then on.
 */
async function requestContainers(url: string, signal: AbortSignal): Promise<Response> {
  const { origin, pathname } = new URL(url);
  // redirect "error": only the configured address is asked.
  if (pathname.includes("/api/v1.3/") && !getOnlyOrigins.has(origin)) {
    const response = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ num_stats: 2 }),
      redirect: "error",
      signal,
    });
    if (!POST_REFUSED.has(response.status)) return response;
    await response.body?.cancel();
    getOnlyOrigins.add(origin);
  }
  return fetch(url, { redirect: "error", signal });
}

// Error tracking for rate limiting
const errorLogTimestamps = new Map<string, number[]>();
const ERROR_LOG_WINDOW_MS = 60000; // 1 minute window
const MAX_ERRORS_PER_WINDOW = 3; // Max 3 errors per window

function shouldLogError(hostId: string): boolean {
  const now = Date.now();
  const timestamps = errorLogTimestamps.get(hostId) || [];

  // Remove old timestamps outside the window
  const recentTimestamps = timestamps.filter((ts) => now - ts < ERROR_LOG_WINDOW_MS);

  if (recentTimestamps.length >= MAX_ERRORS_PER_WINDOW) {
    return false; // Rate limit exceeded
  }

  recentTimestamps.push(now);
  errorLogTimestamps.set(hostId, recentTimestamps);
  return true;
}

/**
 * True only for cgroups that are Docker containers: the path ends in a 64-hex
 * container ID, as `/docker/<id>` (cgroup v1, e.g. NAS appliances) or
 * `/system.slice/docker-<id>.scope` (cgroup v2). Excludes the parent `/docker`
 * cgroup and daemon units such as `/system.slice/pkg-ContainerManager-dockerd.service`,
 * which the old "path contains docker" test let through on NAS hosts.
 */
/**
 * A cAdvisor base URL for log lines: userinfo (user:password@) and the query
 * string are dropped so credentials in the configured URL never reach logs.
 * Unparseable values are not echoed at all.
 */
export function urlForLog(raw: string): string {
  try {
    const u = new URL(raw);
    return `${u.protocol}//${u.host}${u.pathname === "/" ? "" : u.pathname}`;
  } catch {
    return "<invalid URL>";
  }
}

export { scrubUrlCredentials };

export function isDockerContainerPath(name: string): boolean {
  // Anchored at both ends: every parent segment must be a plain cgroup name
  // (no "." or ".." segments, no "?", "#" or "%"), because the value is also
  // used to build cAdvisor request paths.
  return /^(?:\/[A-Za-z0-9_][A-Za-z0-9._-]*)*\/docker[-/][0-9a-f]{64}(?:\.scope)?$/i.test(name);
}

function extractContainerId(name: string): string {
  // Handle different container ID formats
  // Format 1: /system.slice/docker-{containerId}.scope
  // Format 2: /docker/{containerId}
  // Format 3: {containerId}

  if (name.includes("/system.slice/docker-") && name.endsWith(".scope")) {
    return name.replace(/^\/system\.slice\/docker-|\.scope$/g, "");
  }

  if (name.startsWith("/docker/")) {
    return name.replace(/^\/docker\//, "");
  }

  return name.replace(/^\/?docker\/?/, "");
}

/**
 * Display name for a cAdvisor container: its first alias (the Docker name,
 * when cAdvisor can see the Docker daemon), else the container id taken from
 * the cgroup path. (A cgroup v2 container without aliases used to be shown
 * as "system.slice/docker-<id>.scope".)
 */
export function cadvisorDisplayName(aliases: string[] | undefined, cgroupName: string | undefined): string {
  const alias = aliases?.[0];
  const name = alias ? alias.replace(/^\/?docker\//, "").replace(/^\//, "") : extractContainerId(cgroupName ?? "");
  // Docker allows only these characters. A name goes into log lines and messages, so nothing else may.
  return name.slice(0, 255).replace(/[^A-Za-z0-9_./-]/g, "_");
}

function computeName(container: CadvisorContainer): string {
  return cadvisorDisplayName(container.aliases, container.name);
}

/**
 * CPU use between two cAdvisor samples, as a percentage of ONE core (the
 * `docker stats` convention, also used for Docker hosts): 100 = one core
 * fully busy, 250 = two and a half cores.
 *
 * It needs no core count. The previous code divided by `per_cpu_usage.length`
 * and, on cgroup v2 hosts where that array is absent, by `spec.cpu.limit`,
 * which is CPU shares (e.g. 1024), so the result was close to zero.
 */
export function cpuPercentFromSamples(
  previous: { timestamp: string; cpu?: { usage?: { total?: number } } } | undefined,
  latest: { timestamp: string; cpu?: { usage?: { total?: number } } } | undefined,
): number {
  const prevTotal = previous?.cpu?.usage?.total;
  const latestTotal = latest?.cpu?.usage?.total;
  if (!previous || !latest || prevTotal === undefined || latestTotal === undefined) return 0;
  const elapsedNs = (new Date(latest.timestamp).getTime() - new Date(previous.timestamp).getTime()) * 1e6;
  const usedNs = latestTotal - prevTotal;
  if (!(elapsedNs > 0) || !(usedNs > 0)) return 0;
  return (usedNs / elapsedNs) * 100;
}

function assertContainerPath(containerId: string): void {
  // The id is appended to the cAdvisor URL. Only real container cgroup paths
  // are allowed, so it cannot be used to reach other paths on that host.
  if (!isDockerContainerPath(containerId)) {
    throw new HttpError("Container not found", 404);
  }
}

function computeStats(
  host: HostConfig,
  containerId: string,
  container: CadvisorContainer,
  machineMemory: number | undefined,
): ContainerStats {
  const { stats } = container;
  const latest = stats[stats.length - 1];
  const previous = stats[stats.length - 2];

  const cpuPercent = cpuPercentFromSamples(previous, latest);

  const memoryUsage = latest?.memory?.working_set ?? latest?.memory?.usage ?? 0;
  const memoryLimit = effectiveMemoryLimit(container.spec?.memory?.limit, machineMemory);
  const memoryPercent = memoryLimit > 0 ? (memoryUsage / memoryLimit) * 100 : 0;

  let networkRx = 0;
  let networkTx = 0;
  for (const iface of latest?.network?.interfaces ?? []) {
    networkRx += iface.rx_bytes ?? 0;
    networkTx += iface.tx_bytes ?? 0;
  }

  let blockRead = 0;
  let blockWrite = 0;
  if (latest?.diskio?.io_service_bytes_recursive) {
    for (const entry of latest.diskio.io_service_bytes_recursive) {
      const op = entry.op?.toLowerCase();
      if (op === "read") blockRead += entry.value ?? 0;
      if (op === "write") blockWrite += entry.value ?? 0;
    }
  } else if (latest?.diskio?.io_service_bytes) {
    for (const entry of latest.diskio.io_service_bytes) {
      blockRead += entry.stats?.Read ?? entry.stats?.read ?? 0;
      blockWrite += entry.stats?.Write ?? entry.stats?.write ?? 0;
    }
  }

  return {
    id: containerId,
    hostId: host.id,
    provider: host.provider,
    cpuPercent,
    memoryUsage,
    memoryLimit,
    memoryPercent,
    networkRx,
    networkTx,
    blockRead,
    blockWrite,
    timestamp: latest?.timestamp || new Date().toISOString(),
  };
}

function toSummary(host: HostConfig, container: CadvisorContainer): ContainerSummary {
  const labels = container.spec?.labels ?? {};
  // For cAdvisor, we use the original container.name as the ID
  // This is the path that cAdvisor expects (e.g., /docker/{id} or /system.slice/docker-{id}.scope)
  return {
    id: container.name,
    hostId: host.id,
    provider: host.provider,
    name: computeName(container),
    image: container.spec?.image ?? "",
    state: "running",
    status: "running",
    node: host.nodeLabel,
    createdAt: container.spec?.creation_time ?? new Date().toISOString(),
    labels,
    networks: [],
    ports: [],
    composeProject: labels["com.docker.compose.project"] ?? null,
    // cAdvisor has no Docker healthchecks or start times: same shape, nulls.
    health: null,
    startedAt: null,
  };
}

class CadvisorService {
  private workingEndpoint: string | null = null;
  private endpointProbePromise: Promise<string> | null = null;

  /** hostId is for log lines: any user can read the log of this container, and the address is not for them. */
  constructor(
    private readonly baseUrl: string,
    private readonly hostId: string,
  ) {}

  private buildUrl(path: string): string {
    const base = this.baseUrl.endsWith("/") ? this.baseUrl.slice(0, -1) : this.baseUrl;
    const suffix = path.startsWith("/") ? path : `/${path}`;
    return `${base}${suffix}`;
  }

  private async fetchJson(path: string, options?: { single: boolean; signal?: AbortSignal }): Promise<unknown> {
    try {
      return await readContainers(this.buildUrl(path), options);
    } catch (error: unknown) {
      const { name } = errorInfo(error);
      if (name === "AbortError" || name === "TimeoutError") {
        throw new HttpError("cAdvisor request timed out", 504);
      }
      throw error;
    }
  }

  private async fetchContainer(containerId: string, signal?: AbortSignal): Promise<CadvisorContainer> {
    const container = parseCadvisorContainer(
      await this.fetchJson(`/api/v1.3/containers${containerId}`, { single: true, signal }),
    );
    if (!container) throw new HttpError("cAdvisor sent an unusable answer", 502);
    return container;
  }

  /**
   * Probe cAdvisor endpoints to find a working one
   */
  private async probeEndpoint(): Promise<string> {
    if (this.workingEndpoint) {
      return this.workingEndpoint;
    }

    if (this.endpointProbePromise) {
      return this.endpointProbePromise;
    }

    this.endpointProbePromise = (async () => {
      const errors: string[] = [];

      for (const endpoint of CADVISOR_ENDPOINTS) {
        try {
          const url = this.buildUrl(endpoint);
          const response = await withTimeLimit(5000, (signal) =>
            fetch(url, { method: "HEAD", redirect: "error", signal }),
          );

          if (response.ok) {
            this.workingEndpoint = endpoint;
            log(`[cAdvisor] Found working endpoint: ${endpoint} for host ${this.hostId}`);
            return endpoint;
          }
        } catch (err: unknown) {
          errors.push(`${endpoint}: ${scrubUrlCredentials(errorMessage(err))}`);
        }
      }

      // If none worked, default to the first one and let it fail with proper error
      log(`[cAdvisor] No working endpoint found for host ${this.hostId}. Tried: ${errors.join(", ")}`, "warn");
      this.workingEndpoint = CADVISOR_ENDPOINTS[0];
      return this.workingEndpoint;
    })();

    return this.endpointProbePromise;
  }

  async listContainers(host: HostConfig): Promise<ContainerSummary[]> {
    const entries = await this.listContainerStats(host);
    return entries.map((entry) => entry.container);
  }

  async listContainerStats(host: HostConfig): Promise<Array<{ container: ContainerSummary; stats: ContainerStats }>> {
    try {
      const endpoint = await this.probeEndpoint();
      const [answer, machineMemory] = await Promise.all([this.fetchJson(endpoint), hostMemory(this.baseUrl)]);
      return dockerContainersOf(answer, `host ${host.id}`).map((container) => ({
        container: toSummary(host, container),
        stats: computeStats(host, container.name, container, machineMemory),
      }));
    } catch (error: unknown) {
      const { message, status } = errorInfo(error);
      if (shouldLogError(host.id)) {
        log(`[cAdvisor] Failed to list containers for host ${host.id}: ${message}`, "error");
      }

      // Create appropriate error based on the failure (never echo internal baseUrl to clients)
      if (status === 404) {
        throw new HttpError(`cAdvisor endpoint not found (404) for host ${host.id}`, 502, {
          code: "CADVISOR_ENDPOINT_NOT_FOUND",
          hostId: host.id,
        });
      }

      if (status === 504 || message.includes("timed out")) {
        throw new HttpError(`cAdvisor request timed out for host ${host.id}`, 504, {
          code: "CADVISOR_TIMEOUT",
          hostId: host.id,
        });
      }

      // Generic cAdvisor error
      throw new HttpError(`cAdvisor service error for host ${host.id}: ${message}`, 502, {
        code: "CADVISOR_ERROR",
        hostId: host.id,
        originalError: message,
      });
    }
  }

  /** Name and image of a container. It fails without a line in the log: a container that just ended is not a problem. */
  async identify(containerId: string, signal: AbortSignal): Promise<{ name: string; image: string }> {
    assertContainerPath(containerId);
    const container = await this.fetchContainer(containerId, signal);
    return { name: computeName(container), image: container.spec?.image ?? "" };
  }

  async getContainer(host: HostConfig, containerId: string): Promise<ContainerDetail> {
    assertContainerPath(containerId);
    try {
      // For cAdvisor, containerId is the full container path (e.g., /docker/{id} or /system.slice/docker-{id}.scope)
      // We need to query cAdvisor using this exact path
      const container = await this.fetchContainer(containerId);

      const summary = toSummary(host, container);

      return {
        ...summary,
        env: [],
        mounts: [],
        command: null,
        startedAt: container.spec?.creation_time ?? null,
      };
    } catch (error: unknown) {
      if (shouldLogError(host.id)) {
        log(`[cAdvisor] Failed to get container details for host ${host.id}, container ${containerId}`, "error", error);
      }
      throw error;
    }
  }

  async getStats(host: HostConfig, containerId: string): Promise<ContainerStats> {
    assertContainerPath(containerId);
    return statsCache.get(`cadvisor:ctr:${host.id}:${containerId}`, async () => {
      try {
        // containerId is the full cAdvisor path
        const [container, machineMemory] = await Promise.all([
          this.fetchContainer(containerId),
          hostMemory(this.baseUrl),
        ]);
        return computeStats(host, containerId, container, machineMemory);
      } catch (error: unknown) {
        if (shouldLogError(host.id)) {
          log(`[cAdvisor] Failed to get container stats for host ${host.id}, container ${containerId}`, "error", error);
        }
        throw error;
      }
    });
  }
}

const cadvisorServiceCache = new Map<string, CadvisorService>();

export function getCadvisorService(host: HostConfig): CadvisorService | null {
  const cadvisorBase = host.cadvisorUrl?.trim();
  if (!cadvisorBase) {
    log(`Host ${host.id} does not have a configured cAdvisor URL`, "warn");
    return null;
  }

  try {
    new URL(cadvisorBase);
  } catch {
    log(`Host ${host.id} has an invalid cAdvisor URL`, "warn");
    return null;
  }

  if (!cadvisorServiceCache.has(cadvisorBase)) {
    cadvisorServiceCache.set(cadvisorBase, new CadvisorService(cadvisorBase, host.id));
  }

  return cadvisorServiceCache.get(cadvisorBase)!;
}

type CadStat = {
  name: string;
  id: string;
  cgroupPath?: string;
  image?: string;
  state?: string;
  cpuPct?: number;
  memBytes?: number;
  memLimitBytes?: number;
};

async function listCadvisorContainers(baseUrl: string): Promise<CadStat[]> {
  const normalizedBase = baseUrl.replace(/\/+$/, "");
  const [answer, machineMemory] = await Promise.all([
    readContainers(`${normalizedBase}/api/v1.3/subcontainers`),
    hostMemory(baseUrl),
  ]);
  const out: CadStat[] = [];
  for (const c of dockerContainersOf(answer, "a host")) {
    const name = computeName(c);

    const id = extractContainerId(c.name);
    const last = c.stats[c.stats.length - 1];
    const prev = c.stats[c.stats.length - 2];
    const mem = last?.memory?.working_set ?? last?.memory?.usage ?? 0;
    const lim = effectiveMemoryLimit(c.spec?.memory?.limit, machineMemory);

    out.push({
      name,
      id,
      cgroupPath: c.name,
      image: c.spec?.image,
      state: "running",
      cpuPct: cpuPercentFromSamples(prev, last),
      memBytes: mem,
      memLimitBytes: lim,
    });
  }

  return out;
}

export async function hostSummary(baseUrl: string) {
  return statsCache.get(`cadvisor:summary:${baseUrl}`, async () => {
    const arr = await listCadvisorContainers(baseUrl);
    const entries: Array<HostSummaryEntry<CadStat>> = arr.map((c) => ({
      sample: c,
      keys: c.cgroupPath ? [c.cgroupPath, c.id] : [c.id],
      cpuPct: c.cpuPct ?? 0,
      memBytes: c.memBytes ?? 0,
      memLimitBytes: c.memLimitBytes ?? 0,
    }));
    return aggregateHostSummary(entries);
  });
}
