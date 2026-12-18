/**
 * Direction B — "Calm cards": log viewer, alerts and host logs mocks.
 * Same character as DirectionB.tsx: spacious, sentence-case, guided.
 */
import React from "react";
import { Download, FileText, MoreHorizontal, Search, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Frame, Pill } from "./primitives";
import { MOCK_ALERT_RULES, MOCK_HOST, MOCK_HOST_LOG_SOURCES, MOCK_LOG_LINES } from "./mockData";

const LEVEL_CLASS: Record<string, string> = {
  INFO: "log-info",
  WARN: "log-warn",
  ERROR: "log-error",
  DEBUG: "log-debug",
};

/** Log viewer drawer mock: labeled controls, severity pill, timestamp column. */
function LogViewerMock() {
  return (
    <div className="overflow-hidden rounded-lg border border-card-border bg-card shadow-xs">
      <div className="flex items-center justify-between border-b border-card-border px-4 py-3">
        <div>
          <p className="text-sm font-semibold">Container logs</p>
          <p className="text-xs text-muted-foreground">api-gateway on {MOCK_HOST} · live tail</p>
        </div>
        <Button variant="ghost" size="icon" className="h-8 w-8" tabIndex={-1} aria-label="Close logs">
          <X className="h-4 w-4" />
        </Button>
      </div>
      <div className="space-y-2 border-b border-card-border px-4 py-3">
        <div className="flex flex-wrap items-center gap-2">
          <label className="text-xs text-muted-foreground" htmlFor="mock-tail">Lines</label>
          <select id="mock-tail" className="h-8 rounded-md border border-input bg-background px-2 text-xs" tabIndex={-1}>
            <option>Last 500</option>
          </select>
          <label className="text-xs text-muted-foreground" htmlFor="mock-since">Since</label>
          <select id="mock-since" className="h-8 rounded-md border border-input bg-background px-2 text-xs" tabIndex={-1}>
            <option>Last hour</option>
          </select>
          <Button variant="outline" size="sm" className="h-8 text-xs" tabIndex={-1}>
            <Download className="mr-1 h-3.5 w-3.5" /> Download
          </Button>
        </div>
        <div className="relative">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
          <Input placeholder="Filter log text (literal, not regex)" className="h-8 pl-9 text-xs" readOnly tabIndex={-1} />
        </div>
      </div>
      <div className="max-h-64 space-y-1 overflow-hidden px-4 py-3 font-mono text-xs leading-5">
        {MOCK_LOG_LINES.map((l, i) => (
          <div key={i} className="flex items-start gap-3">
            <span className="w-14 shrink-0 select-none pt-0.5 text-muted-foreground">{l.time}</span>
            <span className={"w-14 shrink-0 select-none rounded px-1 text-center text-[10px] font-semibold leading-5 " + LEVEL_CLASS[l.level]}>
              {l.level}
            </span>
            <span className="min-w-0 flex-1 break-words">{l.text}</span>
          </div>
        ))}
      </div>
      <div className="border-t border-card-border px-4 py-2 text-[11px] text-muted-foreground">
        Wrapped lines keep a hanging indent · ANSI colors are parsed into the severity pill, never shown raw · new lines
        appear at the bottom without moving the lines you are reading
      </div>
    </div>
  );
}

/** Alerts page mock (the F1/B5 screen): one card per rule with a next step. */
function AlertsMock() {
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-end justify-between gap-2">
        <div>
          <h3 className="text-2xl font-semibold">Alerts</h3>
          <p className="mt-0.5 text-sm text-muted-foreground">
            4 rules on {MOCK_HOST} · 1 firing · notifications go to ntfy and one webhook
          </p>
        </div>
        <Button size="sm" tabIndex={-1}>New rule</Button>
      </div>
      <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
        {MOCK_ALERT_RULES.map((r) => (
          <div key={r.name} className="rounded-lg border border-card-border bg-card p-4 shadow-xs">
            <div className="flex items-start justify-between gap-2">
              <div className="min-w-0">
                <p className="truncate text-sm font-semibold">{r.name}</p>
                <p className="mt-0.5 text-xs text-muted-foreground">{r.description}</p>
              </div>
              <Pill
                status={r.state === "firing" ? "unhealthy" : r.state === "resolved" ? "info" : "running"}
                label={r.state}
                dot
              />
            </div>
            <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground">
              <span>type: {r.type}</span>
              <span className="truncate">channel: {r.channel}</span>
              <span>last triggered: {r.lastTriggered}</span>
            </div>
            <div className="mt-3 flex gap-2">
              {r.state === "firing" ? (
                <Button variant="outline" size="sm" className="h-8 text-xs" tabIndex={-1}>Acknowledge</Button>
              ) : null}
              <Button variant="ghost" size="sm" className="h-8 text-xs" tabIndex={-1}>
                <MoreHorizontal className="mr-1 h-3.5 w-3.5" /> Edit
              </Button>
            </div>
          </div>
        ))}
      </div>
      <p className="text-xs text-muted-foreground">
        A firing rule notifies exactly once; when it recovers, one resolved notification follows. Bad filters are
        rejected on save.
      </p>
    </div>
  );
}

/** Host logs page mock: cards with a clear available/unavailable state. */
function HostLogsMock() {
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-2">
        <div>
          <h3 className="text-2xl font-semibold">Host logs</h3>
          <p className="mt-0.5 text-sm text-muted-foreground">System and application logs from {MOCK_HOST}</p>
        </div>
        <Button variant="outline" size="sm" tabIndex={-1}>Back to dashboard</Button>
      </div>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        {MOCK_HOST_LOG_SOURCES.map((s) => (
          <div
            key={s.name}
            className={
              "rounded-lg border bg-card p-4 shadow-xs" +
              (s.available ? " border-card-border" : " border-dashed border-card-border opacity-80")
            }
          >
            <div className="flex items-start justify-between gap-2">
              <div className="flex items-center gap-2">
                <FileText className="h-4 w-4 shrink-0 text-muted-foreground" />
                <p className="text-sm font-semibold">{s.name}</p>
              </div>
              <Pill status={s.available ? "running" : "neutral"} label={s.available ? "available" : "unavailable"} dot />
            </div>
            <p className="mt-1 text-xs text-muted-foreground">{s.description}</p>
            <p className="mt-2 truncate font-mono text-[11px] text-muted-foreground">{s.path}</p>
            <div className="mt-3">
              {s.available ? (
                <Button variant="outline" size="sm" className="h-8 text-xs" tabIndex={-1}>View logs</Button>
              ) : (
                <p className="text-xs text-muted-foreground">
                  File not found on this host — the source stays listed so you can see what is missing.
                </p>
              )}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

export default function DirectionBScreens() {
  return (
    <div className="space-y-6">
      <Frame label="B · Log viewer" hint="labeled controls, severity pill, timestamp column, calm wrapping">
        <LogViewerMock />
      </Frame>
      <Frame label="B · Alerts" hint="the F1 screen: one card per rule, acknowledge as the next step">
        <AlertsMock />
      </Frame>
      <Frame label="B · Host logs" hint="cards with an honest unavailable state">
        <HostLogsMock />
      </Frame>
    </div>
  );
}
