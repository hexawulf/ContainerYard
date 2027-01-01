/** The alert worker with an in-memory store, hosts, clock and receiver. */
import { AlertWorkerService, type AlertStore, type AlertWorkerDeps } from "../../src/services/alertWorker";
import type { AlertRule } from "@shared/schema";
import type { HostConfig } from "../../src/config/hosts";
import type { ContainerStats, ContainerSummary } from "../../src/models/containers";

export const dockerHost: HostConfig = {
  id: "local",
  name: "Local",
  provider: "DOCKER",
  nodeLabel: "local",
  docker: { socketPath: "/x.sock" },
};
export const remoteHost: HostConfig = {
  id: "edge",
  name: "Edge",
  provider: "CADVISOR_ONLY",
  nodeLabel: "edge",
  cadvisorUrl: "http://127.0.0.1:1/",
};

export function container(over: Partial<ContainerSummary> = {}): ContainerSummary {
  return {
    id: "c1",
    hostId: "local",
    provider: "DOCKER",
    name: "web",
    image: "nginx:1",
    state: "running",
    status: "Up",
    node: "local",
    createdAt: "2026-12-18T00:00:00.000Z",
    labels: {},
    networks: [],
    ports: [],
    ...over,
  };
}

export function rule(over: Partial<AlertRule> = {}): AlertRule {
  return {
    id: 1,
    name: "r1",
    description: null,
    conditionType: "container_status",
    operator: "==",
    threshold: "exited",
    durationMinutes: 0,
    containerFilter: null,
    channelId: 7,
    enabled: "true",
    createdAt: new Date(0),
    updatedAt: new Date(0),
    ...over,
  };
}

export interface Row {
  id: number;
  ruleId: number;
  hostId: string | null;
  containerId: string;
  containerName: string;
  resolved: boolean;
  createdAt?: number;
}

export function setup(over: { hosts?: HostConfig[]; rows?: Row[] } = {}) {
  const w = {
    rules: [rule()],
    containers: { local: [container()], edge: [] } as Record<string, ContainerSummary[] | Error>,
    cpu: 0 as number | Error,
    logs: "",
    logsTruncated: false,
    logReads: 0,
    rows: over.rows ?? [],
    sent: [] as string[],
    sendFails: false,
    createFails: false,
    now: 1_000_000_000,
    stats: null as null | ((host: HostConfig, id: string) => Promise<ContainerStats>),
    send: null as null | ((channelId: number, message: string) => Promise<void>),
    channelExists: true,
    unresolvedFails: 0,
  };
  const store: AlertStore = {
    enabledRules: async () => w.rules,
    lastFired: async (ruleIds, hostId, containerId) =>
      Math.max(
        0,
        ...w.rows
          .filter((r) => ruleIds.includes(r.ruleId) && r.hostId === hostId && r.containerId === containerId)
          .map((r) => r.createdAt ?? 0),
      ),
    channel: async (id) =>
      w.channelExists ? { id, name: "hook", type: "webhook", config: "{}", enabled: "true" } : null,
    unresolved: async () => {
      if (w.unresolvedFails-- > 0) throw new Error("database is locked");
      return w.rows.filter((r) => !r.resolved).sort((a, b) => b.id - a.id);
    },
    createHistory: async (row) => {
      if (w.createFails) throw new Error("database is locked");
      const id = w.rows.length + 1;
      w.rows.push({
        id,
        resolved: false,
        createdAt: w.now,
        ruleId: row.ruleId,
        hostId: row.hostId,
        containerId: row.containerId,
        containerName: row.containerName,
      });
      return id;
    },
    resolveHistory: async (ids) => {
      for (const r of w.rows) if (ids.includes(r.id)) r.resolved = true;
    },
  };
  const deps: AlertWorkerDeps = {
    store,
    hosts: () => over.hosts ?? [dockerHost],
    listContainers: async (h) => {
      const list = w.containers[h.id];
      if (list instanceof Error) throw list;
      return list;
    },
    getStats: async (host, id) => {
      if (w.stats) return w.stats(host, id);
      if (w.cpu instanceof Error) throw w.cpu;
      return { cpuPercent: w.cpu, memoryPercent: 0 } as ContainerStats;
    },
    getLogs: async () => {
      w.logReads += 1;
      return { content: w.logs, truncated: w.logsTruncated };
    },
    getRestartCount: async () => 0,
    trackRestarts: async () => undefined,
    send: async (channel, message) => {
      if (w.send) return w.send(Number(channel.id), message);
      if (w.sendFails) throw new Error("receiver is down");
      w.sent.push(message);
    },
    now: () => w.now,
  };
  const worker = new AlertWorkerService(deps);
  /** One check, 30 seconds after the last one. */
  const check = async (times = 1) => {
    for (let i = 0; i < times; i++) {
      await worker.checkAlerts();
      w.now += 30_000;
    }
  };
  return { w, check, worker, newWorker: () => new AlertWorkerService(deps) };
}
