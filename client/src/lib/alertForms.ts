import { parseContainerFilter } from "@shared/schema";

/**
 * The alert forms show only a part of what a rule or channel can hold. These
 * helpers change that part and keep the rest (label and image filters, webhook
 * headers and payload, ntfy priority), which only the API can set.
 */

export function parseConfig(config: string): Record<string, unknown> {
  try {
    const parsed: unknown = JSON.parse(config);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

/** The channel config with the form's fields set and every other key kept. */
export function channelConfig(
  existing: Record<string, unknown>,
  type: "webhook" | "ntfy",
  form: { url: string; topic: string; title: string },
): string {
  const next: Record<string, unknown> = { ...existing, url: form.url };
  delete next.topic;
  delete next.title;
  if (type === "ntfy") {
    next.topic = form.topic;
    if (form.title) next.title = form.title;
  }
  return JSON.stringify(next);
}

export function filterNames(filter: string | null): string {
  return parseContainerFilter(filter)?.names?.join(", ") ?? "";
}

/** "images nginx and labels tier=db", or "" when the filter holds names only. */
export function otherFilterParts(filter: string | null): string {
  const parsed = parseContainerFilter(filter);
  const parts: string[] = [];
  if (parsed?.images) parts.push(`images ${parsed.images.join(", ")}`);
  if (parsed?.labels)
    parts.push(
      `labels ${Object.entries(parsed.labels)
        .map(([k, v]) => `${k}=${v}`)
        .join(", ")}`,
    );
  return parts.join(" and ");
}

/** The filter with new names and its other parts kept; null when nothing is left to filter by. */
export function withNames(filter: string | null, names: string): string | null {
  const { images, labels } = parseContainerFilter(filter) ?? {};
  const list = names
    .split(",")
    .map((n) => n.trim())
    .filter(Boolean);
  const next = {
    ...(list.length > 0 ? { names: list } : {}),
    ...(images ? { images } : {}),
    ...(labels ? { labels } : {}),
  };
  return Object.keys(next).length > 0 ? JSON.stringify(next) : null;
}
