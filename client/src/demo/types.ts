// client/src/demo/types.ts
// The state of one demo tab. Everything here is made up; only reserved names
// and addresses appear (example.com, 192.0.2.*, 203.0.113.*, ghcr.io/example/*).

import type { HostSummary, NormalizedPort, NormalizedNetwork } from "@shared/monitoring";

export type Clock = () => number;

type LogKind =
  | "web"
  | "api"
  | "worker"
  | "db"
  | "cache"
  | "migrate"
  | "grafana"
  | "prometheus"
  | "generic";

export interface DemoContainer {
  id: string;
  hostId: string;
  name: string;
  image: string;
  project: string | null;
  state: string;
  health: string | null;
  createdAt: string;
  startedAt: string | null;
  exitedAt: string | null;
  /** Start of the current or last run. Stays set after a stop, so the log and the counters keep their place. */
  runStartedAt: string;
  /** Pauses of this run; the open one has no end yet. Nothing is logged or counted during a pause. */
  pauses: { from: number; to: number | null }[];
  /** Whether the image defines a healthcheck; without one the container never has a health. */
  healthcheck: boolean;
  exitCode: number | null;
  restartCount: number;
  cpuBase: number;
  memMB: number;
  limitMB: number;
  kind: LogKind;
  ports: NormalizedPort[];
  networks: NormalizedNetwork[];
  labels: Record<string, string>;
}

/** A container on the cAdvisor-only NAS host: visible, with start and stop events, but no logs or actions. */
export interface DemoNasContainer {
  id: string;
  name: string;
  image: string;
  cpuBase: number;
  memMB: number;
  limitMB: number;
}

export interface DemoEvent {
  id: number;
  hostId: string;
  containerId: string;
  containerName: string | null;
  action: string;
  attributes: Record<string, string> | null;
  createdAt: string;
}

export interface DemoRule {
  id: number;
  name: string;
  description: string | null;
  conditionType: string;
  operator: string;
  threshold: string;
  durationMinutes: number;
  containerFilter: string | null;
  channelId: number;
  enabled: string;
  createdAt: string;
  updatedAt: string;
}

export interface DemoChannel {
  id: number;
  name: string;
  type: string;
  config: string;
  enabled: string;
  createdAt: string;
  updatedAt: string;
}

export type DemoSeverity = "info" | "warning" | "critical";

export interface DemoAlert {
  id: number;
  ruleId: number;
  containerId: string;
  containerName: string;
  message: string;
  severity: DemoSeverity;
  acknowledgedAt: string | null;
  acknowledgedBy: string | null;
  resolvedAt: string | null;
  hostId: string | null;
  createdAt: string;
}

export interface DemoAudit {
  id: number;
  createdAt: string;
  userId: string | null;
  userEmail: string | null;
  action: string;
  outcome: string;
  hostId: string | null;
  target: string | null;
  detail: string | null;
  ip: string | null;
}

export interface DemoBookmark {
  id: number;
  userId: string;
  containerId: string;
  timestamp: string;
  note: string | null;
  filters: string | null;
  createdAt: string;
}

export interface DemoSavedSearch {
  id: number;
  userId: string;
  name: string;
  description: string | null;
  query: string;
  createdAt: string;
}

export interface DemoUser {
  id: string;
  email: string;
  role: "ADMIN" | "VIEWER";
  authMethod: "password";
  createdAt: string;
  updatedAt: string;
}

/** Per-rule evaluation memory: the hold window and the open alert, like alertWorker's maps. */
interface DemoRuleState {
  /** Alert id of the currently firing alert, null when resolved. */
  firedAlertId: number | null;
  /** When the condition started to hold (ms), for durationMinutes. */
  holdingSinceMs: number | null;
  /** Last check (ms) of a sampled rule (CPU, memory, log text). */
  checkedAtMs: number | null;
  /** Log lines of this run already seen by log_pattern rules. */
  logCursor: number;
  logRun: string | null;
}

export interface DemoWorld {
  seed: number;
  /** When this demo tab was created (ms); a reload creates a new world. */
  bootedAt: number;
  hosts: HostSummary[];
  containers: DemoContainer[];
  nas: DemoNasContainer[];
  events: DemoEvent[];
  eventSeq: number;
  rules: DemoRule[];
  ruleSeq: number;
  channels: DemoChannel[];
  channelSeq: number;
  alerts: DemoAlert[];
  alertSeq: number;
  ruleState: Record<string, DemoRuleState>;
  audit: DemoAudit[];
  auditSeq: number;
  bookmarks: DemoBookmark[];
  bookmarkSeq: number;
  savedSearches: DemoSavedSearch[];
  savedSearchSeq: number;
  users: DemoUser[];
  restarts: { containerId: string; at: string }[];
  removedImageIds: string[];
}

/** One answer of the demo API: JSON body, or plain text with a content type. */
export interface DemoResponse {
  status: number;
  json?: unknown;
  text?: string;
  contentType?: string;
  headers?: Record<string, string>;
}
