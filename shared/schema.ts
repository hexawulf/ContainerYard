import { z } from "zod";

// Stats Data Point
export const statsDataPointSchema = z.object({
  ts: z.string(),
  cpuPct: z.number(),
  memPct: z.number(),
  netRx: z.number(),
  netTx: z.number(),
});

export type StatsDataPoint = z.infer<typeof statsDataPointSchema>;

// Container Action
export const containerActionSchema = z.enum(['start', 'stop', 'restart', 'pause', 'unpause', 'remove']);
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
export const insertNotificationChannelSchema = z.object({
  name: z.string().min(1).max(255),
  type: z.string().min(1).max(50),
  config: z.string().min(1),
  enabled: z.string().max(10).optional(),
});

// Alert Rules
export const insertAlertRuleSchema = z.object({
  name: z.string().min(1).max(255),
  description: z.string().nullable().optional(),
  conditionType: z.string().min(1).max(50),
  operator: z.string().min(1).max(10),
  threshold: z.string().min(1).max(255),
  durationMinutes: z.number().int().min(0).optional(),
  containerFilter: z.string().nullable().optional(),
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
