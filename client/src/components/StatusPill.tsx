import { cn } from "@/lib/utils";

export type StatusTone = "running" | "warning" | "danger" | "info" | "neutral";

const TONE_CLASS: Record<StatusTone, string> = {
  running: "text-status-running border-status-running/40",
  warning: "text-status-warning border-status-warning/40",
  danger: "text-status-danger border-status-danger/40",
  info: "text-status-info border-status-info/40",
  neutral: "text-status-neutral border-status-neutral/40",
};

/**
 * Status pill (7.0 ui-foundation): outline style — a leading dot plus the
 * status word in the status color directly on the surface, no tint fill.
 *
 * The previous tinted badge (status text on a 10% tint of the same color)
 * measured 4.43:1 (running) and 4.35:1 (warning) in the light theme, below
 * WCAG AA 4.5:1. The outline pill measures 4.97–6.64:1 in light and
 * 5.94–10.00:1 in dark (computed in docs/design/7.0-spec.md and guarded by
 * client/tests/unit/contrast-tokens.test.ts).
 */
export function StatusPill({
  tone,
  label,
  dot = true,
  className,
}: {
  tone: StatusTone;
  label: string;
  dot?: boolean;
  className?: string;
}) {
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1.5 whitespace-nowrap rounded-full border px-2 py-0.5 text-[11px] font-medium leading-4",
        TONE_CLASS[tone],
        className,
      )}
    >
      {dot ? <span className="h-1.5 w-1.5 rounded-full bg-current" aria-hidden /> : null}
      {label}
    </span>
  );
}

/** States in which a container has no values and no health. A restarting one is not among them. */
export const NOT_RUNNING = new Set(["created", "exited", "dead", "removing"]);

/** Tone and word for a container state, with the healthcheck state winning when it says something. */
export function containerStatus(
  state: string | undefined,
  health?: string | null,
): { tone: StatusTone; label: string } {
  // Docker calls every container with a health check "unhealthy" once it is stopped.
  if (state && NOT_RUNNING.has(state)) return { tone: "neutral", label: state };
  if (health === "unhealthy") return { tone: "danger", label: "unhealthy" };
  if (health === "starting") return { tone: "warning", label: "starting" };
  switch (state) {
    case "running":
      return { tone: "running", label: "running" };
    case "restarting":
      return { tone: "warning", label: "restarting" };
    case "paused":
      return { tone: "info", label: "paused" };
    default:
      return { tone: "neutral", label: state ?? "unknown" };
  }
}
