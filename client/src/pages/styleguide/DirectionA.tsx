/**
 * Direction A — "Operations console" (dense, monospace numbers, table-first).
 *
 * Character: utilitarian and information-dense, closer to a terminal than to
 * a marketing page. 13 px base type, 4/8 px spacing, monospace for every
 * number, borders instead of shadows. Status is readable in under a second
 * from the colored left border plus the outline pill. Inside today's layout:
 * sticky top bar (the real one, around this mock), title row, three summary
 * cards, two columns, logs in a drawer, Host Logs as its own page.
 */
import React from "react";
import { FileText, MoreHorizontal, Search, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { CapsLabel, Frame, Meter, PhoneFrame, Pill, Spark } from "./primitives";
import {
  MOCK_CONTAINERS,
  MOCK_CPU_SERIES,
  MOCK_HOST,
  MOCK_MEM_SERIES,
  MOCK_METRICS,
  MOCK_SUMMARY,
  STATUS_LABEL,
} from "./mockData";

function SummaryCard({ label, value, sub }: { label: string; value: string; sub: string }) {
  return (
    <div className="rounded-md border border-card-border bg-card px-3 py-2">
      <CapsLabel>{label}</CapsLabel>
      <div className="mt-0.5 font-mono text-xl font-semibold leading-6">{value}</div>
      <div className="font-mono text-[11px] text-muted-foreground">{sub}</div>
    </div>
  );
}

function Toolbar() {
  return (
    <div className="flex items-center gap-2 border-y border-card-border py-2">
      <div className="relative min-w-0 flex-1">
        <Search className="pointer-events-none absolute left-2 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
        <Input placeholder="Filter containers" className="h-8 pl-7 text-xs" readOnly tabIndex={-1} />
      </div>
      <select className="h-8 rounded-md border border-input bg-background px-2 text-xs" tabIndex={-1}>
        <option>All states</option>
      </select>
      <select className="h-8 rounded-md border border-input bg-background px-2 text-xs" tabIndex={-1}>
        <option>All labels</option>
      </select>
      <select className="h-8 rounded-md border border-input bg-background px-2 text-xs" tabIndex={-1}>
        <option>Sort: name ↑</option>
      </select>
    </div>
  );
}

function Row({ c, selected }: { c: (typeof MOCK_CONTAINERS)[number]; selected?: boolean }) {
  const token = c.status === "running" ? "running" : c.status === "unhealthy" ? "danger" : c.status === "exited" ? "neutral" : "warning";
  return (
    <div
      className={
        "flex items-center gap-3 border-b border-card-border py-1.5 pl-2 pr-1 last:border-0" +
        (selected ? " border-l-2 border-l-primary bg-primary/10" : " border-l-2 border-l-transparent")
      }
    >
      <div className="min-w-0 flex-1">
        <div className="truncate text-[13px] font-medium leading-4">{c.name}</div>
        <div className="truncate font-mono text-[10px] leading-3 text-muted-foreground">{c.image}</div>
      </div>
      <Pill status={c.status} label={STATUS_LABEL[c.status]} className="w-[86px] justify-center" />
      <div className="w-14 text-right font-mono text-xs">{c.cpu.toFixed(1)}%</div>
      <div className="w-14 text-right font-mono text-xs">{c.mem}%</div>
      <div className="w-28 truncate font-mono text-[11px] text-muted-foreground">{c.ports}</div>
      <div className="flex items-center gap-0.5">
        <Button variant="ghost" size="icon" className="h-7 w-7" tabIndex={-1} aria-label={`Logs for ${c.name}`}>
          <FileText className="h-3.5 w-3.5" />
        </Button>
        <Button variant="ghost" size="icon" className="h-7 w-7" tabIndex={-1} aria-label={`More actions for ${c.name}`}>
          <MoreHorizontal className="h-3.5 w-3.5" />
        </Button>
      </div>
    </div>
  );
}

function RightColumn() {
  return (
    <div className="space-y-3">
      <div className="rounded-md border border-card-border bg-card p-3">
        <CapsLabel>Real-time metrics</CapsLabel>
        <div className="mt-2 grid grid-cols-3 gap-2">
          {MOCK_METRICS.map((m) => (
            <div key={m.label} className="rounded border border-card-border px-2 py-1">
              <div className="text-[10px] text-muted-foreground">{m.label}</div>
              <div className="font-mono text-[13px] font-medium">{m.value}</div>
            </div>
          ))}
        </div>
      </div>
      <div className="rounded-md border border-card-border bg-card p-3">
        <div className="flex items-baseline justify-between">
          <CapsLabel>Container overview</CapsLabel>
          <span className="font-mono text-[11px] text-muted-foreground">api-gateway</span>
        </div>
        <div className="mt-2">
          <CapsLabel>Performance timeline</CapsLabel>
          <div className="mt-1 grid grid-cols-2 gap-2">
            <div>
              <div className="font-mono text-[10px] text-muted-foreground">CPU %</div>
              <Spark series={MOCK_CPU_SERIES} />
            </div>
            <div>
              <div className="font-mono text-[10px] text-muted-foreground">MEM %</div>
              <Spark series={MOCK_MEM_SERIES} strokeClass="text-status-info" />
            </div>
          </div>
          <div className="mt-1 flex justify-between font-mono text-[9px] text-muted-foreground">
            <span>-60m</span>
            <span>-30m</span>
            <span>now</span>
          </div>
        </div>
        <dl className="mt-2 space-y-1 border-t border-card-border pt-2 font-mono text-[11px]">
          {[
            ["image", "registry.example.com/shop/api:2.4.1"],
            ["network", "shopfront-net · 192.0.2.10"],
            ["ports", "443 → 8080/tcp"],
            ["mem", "384 MB / 1 GB"],
            ["block io", "R 2.1 MB · W 448 KB"],
          ].map(([k, v]) => (
            <div key={k} className="flex justify-between gap-2">
              <dt className="text-muted-foreground">{k}</dt>
              <dd className="truncate text-right">{v}</dd>
            </div>
          ))}
        </dl>
      </div>
    </div>
  );
}

function DashboardMock() {
  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between">
        <h3 className="text-xl font-semibold">Dashboard</h3>
        <div className="flex gap-2">
          <Button variant="outline" size="sm" className="h-7 text-xs" tabIndex={-1}>History</Button>
          <Button variant="outline" size="sm" className="h-7 text-xs" tabIndex={-1}>Host logs</Button>
        </div>
      </div>
      <div className="grid grid-cols-3 gap-2">
        <SummaryCard label="Avg CPU" value={MOCK_SUMMARY.avgCpu} sub={`top ${MOCK_SUMMARY.topCpu.name} ${MOCK_SUMMARY.topCpu.value}`} />
        <SummaryCard label="Memory used" value={MOCK_SUMMARY.memUsed} sub={`top ${MOCK_SUMMARY.topMem.name} ${MOCK_SUMMARY.topMem.value}`} />
        <SummaryCard label="Running" value={MOCK_SUMMARY.running} sub={`host ${MOCK_HOST}`} />
      </div>
      <div className="grid grid-cols-1 items-start gap-3 lg:grid-cols-[1fr_320px]">
        <div className="rounded-md border border-card-border bg-card">
          <div className="px-3 pt-2">
            <CapsLabel>Containers · {MOCK_HOST}</CapsLabel>
          </div>
          <div className="px-3">
            <Toolbar />
          </div>
          <div className="px-1 pb-1">
            {MOCK_CONTAINERS.slice(0, 6).map((c, i) => (
              <Row key={c.name} c={c} selected={i === 0} />
            ))}
          </div>
        </div>
        <RightColumn />
      </div>
    </div>
  );
}

function PhoneMock() {
  return (
    <PhoneFrame>
      <div className="space-y-2">
        <div className="flex items-center justify-between">
          <h3 className="text-lg font-semibold">Dashboard</h3>
          <Button variant="outline" size="sm" className="h-7 text-xs" tabIndex={-1}>Host logs</Button>
        </div>
        <div className="grid grid-cols-3 gap-1.5">
          <SummaryCard label="CPU" value={MOCK_SUMMARY.avgCpu} sub="avg" />
          <SummaryCard label="Mem" value={MOCK_SUMMARY.memUsed} sub="used" />
          <SummaryCard label="Up" value={MOCK_SUMMARY.running} sub="running" />
        </div>
        <div className="rounded-md border border-card-border bg-card">
          <div className="flex items-center gap-2 border-b border-card-border p-2">
            <div className="relative min-w-0 flex-1">
              <Search className="pointer-events-none absolute left-2 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
              <Input placeholder="Filter" className="h-8 pl-7 text-xs" readOnly tabIndex={-1} />
            </div>
            <Button variant="outline" size="sm" className="h-8 text-xs" tabIndex={-1}>Sort</Button>
          </div>
          {MOCK_CONTAINERS.slice(0, 4).map((c, i) => (
            <div
              key={c.name}
              className={
                "flex items-center gap-2 border-b border-card-border px-2 py-2 last:border-0" +
                (i === 0 ? " border-l-2 border-l-primary bg-primary/10" : " border-l-2 border-l-transparent")
              }
            >
              <div className="min-w-0 flex-1">
                <div className="truncate text-[13px] font-medium">{c.name}</div>
                <div className="font-mono text-[10px] text-muted-foreground">
                  {c.cpu.toFixed(1)}% cpu · {c.memText}
                </div>
              </div>
              <Pill status={c.status} label={STATUS_LABEL[c.status]} />
              <Button variant="ghost" size="icon" className="h-7 w-7 shrink-0" tabIndex={-1} aria-label={`Logs for ${c.name}`}>
                <FileText className="h-3.5 w-3.5" />
              </Button>
            </div>
          ))}
        </div>
        <div className="rounded-md border border-card-border bg-card p-2">
          <CapsLabel>Real-time metrics</CapsLabel>
          <div className="mt-1 grid grid-cols-3 gap-1.5">
            {MOCK_METRICS.slice(0, 3).map((m) => (
              <div key={m.label} className="rounded border border-card-border px-1.5 py-1">
                <div className="text-[10px] text-muted-foreground">{m.label}</div>
                <div className="font-mono text-xs font-medium">{m.value}</div>
              </div>
            ))}
          </div>
        </div>
      </div>
    </PhoneFrame>
  );
}

/** The four states every screen must have, in direction A's style. */
function StatesMock() {
  return (
    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
      <div className="rounded-md border border-dashed border-card-border bg-card p-4 text-center">
        <CapsLabel>Empty</CapsLabel>
        <p className="mt-1 text-xs text-muted-foreground">No containers match the current filter.</p>
        <Button variant="outline" size="sm" className="mt-2 h-7 text-xs" tabIndex={-1}>
          <X className="mr-1 h-3 w-3" /> Clear filter
        </Button>
      </div>
      <div className="rounded-md border border-card-border bg-card p-4">
        <CapsLabel>Loading</CapsLabel>
        <div className="mt-2 space-y-2">
          <Skeleton className="h-4 w-3/4" />
          <Skeleton className="h-4 w-full" />
          <Skeleton className="h-4 w-5/6" />
        </div>
      </div>
      <div className="rounded-md border border-status-danger/40 bg-card p-4">
        <CapsLabel className="text-status-danger">Error</CapsLabel>
        <p className="mt-1 text-xs">Could not reach the Docker API on {MOCK_HOST}.</p>
        <p className="mt-0.5 font-mono text-[11px] text-muted-foreground">dial unix /var/run/docker.sock: connect: connection refused</p>
        <Button variant="outline" size="sm" className="mt-2 h-7 text-xs" tabIndex={-1}>Retry</Button>
      </div>
      <div className="rounded-md border border-card-border bg-card p-4">
        <div className="flex items-center justify-between">
          <CapsLabel>Host offline</CapsLabel>
          <Pill status="neutral" label="offline" dot />
        </div>
        <p className="mt-1 text-xs text-muted-foreground">
          {MOCK_HOST} stopped answering 4 minutes ago. Last data shown; actions are disabled.
        </p>
        <Button variant="outline" size="sm" className="mt-2 h-7 text-xs" tabIndex={-1} disabled>
          Reconnect
        </Button>
      </div>
    </div>
  );
}

export default function DirectionA() {
  return (
    <div className="space-y-6">
      <Frame label="A · Dashboard at 1440 px" hint="dense rows, monospace numbers, one-row toolbar">
        <DashboardMock />
      </Frame>
      <Frame label="A · Dashboard at 390 px" hint="list first, compact summary, full names">
        <PhoneMock />
      </Frame>
      <Frame label="A · States" hint="empty · loading · error · host offline">
        <StatesMock />
      </Frame>
    </div>
  );
}
