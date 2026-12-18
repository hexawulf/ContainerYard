/**
 * Shared primitives for the 7.0 design proposal mockups on /styleguide.
 * Both directions are built from these plus the app's real ui/ components
 * (Button, Badge, Card, Skeleton, Input, Switch), so the mockups show the
 * real component surface, not pictures of it.
 *
 * The status pill here is the PROPOSED outline style (text in the status
 * color on the card surface, no tint fill): computed contrast 4.97–6.64:1
 * in light and 5.94–10.00:1 in dark, all above WCAG AA 4.5:1. Today's tinted
 * pill (text on a 10% tint) measures 4.43:1 (running) and 4.35:1 (warning)
 * in light — below AA; see docs/design/7.0-spec.md.
 */
import React from "react";
import { cn } from "@/lib/utils";
import { STATUS_TOKEN, type Status } from "./mockData";

/** Labelled frame around one mock screen. */
export function Frame({
  label,
  hint,
  children,
  className,
}: {
  label: string;
  hint?: string;
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <figure className={cn("space-y-2", className)}>
      <figcaption className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
        <span className="text-sm font-semibold">{label}</span>
        {hint ? <span className="text-xs text-muted-foreground">{hint}</span> : null}
      </figcaption>
      <div className="rounded-lg border border-card-border bg-card p-3 shadow-xs">{children}</div>
    </figure>
  );
}

/** A 390 px phone frame: the width the phone layout must work at. */
export function PhoneFrame({ children }: { children: React.ReactNode }) {
  return (
    <div className="mx-auto w-[390px] max-w-full rounded-2xl border border-card-border bg-background shadow-sm">
      <div className="border-b border-card-border px-4 py-2 text-center text-[11px] text-muted-foreground">
        390 px
      </div>
      <div className="p-3">{children}</div>
    </div>
  );
}

const PILL_TEXT: Record<string, string> = {
  running: "text-status-running border-status-running/40",
  warning: "text-status-warning border-status-warning/40",
  danger: "text-status-danger border-status-danger/40",
  info: "text-status-info border-status-info/40",
  neutral: "text-status-neutral border-status-neutral/40",
};

/** Proposed status pill: outline style, optional leading dot. */
export function Pill({
  status,
  label,
  dot = false,
  className,
}: {
  status: Status | "info" | "neutral";
  label: string;
  dot?: boolean;
  className?: string;
}) {
  const token = status === "info" || status === "neutral" ? status : STATUS_TOKEN[status];
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1.5 whitespace-nowrap rounded-full border px-2 py-0.5 text-[11px] font-medium leading-4",
        PILL_TEXT[token],
        className,
      )}
    >
      {dot ? <span className={cn("h-1.5 w-1.5 rounded-full bg-current")} aria-hidden /> : null}
      {label}
    </span>
  );
}

/** Thin meter bar: muted track, status-colored fill. */
export function Meter({
  pct,
  token = "running",
  className,
}: {
  pct: number;
  token?: "running" | "warning" | "danger" | "info" | "neutral";
  className?: string;
}) {
  const fill: Record<string, string> = {
    running: "bg-status-running",
    warning: "bg-status-warning",
    danger: "bg-status-danger",
    info: "bg-status-info",
    neutral: "bg-status-neutral",
  };
  return (
    <span className={cn("block h-1 w-full overflow-hidden rounded-full bg-muted", className)} aria-hidden>
      <span
        className={cn("block h-full rounded-full", fill[token])}
        style={{ width: `${Math.min(100, Math.max(0, pct))}%` }}
      />
    </span>
  );
}

/** Tiny SVG sparkline (plain SVG, no chart library). */
export function Spark({
  series,
  className,
  strokeClass = "text-status-running",
}: {
  series: number[];
  className?: string;
  strokeClass?: string;
}) {
  const w = 100;
  const h = 24;
  const max = Math.max(...series, 1);
  const pts = series
    .map((v, i) => `${(i / (series.length - 1)) * w},${h - (v / max) * (h - 2) - 1}`)
    .join(" ");
  return (
    <svg
      viewBox={`0 0 ${w} ${h}`}
      preserveAspectRatio="none"
      className={cn("h-6 w-full", strokeClass, className)}
      aria-hidden
    >
      <polyline points={pts} fill="none" stroke="currentColor" strokeWidth="1.5" vectorEffect="non-scaling-stroke" />
    </svg>
  );
}

/** Small all-caps section label used inside mock cards (direction A). */
export function CapsLabel({ children, className }: { children: React.ReactNode; className?: string }) {
  return (
    <span className={cn("text-[10px] font-semibold uppercase tracking-wider text-muted-foreground", className)}>
      {children}
    </span>
  );
}
