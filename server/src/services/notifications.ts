/**
 * Notification delivery shared by the alert worker and the alerts routes.
 * (Previously duplicated in both files, with an unguarded fetch() to the
 * user-supplied webhook URL.)
 */
import { postWebhook } from "../lib/safeWebhook";

export interface ChannelLike {
  id: number | string;
  type: string;
  config: string;
}

/** Channel config as stored (JSON). Every field is optional and checked before use. */
interface ChannelConfig {
  url?: unknown;
  payload?: unknown;
  headers?: unknown;
  to?: unknown;
  subject?: unknown;
  topic?: unknown;
  title?: unknown;
  priority?: unknown;
  tags?: unknown;
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function parseConfig(channel: ChannelLike): ChannelConfig {
  let parsed: unknown;
  try {
    parsed = JSON.parse(channel.config);
  } catch {
    throw new Error(`Invalid JSON in notification channel config for channel ${channel.id}`);
  }
  return isRecord(parsed) ? parsed : {};
}

function stringHeaders(v: unknown): Record<string, string> {
  if (!isRecord(v)) return {};
  return Object.fromEntries(Object.entries(v).map(([k, val]) => [k, String(val)]));
}

async function sendWebhookNotification(config: ChannelConfig, message: string): Promise<void> {
  const { status } = await postWebhook(
    typeof config.url === "string" ? config.url : "",
    {
      text: message,
      message,
      timestamp: new Date().toISOString(),
      ...(isRecord(config.payload) ? config.payload : {}),
    },
    stringHeaders(config.headers),
  );
  if (status < 200 || status >= 300) {
    throw new Error(
      status >= 300 && status < 400
        ? `Webhook returned redirect ${status}; redirects are not followed`
        : `Webhook failed with status ${status}`,
    );
  }
}

const NTFY_PRIORITIES: Record<string, number> = { min: 1, low: 2, default: 3, high: 4, max: 5, urgent: 5 };

/** ntfy wants a number from 1 to 5 in a JSON message; its names are accepted too. */
function ntfyPriority(v: unknown): number | undefined {
  const n = typeof v === "string" ? (NTFY_PRIORITIES[v.trim().toLowerCase()] ?? Number(v)) : v;
  return typeof n === "number" && Number.isInteger(n) && n >= 1 && n <= 5 ? n : undefined;
}

function ntfyTags(v: unknown): string[] | undefined {
  const raw = typeof v === "string" ? v.split(",") : Array.isArray(v) ? v.map(String) : [];
  const tags = raw.map((t) => t.trim()).filter(Boolean);
  return tags.length > 0 ? tags : undefined;
}

/**
 * Native ntfy delivery. ntfy reads JSON only at the server's root URL, with the
 * topic in the body; JSON sent to {url}/{topic} arrives as raw text. Goes
 * through the same SSRF-safe postWebhook as generic webhooks, so a user-supplied
 * ntfy server URL cannot reach internal services.
 */
async function sendNtfyNotification(config: ChannelConfig, message: string): Promise<void> {
  const base = typeof config.url === "string" ? config.url.replace(/\/+$/, "") : "";
  const topic = typeof config.topic === "string" ? config.topic.trim() : "";
  if (!base || !topic) {
    throw new Error("ntfy channel config needs a url and a topic");
  }
  const { status } = await postWebhook(
    `${base}/`,
    {
      topic,
      message,
      title: typeof config.title === "string" && config.title ? config.title : "ContainerYard Alert",
      priority: ntfyPriority(config.priority),
      tags: ntfyTags(config.tags),
    },
    stringHeaders(config.headers),
  );
  if (status < 200 || status >= 300) {
    throw new Error(
      status >= 300 && status < 400
        ? `ntfy returned redirect ${status}; redirects are not followed`
        : `ntfy failed with status ${status}`,
    );
  }
}

export class UnsupportedChannelTypeError extends Error {
  constructor(type: string) {
    super(`Unsupported notification type: ${type}`);
    this.name = "UnsupportedChannelTypeError";
  }
}

export async function sendNotification(channel: ChannelLike, message: string): Promise<void> {
  const config = parseConfig(channel);
  switch (channel.type) {
    case "webhook":
      return sendWebhookNotification(config, message);
    case "ntfy":
      return sendNtfyNotification(config, message);
    default:
      // The old email/browser types (and anything unknown) are no longer
      // accepted on save; rows that still hold them fail loudly here so the
      // caller can skip them without crashing (the worker does exactly that).
      throw new UnsupportedChannelTypeError(channel.type);
  }
}
