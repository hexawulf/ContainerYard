import { clsx, type ClassValue } from "clsx"
import { twMerge } from "tailwind-merge"

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs))
}

export function ensureArray<T>(v: unknown): T[] {
  return Array.isArray(v) ? v as T[] : []
}

/** Lightweight relative time formatter (replaces date-fns formatDistanceToNow). */
export function formatRelativeTime(input: Date | string | number, addSuffix = true): string {
  const date = input instanceof Date ? input : new Date(input);
  const diffSec = Math.round((Date.now() - date.getTime()) / 1000);
  if (Number.isNaN(diffSec)) return "unknown";

  const abs = Math.abs(diffSec);
  let label: string;
  if (abs < 45) {
    label = "less than a minute";
  } else if (abs < 90) {
    label = "1 minute";
  } else if (abs < 2700) {
    label = `${Math.round(abs / 60)} minutes`;
  } else if (abs < 5400) {
    label = "about 1 hour";
  } else if (abs < 86400) {
    label = `about ${Math.round(abs / 3600)} hours`;
  } else if (abs < 172800) {
    label = "1 day";
  } else if (abs < 2592000) {
    label = `${Math.round(abs / 86400)} days`;
  } else if (abs < 31536000) {
    const months = Math.max(1, Math.round(abs / 2592000));
    label = months === 1 ? "about 1 month" : `${months} months`;
  } else {
    const years = Math.max(1, Math.round(abs / 31536000));
    label = years === 1 ? "about 1 year" : `${years} years`;
  }

  if (!addSuffix) return label;
  return diffSec >= 0 ? `${label} ago` : `in ${label}`;
}

/** Port mappings read host -> container, the way Docker writes them (D9). */
export function formatPorts(
  ports: Array<{ privatePort: number; publicPort?: number | null; protocol: string }> | undefined,
): string {
  if (!ports || ports.length === 0) return "—";
  return ports
    .map((p) =>
      p.publicPort ? `${p.publicPort} → ${p.privatePort}/${p.protocol}` : `${p.privatePort}/${p.protocol}`,
    )
    .join(", ");
}

/** "Started" label: when the container actually started, not when it was created (D4). */
export function startedLabel(detail: {
  createdAt?: string | null;
  startedAt?: string | null;
}): string {
  const start = detail.startedAt ?? detail.createdAt;
  if (!start) return "unknown";
  // Short on purpose: the longer wordings wrap on phone, and the page jumps when the text changes.
  return formatRelativeTime(start).replace("less than a minute ago", "just now").replace("about ", "");
}

/** Bytes per second. A rate that is not known yet is a dash. */
export function formatRate(bytesPerSecond: number | null | undefined): string {
  if (bytesPerSecond === null || bytesPerSecond === undefined) return "—";
  if (!(bytesPerSecond > 0)) return "0 B/s";
  const units = ["B/s", "KB/s", "MB/s", "GB/s"];
  const exponent = Math.max(0, Math.min(Math.floor(Math.log(bytesPerSecond) / Math.log(1024)), units.length - 1));
  const value = bytesPerSecond / 1024 ** exponent;
  return `${value.toFixed(value >= 100 || exponent === 0 ? 0 : 1)} ${units[exponent]}`;
}

/** Memory of a container: percent of its limit, or bytes when nothing says how much it may use. */
export function formatMemory(stats: { memPct: number; memBytes: number; memLimitBytes?: number }): string {
  return stats.memLimitBytes || !stats.memBytes ? `${stats.memPct.toFixed(1)}%` : formatBytes(stats.memBytes);
}

/** Memory in the container list: bytes first, because limits differ, and the share of the limit apart from it. */
export function memoryCell(stats: { memPct: number; memBytes: number; memLimitBytes?: number }): { value: string; share: string | null } {
  if (!stats.memBytes && !stats.memLimitBytes) return { value: formatMemory(stats), share: null };
  return {
    value: formatBytes(stats.memBytes),
    share: stats.memLimitBytes ? `${stats.memPct.toFixed(1)}% of ${formatBytes(stats.memLimitBytes)} limit` : null,
  };
}

/** An image name with the first 12 digits of its digest, as Docker writes it. */
export function shortImage(image: string): string {
  return image.replace(/(sha256:[0-9a-f]{12})[0-9a-f]{52}/, "$1…");
}

/** One byte formatter for the whole client (was three slightly different copies). */
export function formatBytes(bytes?: number): string {
  if (!bytes || bytes <= 0) return "0 B";
  const units = ["B", "KB", "MB", "GB", "TB"];
  const exponent = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1);
  const value = bytes / Math.pow(1024, exponent);
  return `${value.toFixed(value >= 10 ? 0 : 1)} ${units[exponent]}`;
}
