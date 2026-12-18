export type HostProvider = "DOCKER" | "CADVISOR_ONLY";

export interface HostSummary {
  id: string;
  name: string;
  provider: HostProvider;
  nodeLabel: string;
  dozzleUrl?: string | null;
}

export interface NormalizedPort {
  ip?: string | null;
  privatePort: number;
  publicPort?: number | null;
  protocol: string;
}

export interface NormalizedNetwork {
  name: string;
  ipAddress?: string | null;
  gateway?: string | null;
  macAddress?: string | null;
}

export interface ContainerEnvVar {
  key: string;
  value: string;
}

export interface ContainerMount {
  source?: string | null;
  destination: string;
  mode?: string | null;
  rw?: boolean | null;
}

export interface ContainerSummary {
  id: string;
  hostId: string;
  provider: HostProvider;
  name: string;
  image: string;
  state: string;
  status: string;
  node: string;
  createdAt: string;
  labels: Record<string, string>;
  networks: NormalizedNetwork[];
  ports: NormalizedPort[];
  composeProject?: string | null;
  /** Docker healthcheck state ("healthy" | "unhealthy" | "starting"), null when the container has no healthcheck or the provider cannot see one (cAdvisor). */
  health?: string | null;
  /** When the container actually started (exact from inspect in the detail path, approximate from the Status string in the list path), null when not running. */
  startedAt?: string | null;
}

const UP_UNITS: Record<string, number> = {
  second: 1e3,
  seconds: 1e3,
  minute: 60e3,
  minutes: 60e3,
  hour: 3600e3,
  hours: 3600e3,
  day: 86400e3,
  days: 86400e3,
  week: 7 * 86400e3,
  weeks: 7 * 86400e3,
  month: 30 * 86400e3,
  months: 30 * 86400e3,
  year: 365 * 86400e3,
  years: 365 * 86400e3,
};

/**
 * Approximate start time from the list Status string ("Up 2 hours"), which is
 * all the list API offers — the detail path uses the exact inspect value.
 * Returns null when the container is not running.
 */
export function parseUpStart(status: string | null | undefined, now: number): string | null {
  if (!status) return null;
  const s = status.replace(/\s*\([^)]*\)\s*$/, "").trim();
  if (/^Up Less than a second/i.test(s)) return new Date(now).toISOString();
  const m = /^Up (\d+) ([a-z]+)/i.exec(s);
  if (!m) return null;
  const unit = UP_UNITS[m[2].toLowerCase()];
  if (!unit) return null;
  return new Date(now - Number(m[1]) * unit).toISOString();
}

/**
 * Reads the Docker healthcheck state and the exit code out of the Status
 * string the list API returns ("Up 2 hours (healthy)", "Exited (0) 2 hours
 * ago"), so callers get health without one inspect call per container.
 * Anything unparseable yields nulls.
 */
export function parseContainerStatus(status: string | null | undefined): {
  health: "healthy" | "unhealthy" | "starting" | null;
  exitCode: number | null;
} {
  const s = status ?? "";
  let health: "healthy" | "unhealthy" | "starting" | null = null;
  if (/\(healthy\)/i.test(s)) health = "healthy";
  else if (/\(unhealthy\)/i.test(s)) health = "unhealthy";
  else if (/\(health:\s*starting\)/i.test(s)) health = "starting";

  let exitCode: number | null = null;
  const m = /^Exited \((\d+)\)/i.exec(s);
  if (m) exitCode = Number(m[1]);

  return { health, exitCode };
}

export interface ContainerDetail extends ContainerSummary {
  command?: string | null;
  env: ContainerEnvVar[];
  mounts: ContainerMount[];
  startedAt?: string | null;
}

export interface ContainerStats {
  id: string;
  hostId: string;
  provider: HostProvider;
  cpuPercent: number;
  memoryUsage: number;
  memoryLimit: number;
  memoryPercent: number;
  networkRx: number;
  networkTx: number;
  blockRead: number;
  blockWrite: number;
  timestamp: string;
}

export type AuthMethod = "password" | "google";

export interface SessionUser {
  id: string;
  email: string;
  role: "ADMIN" | "VIEWER";
  authMethod?: AuthMethod;
}
