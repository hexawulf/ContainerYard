/**
 * Synthetic data for the 7.0 design proposal mockups on /styleguide.
 * Every name here is fictional: no real host, container, image or path
 * from any deployment appears on this public page.
 */

export type Status = "running" | "unhealthy" | "restarting" | "exited" | "paused";

export interface MockContainer {
  name: string;
  image: string;
  status: Status;
  cpu: number; // percent
  mem: number; // percent
  memText: string;
  ports: string;
  stack?: string;
}

export const MOCK_HOST = "edge-01";

export const MOCK_CONTAINERS: MockContainer[] = [
  { name: "api-gateway", image: "registry.example.com/shop/api:2.4.1", status: "running", cpu: 12.4, mem: 38, memText: "384 MB / 1 GB", ports: "443 → 8080/tcp", stack: "shopfront" },
  { name: "worker-queue", image: "registry.example.com/shop/worker:2.4.1", status: "running", cpu: 4.1, mem: 22, memText: "221 MB / 1 GB", ports: "—", stack: "pipelines" },
  { name: "edge-cache", image: "redis:7-alpine", status: "running", cpu: 0.8, mem: 12, memText: "120 MB / 512 MB", ports: "6379 → 6379/tcp", stack: "shopfront" },
  { name: "billing-svc", image: "registry.example.com/shop/billing:1.9.0", status: "unhealthy", cpu: 31.7, mem: 64, memText: "640 MB / 1 GB", ports: "—", stack: "shopfront" },
  { name: "web-frontend", image: "registry.example.com/shop/web:2.4.1", status: "running", cpu: 2.2, mem: 18, memText: "180 MB / 512 MB", ports: "80 → 3000/tcp", stack: "shopfront" },
  { name: "metrics-agent", image: "registry.example.com/ops/agent:0.8.2", status: "restarting", cpu: 0.4, mem: 6, memText: "60 MB / 256 MB", ports: "—" },
  { name: "log-shipper", image: "registry.example.com/ops/shipper:0.8.2", status: "running", cpu: 1.1, mem: 9, memText: "90 MB / 256 MB", ports: "—" },
  { name: "batch-jobs", image: "registry.example.com/shop/batch:2.4.1", status: "exited", cpu: 0, mem: 0, memText: "0 MB / 1 GB", ports: "—", stack: "pipelines" },
];

export const MOCK_SUMMARY = {
  avgCpu: "6.8%",
  memUsed: "1.6 GB",
  running: "6 of 8",
  topCpu: { name: "billing-svc", value: "31.7%" },
  topMem: { name: "billing-svc", value: "640 MB" },
};

export const MOCK_METRICS = [
  { label: "CPU", value: "6.8%", pct: 7, status: "running" as const },
  { label: "Memory", value: "1.6 GB", pct: 41, status: "running" as const },
  { label: "Net RX", value: "1.2 MB/s", pct: 12, status: "info" as const },
  { label: "Net TX", value: "864 KB/s", pct: 9, status: "info" as const },
  { label: "Disk read", value: "2.1 MB/s", pct: 21, status: "neutral" as const },
  { label: "Disk write", value: "448 KB/s", pct: 4, status: "neutral" as const },
];

/** CPU history for the timeline sparkline (percent, oldest first). */
export const MOCK_CPU_SERIES = [4, 6, 5, 9, 14, 11, 8, 7, 12, 18, 24, 31, 22, 14, 9, 7, 6, 8, 7, 6];
export const MOCK_MEM_SERIES = [30, 32, 31, 34, 38, 41, 44, 47, 52, 58, 61, 64, 60, 55, 50, 46, 43, 41, 40, 38];

export interface MockLogLine {
  time: string;
  level: "INFO" | "WARN" | "ERROR" | "DEBUG";
  text: string;
}

export const MOCK_LOG_LINES: MockLogLine[] = [
  { time: "07:14:02", level: "INFO", text: "request served path=/api/items/1 status=200 ms=4" },
  { time: "07:14:02", level: "INFO", text: "request served path=/api/items/2 status=200 ms=2" },
  { time: "07:14:03", level: "WARN", text: "cache miss ratio high key=items:5 ratio=0.82" },
  { time: "07:14:03", level: "DEBUG", text: "health probe succeeded host=edge-cache" },
  { time: "07:14:04", level: "ERROR", text: "upstream timeout service=billing-svc retry=1/3" },
  { time: "07:14:04", level: "INFO", text: "request served path=/api/items/3 status=200 ms=11" },
  { time: "07:14:05", level: "WARN", text: "memory usage above 80% container=billing-svc pct=84" },
  { time: "07:14:05", level: "INFO", text: "request served path=/api/items/4 status=200 ms=3" },
];

export interface MockAlertRule {
  name: string;
  description: string;
  type: string;
  state: "firing" | "resolved" | "ok";
  lastTriggered: string;
  channel: string;
}

export const MOCK_ALERT_RULES: MockAlertRule[] = [
  { name: "Container unhealthy", description: "Any container reports unhealthy for 2 minutes", type: "state", state: "firing", lastTriggered: "07:12:44", channel: "ntfy://ops-alerts" },
  { name: "CPU above 90%", description: "Host CPU above 90% for 5 minutes", type: "metric", state: "ok", lastTriggered: "—", channel: "ntfy://ops-alerts" },
  { name: "Restart loop", description: "More than 3 restarts in 10 minutes", type: "restarts", state: "resolved", lastTriggered: "06:58:02", channel: "https://hooks.example.com/cy" },
  { name: "Log text match", description: "ERROR lines containing 'timeout'", type: "log", state: "ok", lastTriggered: "—", channel: "https://hooks.example.com/cy" },
];

export interface MockHostLogSource {
  name: string;
  description: string;
  path: string;
  available: boolean;
}

export const MOCK_HOST_LOG_SOURCES: MockHostLogSource[] = [
  { name: "Nginx access log", description: "Reverse proxy request log", path: "/var/log/nginx/access.log", available: true },
  { name: "Nginx error log", description: "Reverse proxy error log", path: "/var/log/nginx/error.log", available: true },
  { name: "PM2 api process", description: "stdout/stderr of the api process", path: "pm2://api", available: true },
  { name: "Docker json log", description: "Container runtime log driver output", path: "/var/lib/docker/containers/*/json.log", available: false },
];

/** Status token name per container status (tailwind status-* colors). */
export const STATUS_TOKEN: Record<Status, "running" | "warning" | "danger" | "neutral"> = {
  running: "running",
  unhealthy: "danger",
  restarting: "warning",
  exited: "neutral",
  paused: "warning",
};

export const STATUS_LABEL: Record<Status, string> = {
  running: "running",
  unhealthy: "unhealthy",
  restarting: "restarting",
  exited: "exited",
  paused: "paused",
};
