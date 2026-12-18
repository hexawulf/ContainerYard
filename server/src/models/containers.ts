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
