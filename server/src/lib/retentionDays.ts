import { log } from "../../vite";

/**
 * Days from a *_RETENTION_DAYS variable: empty means the default, 0 means keep
 * for ever. A value that is not a number keeps everything too, with a warning:
 * rows deleted because of a typing mistake do not come back.
 */
export function retentionDays(name: string, fallback: number, env: NodeJS.ProcessEnv = process.env): number {
  const raw = env[name]?.trim() ?? "";
  if (raw === "") return fallback;
  const days = Number(raw);
  if (Number.isFinite(days) && days >= 0) return Math.floor(days);
  log(`${name}=${raw} is not a number of days; nothing is deleted until it is corrected`, "warn");
  return 0;
}
