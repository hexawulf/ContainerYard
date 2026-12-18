import { errorMessage } from "../lib/httpError";
import { validateWebhookUrl } from "../lib/safeWebhook";

export function webhookConfigError(type: unknown, config: unknown): string | null {
  if (type !== "webhook") return null;
  try {
    const parsed = typeof config === "string" ? JSON.parse(config) : config;
    const url =
      typeof parsed === "object" && parsed !== null ? (parsed as { url?: unknown }).url : undefined;
    validateWebhookUrl(url);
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
