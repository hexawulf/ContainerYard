import type { Response } from "express";
import { errorMessage } from "../lib/httpError";
import { validateWebhookUrl } from "../lib/safeWebhook";

/**
 * Validates a channel config on save. Webhook and ntfy URLs both go through
 * validateWebhookUrl (the SSRF guard); ntfy additionally needs a topic.
 * Returns an error message, or null when the config is acceptable.
 */
export function webhookConfigError(type: unknown, config: unknown): string | null {
  if (type !== "webhook" && type !== "ntfy") return null;
  try {
    const parsed = typeof config === "string" ? JSON.parse(config) : config;
    if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
      return "Channel config must be a JSON object";
    }
    const obj = parsed as { url?: unknown; topic?: unknown };
    validateWebhookUrl(obj.url);
    if (type === "ntfy") {
      if (typeof obj.topic !== "string" || obj.topic.trim() === "") {
        return "ntfy channel config needs a topic";
      }
    }
    return null;
  } catch (error: unknown) {
    return errorMessage(error) || "Invalid webhook configuration";
  }
}

export function parseIntParam(value: string): number | null {
  const n = parseInt(value, 10);
  return Number.isNaN(n) ? null : n;
}

export function isNotFoundError(error: unknown): boolean {
  return typeof error === "object" && error !== null && (error as { code?: string }).code === "P2025";
}

/**
 * Tells the audit row what was created, changed or deleted. Only the names of
 * the changed fields: the config of a channel holds credentials. The one value
 * is "enabled", because a switched-off alert is what somebody would look for.
 */
export function auditChange(
  res: Response,
  item: { id: number; name: string },
  changed: { enabled?: string } = {},
): void {
  const fields = Object.keys(changed).map((key) => (key === "enabled" ? `enabled=${changed.enabled}` : key));
  res.locals.auditChange = `${JSON.stringify(item.name)} (id ${item.id})${fields.length ? `; changed: ${fields.join(", ")}` : ""}`;
}
