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
  /** Docker healthcheck state ("healthy" | "unhealthy" | "starting"), null when there is no healthcheck or the provider cannot see one. */
  health?: string | null;
  /** When the container actually started (approximate in the list path, exact in the detail path), null when not running. */
  startedAt?: string | null;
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

export interface ContainerDetail extends ContainerSummary {
  command?: string | null;
  env: ContainerEnvVar[];
  mounts: ContainerMount[];
  startedAt?: string | null;
}

interface BaseStats {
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
  /** Docker answers for a stopped container too: all values are 0. */
  stopped?: boolean;
}

export interface ContainerStats extends BaseStats {}

type AuthMethod = "password" | "google";

export interface SessionUser {
  id: string;
  email: string;
  role: "ADMIN" | "VIEWER";
  authMethod?: AuthMethod;
}

export interface StackSummary {
  name: string;
  containers: ContainerSummary[];
  containerCount: number;
  runningCount: number;
  stoppedCount: number;
  restartingCount: number;
  pausedCount: number;
  healthStatus: "healthy" | "unhealthy" | "partial" | "unknown";
}

export interface NormalizedStats {
  cpuPct: number;
  memPct: number;
  memBytes: number;
  memLimitBytes?: number;
  blkRead: number;
  blkWrite: number;
  netRx: number;
  netTx: number;
  ts: string;
  /** The container is not running, so the values say nothing. */
  stopped?: boolean;
}

/** One line of the disk usage card. Sizes are bytes. */
export interface DiskUsageEntry {
  total: number;
  /** In use: images with a container, running containers, mounted volumes. Null when Docker does not say. */
  active: number | null;
  size: number;
  reclaimable: number;
}

export interface DiskUsage {
  images: DiskUsageEntry;
  containers: DiskUsageEntry;
  volumes: DiskUsageEntry;
  buildCache: DiskUsageEntry;
}

/** An image without a name that no container uses. */
export interface DanglingImage {
  id: string;
  createdAt: string;
  size: number;
  /** The part of the size that no other image shares; null when Docker does not say. */
  uniqueSize: number | null;
}

export interface DanglingImages {
  /** All of them; `images` holds the oldest ones up to the limit of one clean-up. */
  total: number;
  images: DanglingImage[];
}

export interface ImageCleanupResult {
  id: string;
  outcome: "removed" | "skipped" | "failed";
  reason?: string;
}
