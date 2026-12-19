// Type definitions live in shared/monitoring.ts (single source for client and
// server); this module re-exports them and adds the Status-string parsers.
export * from "@shared/monitoring";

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
  // Docker rounds 60-119 s to "About a minute" and roughly one hour to "About an hour".
  const m = /^Up (\d+|About an?) ([a-z]+)/i.exec(s);
  if (!m) return null;
  const unit = UP_UNITS[m[2].toLowerCase()];
  if (!unit) return null;
  const count = /^\d/.test(m[1]) ? Number(m[1]) : 1;
  return new Date(now - count * unit).toISOString();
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
