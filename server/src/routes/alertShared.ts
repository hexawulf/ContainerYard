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
