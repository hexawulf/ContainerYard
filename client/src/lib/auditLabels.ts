import type { StatusTone } from "@/components/StatusPill";

/** One row of GET /api/audit. */
export interface AuditRow {
  id: number;
  createdAt: string;
  userEmail: string | null;
  action: string;
  outcome: string;
  hostId: string | null;
  target: string | null;
  detail: string | null;
  ip: string | null;
}

/** Filter choices; `prefix` is what the API matches the start of an action with. */
export const AUDIT_CATEGORIES = [
  { value: "all", label: "Everything", prefix: "" },
  { value: "container", label: "Containers", prefix: "container." },
  { value: "stack", label: "Stacks", prefix: "stack." },
  { value: "image", label: "Images", prefix: "image." },
  { value: "auth", label: "Sign-in", prefix: "auth." },
  { value: "user", label: "Users", prefix: "user." },
  { value: "alert", label: "Alerts", prefix: "alert." },
  { value: "hostlogs", label: "Host logs", prefix: "hostlogs." },
] as const;

const SPECIAL: Record<string, string> = {
  "auth.login": "Sign in",
  "auth.logout": "Sign out",
  "auth.password_change": "Change own password",
  "user.password_reset": "Reset password",
  "user.role_change": "Change role",
  "hostlogs.read": "Read host log",
  "alert.acknowledge": "Acknowledge alert",
  "alert.history.delete": "Delete alert history",
};

/** "container.stop" reads "Stop container"; an action this list does not know stays as it is. */
export function auditActionLabel(action: string): string {
  const special = SPECIAL[action];
  if (special) return special;
  const m = /^(?:alert\.)?(container|stack|image|user|channel|rule)\.([a-z]+)$/.exec(action);
  return m ? `${m[2][0].toUpperCase()}${m[2].slice(1)} ${m[1]}` : action;
}

export function auditOutcome(outcome: string): { tone: StatusTone; label: string } {
  if (outcome === "success") return { tone: "running", label: "done" };
  if (outcome === "denied") return { tone: "warning", label: "denied" };
  // Sent to Docker, and no result was stored: the app stopped before it came.
  if (outcome === "started") return { tone: "info", label: "started" };
  return { tone: "danger", label: outcome === "failure" ? "failed" : outcome };
}

/** Image and container ids are 64 characters long; 12 are enough to recognise one. */
export function shortId(value: string): string {
  const m = /^(?:sha256:)?([a-f0-9]{12})[a-f0-9]{52}$/.exec(value);
  return m ? m[1] : value;
}
