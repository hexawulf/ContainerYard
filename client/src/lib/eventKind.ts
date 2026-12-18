import type { HostEventItem } from "@/hooks/useHostEvents";

/**
 * B4/F2: map a raw Docker event action to the coarse kinds the UI shows
 * (list badges and timeline marks). The raw action string is always kept
 * for display; this only picks the colour/icon family.
 */
export type EventKind = "start" | "stop" | "restart" | "health" | "other";

const STOP_ACTIONS = new Set(["die", "stop", "kill", "destroy", "oom", "pause"]);

export function eventKind(action: string): EventKind {
  if (action === "start") return "start";
  if (action === "restart") return "restart";
  if (action.startsWith("health_status")) return "health";
  if (STOP_ACTIONS.has(action)) return "stop";
  return "other";
}

/** TimelineStrip mark type for an event (marks exist for the four kinds). */
export function timelineMarkType(action: string): "start" | "stop" | "health" | "restart" | null {
  const kind = eventKind(action);
  return kind === "other" ? null : kind;
}

/** Short human label for an event row / mark tooltip. */
export function eventLabel(event: HostEventItem): string {
  const name = event.containerName ?? event.containerId.slice(0, 12);
  const action = event.action.startsWith("health_status")
    ? event.action.replace("health_status:", "health")
    : event.action;
  return `${action} · ${name}`;
}

/** Colour family for an event badge / timeline mark, by raw action. */
export type EventTone = "running" | "danger" | "warning" | "muted";

export function eventTone(action: string): EventTone {
  if (action === "start") return "running";
  if (action === "restart") return "warning";
  if (action.startsWith("health_status")) {
    // Docker emits "health_status: healthy" / "health_status: unhealthy"
    // (space after the colon); "unhealthy" itself ends with "healthy",
    // so test for the bad word, not the good one.
    return action.includes("unhealthy") ? "danger" : "running";
  }
  return "muted";
}
