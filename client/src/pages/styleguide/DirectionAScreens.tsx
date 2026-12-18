/**
 * Direction A — "Operations console": log viewer, alerts and host logs mocks.
 * Same character as DirectionA.tsx: dense, monospace, borders not shadows.
 */
import React from "react";
import { Download, MoreHorizontal, Pause, Search, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { CapsLabel, Frame, Pill } from "./primitives";
import { MOCK_ALERT_RULES, MOCK_HOST, MOCK_HOST_LOG_SOURCES, MOCK_LOG_LINES } from "./mockData";

const LEVEL_CLASS: Record<string, string> = {
  INFO: "log-info",
  WARN: "log-warn",
  ERROR: "log-error",
  DEBUG: "log-debug",
};

/** Log viewer drawer mock: severity tag column, short timestamps, hanging indent. */
function LogViewerMock() {
  return (
    <div className="overflow-hidden rounded-md border border-card-border bg-card">
      <div className="flex items-center justify-between border-b border-card-border px-3 py-2">
        <div className="flex items-baseline gap-2">
          <span className="text-sm font-semibold">Container logs</span>
          <span className="font-mono text-xs text-muted-foreground">api-gateway · {MOCK_HOST}</span>
        </div>
        <Button variant="ghost" size="icon" className="h-7 w-7" tabIndex={-1} aria-label="Close logs">
          <X className="h-4 w-4" />
        </Button>
      </div>
      <div className="flex flex-wrap items-center gap-2 border-b border-card-border px-3 py-2">
        <select className="h-7 rounded-md border border-input bg-background px-2 font-mono text-[11px]" tabIndex={-1}>
          <option>tail 500</option>
        </select>
        <select className="h-7 rounded-md border border-input bg-background px-2 font-mono text-[11px]" tabIndex={-1}>
          <option>since 1h</option>
        </select>
        <div className="relative min-w-[140px] flex-1">
          <Search className="pointer-events-none absolute left-2 top-1/2 h-3 w-3 -translate-y-1/2 text-muted-foreground" />
          <Input placeholder="grep" className="h-7 pl-6 font-mono text-[11px]" readOnly tabIndex={-1} />
        </div>
        <label className="flex items-center gap-1 font-mono text-[11px] text-muted-foreground">
          <Switch className="scale-75" tabIndex={-1} /> stdout
        </label>
        <label className="flex items-center gap-1 font-mono text-[11px] text-muted-foreground">
          <Switch className="scale-75" defaultChecked tabIndex={-1} /> stderr
        </label>
        <Button variant="outline" size="sm" className="h-7 text-[11px]" tabIndex={-1}>
          <Pause className="mr-1 h-3 w-3" /> Live
        </Button>
        <Button variant="ghost" size="icon" className="h-7 w-7" tabIndex={-1} aria-label="Download logs">
          <Download className="h-3.5 w-3.5" />
        </Button>
      </div>
      <div className="max-h-64 overflow-hidden px-3 py-2 font-mono text-[11.5px] leading-5">
        {MOCK_LOG_LINES.map((l, i) => (
          <div key={i} className="flex gap-2">
            <span className="w-14 shrink-0 select-none text-muted-foreground">{l.time}</span>
            <span className={"w-12 shrink-0 select-none font-semibold " + LEVEL_CLASS[l.level]}>{l.level}</span>
            <span className="min-w-0 flex-1 break-words pl-2 [text-indent:-0.5rem]">{l.text}</span>
          </div>
        ))}
        <div className="flex gap-2">
          <span className="w-14 shrink-0 select-none text-muted-foreground">07:14:05</span>
          <span className="log-warn w-12 shrink-0 select-none font-semibold">WARN</span>
          <span className="min-w-0 flex-1 break-words pl-2 [text-indent:-0.5rem]">
            request served path=/api/items/5 status=200 ms=187 — a long line wraps here with a hanging indent so the
            continuation stays visually part of the same entry
          </span>
        </div>
      </div>
      <div className="border-t border-card-border px-3 py-1.5 font-mono text-[10px] text-muted-foreground">
        ANSI escape sequences are parsed, not shown raw · 8 lines · tailing
      </div>
    </div>
  );
}

/** Alerts page mock (the F1/B5 screen): compact rule table. */
function AlertsMock() {
  return (
    <div className="overflow-hidden rounded-md border border-card-border bg-card">
      <div className="flex items-center justify-between border-b border-card-border px-3 py-2">
        <div className="flex items-baseline gap-2">
          <span className="text-sm font-semibold">Alerts</span>
          <span className="font-mono text-[11px] text-muted-foreground">4 rules · 1 firing</span>
        </div>
        <Button size="sm" className="h-7 text-xs" tabIndex={-1}>New rule</Button>
      </div>
      {MOCK_ALERT_RULES.map((r) => (
        <div key={r.name} className="flex items-center gap-3 border-b border-card-border px-3 py-2 last:border-0">
          <div className="min-w-0 flex-1">
            <div className="truncate text-[13px] font-medium">{r.name}</div>
            <div className="truncate text-[11px] text-muted-foreground">{r.description}</div>
          </div>
          <span className="w-16 font-mono text-[11px] text-muted-foreground">{r.type}</span>
          <Pill
            status={r.state === "firing" ? "unhealthy" : r.state === "resolved" ? "info" : "running"}
            label={r.state}
            dot
            className="w-[74px] justify-center"
          />
          <span className="w-16 text-right font-mono text-[11px] text-muted-foreground">{r.lastTriggered}</span>
          <Button variant="ghost" size="icon" className="h-7 w-7" tabIndex={-1} aria-label={`Actions for ${r.name}`}>
            <MoreHorizontal className="h-3.5 w-3.5" />
          </Button>
        </div>
      ))}
      <div className="border-t border-card-border px-3 py-1.5 font-mono text-[10px] text-muted-foreground">
        channels: ntfy://ops-alerts · https://hooks.example.com/cy — a firing rule sends once, resolved once
      </div>
    </div>
  );
}

/** Host logs page mock: compact source rows, no button when unavailable. */
function HostLogsMock() {
  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between">
        <div>
          <h3 className="text-xl font-semibold">Host logs</h3>
          <p className="font-mono text-[11px] text-muted-foreground">system and application logs · {MOCK_HOST}</p>
        </div>
        <Button variant="outline" size="sm" className="h-7 text-xs" tabIndex={-1}>Back to dashboard</Button>
      </div>
      <div className="overflow-hidden rounded-md border border-card-border bg-card">
        {MOCK_HOST_LOG_SOURCES.map((s) => (
          <div key={s.name} className="flex items-center gap-3 border-b border-card-border px-3 py-2 last:border-0">
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-2">
                <span className={"truncate text-[13px] font-medium" + (s.available ? "" : " text-muted-foreground")}>
                  {s.name}
                </span>
                <Pill status={s.available ? "running" : "neutral"} label={s.available ? "available" : "unavailable"} />
              </div>
              <div className="truncate font-mono text-[11px] text-muted-foreground">{s.path}</div>
            </div>
            {s.available ? (
              <Button variant="outline" size="sm" className="h-7 text-xs" tabIndex={-1}>View</Button>
            ) : (
              <span className="font-mono text-[11px] text-muted-foreground">file not found</span>
            )}
          </div>
        ))}
      </div>
      <p className="font-mono text-[10px] text-muted-foreground">
        <CapsLabel>note</CapsLabel> unavailable sources show the reason instead of a button that cannot work
      </p>
    </div>
  );
}

export default function DirectionAScreens() {
  return (
    <div className="space-y-6">
      <Frame label="A · Log viewer" hint="severity tag column, short timestamps, hanging indent, ANSI parsed">
        <LogViewerMock />
      </Frame>
      <Frame label="A · Alerts" hint="the F1 screen: rules, state, last triggered, one row per rule">
        <AlertsMock />
      </Frame>
      <Frame label="A · Host logs" hint="one row per source, reason instead of a dead button">
        <HostLogsMock />
      </Frame>
    </div>
  );
}
