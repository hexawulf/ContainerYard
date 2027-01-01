import { z } from "zod";

// Container Action
export const containerActionSchema = z.enum(["start", "stop", "restart", "pause", "unpause", "remove"]);
export type ContainerAction = z.infer<typeof containerActionSchema>;

// ==================== Prisma-backed Domain Schemas ====================

// Saved Searches
export interface SavedSearch {
  id: number;
  userId: string;
  name: string;
  description: string | null;
  query: string;
  createdAt: Date;
}

// Log Bookmarks
export interface LogBookmark {
  id: number;
  userId: string;
  containerId: string;
  timestamp: string;
  note: string | null;
  filters: string | null;
  createdAt: Date;
}

// Notification Channels
// 7.0: only webhook and native ntfy are accepted. The old email and browser
// types are rejected on save; rows that already hold them are shown as
// unsupported and skipped by the worker (they must not crash it).
const notificationChannelTypeSchema = z.enum(["webhook", "ntfy"]);
export type NotificationChannelType = z.infer<typeof notificationChannelTypeSchema>;

export const insertNotificationChannelSchema = z.object({
  name: z.string().min(1).max(255),
  type: notificationChannelTypeSchema,
  config: z.string().min(1),
  enabled: z.string().max(10).optional(),
});

// Alert Rules
// Condition types the worker evaluates. Unknown types stored by older
// versions evaluate to "not triggered" instead of crashing the worker.
export const alertConditionTypeSchema = z.enum([
  "container_status",
  "unhealthy",
  "restart_count",
  "cpu_percent",
  "memory_percent",
  "log_pattern",
]);
export type AlertConditionType = z.infer<typeof alertConditionTypeSchema>;

const OPERATORS = ["==", "!=", ">", "<", ">=", "<=", "contains"];
const STATE_OPERATORS = ["==", "!="];
const STATES: Partial<Record<string, string[]>> = {
  container_status: ["created", "running", "paused", "restarting", "removing", "exited", "dead", "missing"],
  unhealthy: ["healthy", "unhealthy", "starting", "unknown"],
};

/** Why a rule could never fire as it is meant, or null when it can. */
export function alertRuleProblem(rule: { conditionType: string; operator: string; threshold: string }): string | null {
  const { conditionType, operator, threshold } = rule;
  if (!OPERATORS.includes(operator)) return `Unknown operator: ${operator}`;
  if (["cpu_percent", "memory_percent", "restart_count"].includes(conditionType)) {
    if (operator === "contains") return 'This condition compares numbers, so "contains" does not fit';
    if (threshold.trim() === "" || !Number.isFinite(Number(threshold))) return "The threshold must be a number";
  }
  const states = STATES[conditionType];
  if (states && ![...STATE_OPERATORS, "contains"].includes(operator))
    return "A state can only be compared with ==, != or contains";
  if (states && STATE_OPERATORS.includes(operator) && !states.includes(threshold)) {
    return `The threshold must be one of: ${states.join(", ")}`;
  }
  return null;
}

/**
 * A container filter is a JSON object with optional names (exact names),
 * images (substring match) and labels (exact key/value) keys. Anything that
 * is not parseable as such an object is rejected on save and matches nothing
 * in the worker (an unreadable filter must never match every container).
 */
export function parseContainerFilter(raw: string | null | undefined): {
  names?: string[];
  images?: string[];
  labels?: Record<string, string>;
} | null {
  if (raw === null || raw === undefined || raw.trim() === "") return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) return null;
  const obj = parsed as Record<string, unknown>;
  const out: { names?: string[]; images?: string[]; labels?: Record<string, string> } = {};
  if (obj.names !== undefined) {
    if (!Array.isArray(obj.names) || !obj.names.every((n) => typeof n === "string")) return null;
    out.names = obj.names as string[];
  }
  if (obj.images !== undefined) {
    if (!Array.isArray(obj.images) || !obj.images.every((n) => typeof n === "string")) return null;
    out.images = obj.images as string[];
  }
  if (obj.labels !== undefined) {
    if (obj.labels === null || typeof obj.labels !== "object" || Array.isArray(obj.labels)) return null;
    const labels: Record<string, string> = {};
    for (const [k, v] of Object.entries(obj.labels as Record<string, unknown>)) {
      if (typeof v !== "string") return null;
      labels[k] = v;
    }
    out.labels = labels;
  }
  return out;
}

export const insertAlertRuleSchema = z.object({
  name: z.string().min(1).max(255),
  description: z.string().nullable().optional(),
  conditionType: z.string().min(1).max(50),
  operator: z.string().min(1).max(10),
  threshold: z.string().min(1).max(255),
  durationMinutes: z.number().int().min(0).optional(),
  containerFilter: z
    .string()
    .nullable()
    .optional()
    .refine((v) => v === null || v === undefined || v.trim() === "" || parseContainerFilter(v) !== null, {
      message: "containerFilter must be a JSON object with optional names, images and labels keys",
    }),
  channelId: z.number().int(),
  enabled: z.string().max(10).optional(),
});
export interface AlertRule {
  id: number;
  name: string;
  description: string | null;
  conditionType: string;
  operator: string;
  threshold: string;
  durationMinutes: number;
  containerFilter: string | null;
  channelId: number;
  enabled: string;
  createdAt: Date;
  updatedAt: Date;
}

// ==================== Disk clean-up ====================

/** At most this many images per clean-up request, and per preview. */
export const IMAGE_CLEANUP_MAX = 100;

/** The exact image ids to remove: full ids only, never a name, a tag or a prefix. */
export const imageCleanupSchema = z
  .object({
    ids: z
      .array(z.string().regex(/^sha256:[a-f0-9]{64}$/, "Invalid image id"))
      .min(1)
      .max(IMAGE_CLEANUP_MAX)
      .refine((ids) => new Set(ids).size === ids.length, "Duplicate image id"),
  })
  .strict();
