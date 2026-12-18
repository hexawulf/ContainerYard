/**
 * Direction B — "Calm cards" (spacious, sentence-case, guided).
 *
 * Character: the opposite of direction A on purpose. 14 px base type, 8/12/16 px
 * spacing, sentence-case labels instead of all-caps, one clear primary number
 * per card, and whitespace that separates groups instead of borders everywhere.
 * Status is a dot plus a word, never color alone. Inside today's layout:
 * sticky top bar (the real one), title row, three summary cards, two columns,
 * logs in a drawer, Host Logs as its own page.
 */
import React from "react";
import { Activity, FileText, HardDrive, MoreHorizontal, Search } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { Frame, Meter, PhoneFrame, Pill, Spark } from "./primitives";
import {
  MOCK_CONTAINERS,
  MOCK_CPU_SERIES,
  MOCK_HOST,
  MOCK_MEM_SERIES,
  MOCK_METRICS,
  MOCK_SUMMARY,
  STATUS_LABEL,
} from "./mockData";

function SummaryCard({
  icon,
  label,
  value,
  sub,
}: {
  icon: React.ReactNode;
  label: string;
  value: string;
  sub: string;
}) {
  return (
    <div className="rounded-lg border border-card-border bg-card p-4 shadow-xs">
      <div className="flex items-center gap-2 text-muted-foreground">
        {icon}
        <span className="text-[13px] font-medium">{label}</span>
      </div>
      <div className="mt-2 text-[26px] font-semibold leading-8">{value}</div>
      <div className="mt-1 text-xs text-muted-foreground">{sub}</div>
    </div>
  );
}

function Toolbar() {
  return (
    <div className="flex flex-wrap items-center gap-2">
      <div className="relative min-w-[180px] flex-1">
        <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
        <Input placeholder="Search containers by name, image or label" className="h-9 pl-9" readOnly tabIndex={-1} />
      </div>
      <Button variant="outline" size="sm" className="h-9" tabIndex={-1}>Filters</Button>
      <Button variant="outline" size="sm" className="h-9" tabIndex={-1}>Sort: Name</Button>
    </div>
  );
}

function Row({ c, selected }: { c: (typeof MOCK_CONTAINERS)[number]; selected?: boolean }) {
  return (
    <div
      className={
        "flex items-center gap-4 border-b border-card-border px-3 py-3 last:border-0" +
        (selected ? " border-l-2 border-l-primary bg-primary/10" : " border-l-2 border-l-transparent")
      }
    >
      <div className="min-w-0 flex-1">
        <div className={"truncate text-sm font-semibold" + (selected ? " text-primary" : "")}>{c.name}</div>
        <div className="truncate text-xs text-muted-foreground">{c.image}</div>
      </div>
      <Pill status={c.status} label={STATUS_LABEL[c.status]} dot className="w-[104px] justify-center" />
      <div className="w-20">
        <div className="text-[11px] text-muted-foreground">CPU</div>
        <div className="flex items-center gap-2">
          <span className="text-[13px] font-medium">{c.cpu.toFixed(1)}%</span>
          <Meter pct={c.cpu * 2} token={c.cpu > 25 ? "warning" : "running"} className="w-10" />
        </div>
      </div>
      <div className="w-24">
        <div className="text-[11px] text-muted-foreground">Memory</div>
        <div className="flex items-center gap-2">
          <span className="text-[13px] font-medium">{c.mem}%</span>
          <Meter pct={c.mem} token={c.mem > 60 ? "warning" : "running"} className="w-10" />
        </div>
      </div>
      <div className="flex items-center gap-1">
        <Button variant="ghost" size="sm" className="h-8 text-xs" tabIndex={-1}>
          <FileText className="mr-1 h-3.5 w-3.5" /> Logs
        </Button>
        <Button variant="ghost" size="icon" className="h-8 w-8" tabIndex={-1} aria-label={`More actions for ${c.name}`}>
          <MoreHorizontal className="h-4 w-4" />
        </Button>
      </div>
    </div>
  );
}

function RightColumn() {
  return (
    <div className="space-y-4">
      <div className="rounded-lg border border-card-border bg-card p-4 shadow-xs">
        <h4 className="text-sm font-semibold">Real-time metrics</h4>
        <div className="mt-3 grid grid-cols-2 gap-3">
          {MOCK_METRICS.map((m) => (
            <div key={m.label}>
              <div className="text-xs text-muted-foreground">{m.label}</div>
              <div className="mt-0.5 flex items-baseline justify-between">
                <span className="text-lg font-semibold">{m.value}</span>
              </div>
              <Meter pct={m.pct} token={m.status} className="mt-1 h-1.5" />
            </div>
          ))}
        </div>
      </div>
      <div className="rounded-lg border border-card-border bg-card p-4 shadow-xs">
        <div className="flex items-baseline justify-between">
          <h4 className="text-sm font-semibold">Container overview</h4>
          <span className="text-xs text-muted-foreground">api-gateway</span>
        </div>
        <div className="mt-3">
          <div className="flex items-center justify-between text-xs text-muted-foreground">
            <span>Performance, last hour</span>
            <span className="flex items-center gap-3">
              <span className="flex items-center gap-1"><span className="h-2 w-2 rounded-full bg-status-running" /> CPU</span>
              <span className="flex items-center gap-1"><span className="h-2 w-2 rounded-full bg-status-info" /> Memory</span>
            </span>
          </div>
          <div className="mt-1 space-y-1">
            <Spark series={MOCK_CPU_SERIES} className="h-8" />
            <Spark series={MOCK_MEM_SERIES} strokeClass="text-status-info" className="h-8" />
          </div>
          <div className="mt-1 flex justify-between text-[11px] text-muted-foreground">
            <span>60 min ago</span>
            <span>now</span>
          </div>
        </div>
        <dl className="mt-3 space-y-2 border-t border-card-border pt-3 text-[13px]">
          {[
            ["Image", "registry.example.com/shop/api:2.4.1"],
            ["Network", "shopfront-net · 192.0.2.10"],
            ["Ports", "443 → 8080/tcp"],
            ["Memory", "384 MB of 1 GB"],
            ["Disk I/O", "2.1 MB read · 448 KB written"],
          ].map(([k, v]) => (
            <div key={k} className="flex justify-between gap-3">
              <dt className="shrink-0 text-muted-foreground">{k}</dt>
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
    <div className="space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-2">
        <div>
          <h3 className="text-2xl font-semibold">Dashboard</h3>
          <p className="mt-0.5 text-sm text-muted-foreground">
            {MOCK_SUMMARY.running} containers running · 2 stacks · host {MOCK_HOST}
          </p>
        </div>
        <div className="flex gap-2">
          <Button variant="outline" size="sm" tabIndex={-1}>History</Button>
          <Button size="sm" tabIndex={-1}>Host logs</Button>
        </div>
      </div>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        <SummaryCard
          icon={<Activity className="h-4 w-4" />}
          label="Average CPU"
          value={MOCK_SUMMARY.avgCpu}
          sub={`Highest: ${MOCK_SUMMARY.topCpu.name} at ${MOCK_SUMMARY.topCpu.value}`}
        />
        <SummaryCard
          icon={<HardDrive className="h-4 w-4" />}
          label="Memory used"
          value={MOCK_SUMMARY.memUsed}
          sub={`Highest: ${MOCK_SUMMARY.topMem.name} at ${MOCK_SUMMARY.topMem.value}`}
        />
        <SummaryCard
          icon={<FileText className="h-4 w-4" />}
          label="Containers running"
          value={MOCK_SUMMARY.running}
          sub={`on ${MOCK_HOST} · 1 unhealthy, 1 restarting`}
        />
      </div>
      <div className="grid grid-cols-1 items-start gap-4 lg:grid-cols-[1fr_340px]">
        <div className="rounded-lg border border-card-border bg-card shadow-xs">
          <div className="border-b border-card-border p-3">
            <Toolbar />
          </div>
          <div>
            {MOCK_CONTAINERS.slice(0, 5).map((c, i) => (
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
      <div className="space-y-3">
        <div>
          <h3 className="text-xl font-semibold">Dashboard</h3>
          <p className="text-xs text-muted-foreground">{MOCK_SUMMARY.running} running · {MOCK_HOST}</p>
        </div>
        <div className="grid grid-cols-3 gap-2">
          {[
            ["CPU", MOCK_SUMMARY.avgCpu],
            ["Memory", MOCK_SUMMARY.memUsed],
            ["Running", MOCK_SUMMARY.running],
          ].map(([k, v]) => (
            <div key={k} className="rounded-lg border border-card-border bg-card p-2 text-center">
              <div className="text-[11px] text-muted-foreground">{k}</div>
              <div className="text-sm font-semibold">{v}</div>
            </div>
          ))}
        </div>
        <div className="relative">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
          <Input placeholder="Search containers" className="h-9 pl-9" readOnly tabIndex={-1} />
        </div>
        <div className="overflow-hidden rounded-lg border border-card-border bg-card">
          {MOCK_CONTAINERS.slice(0, 4).map((c, i) => (
            <div
              key={c.name}
              className={
                "border-b border-card-border p-3 last:border-0" +
                (i === 0 ? " border-l-2 border-l-primary bg-primary/10" : " border-l-2 border-l-transparent")
              }
            >
              <div className="flex items-center justify-between gap-2">
                <span className="truncate text-sm font-semibold">{c.name}</span>
                <Pill status={c.status} label={STATUS_LABEL[c.status]} dot />
              </div>
              <div className="mt-1 flex items-center justify-between text-xs text-muted-foreground">
                <span className="truncate">{c.image}</span>
                <span className="shrink-0">{c.cpu.toFixed(1)}% · {c.memText}</span>
              </div>
            </div>
          ))}
        </div>
        <Button variant="outline" size="sm" className="w-full" tabIndex={-1}>Host logs</Button>
      </div>
    </PhoneFrame>
  );
}

/** The four states every screen must have, in direction B's style. */
function StatesMock() {
  return (
    <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
      <div className="rounded-lg border border-dashed border-card-border bg-card p-6 text-center">
        <p className="text-sm font-medium">No containers match your filters</p>
        <p className="mt-1 text-xs text-muted-foreground">Try a different name, or clear the filters to see all 8 containers on {MOCK_HOST}.</p>
        <Button variant="outline" size="sm" className="mt-3" tabIndex={-1}>Clear filters</Button>
      </div>
      <div className="rounded-lg border border-card-border bg-card p-6">
        <p className="text-sm font-medium">Loading containers…</p>
        <div className="mt-3 space-y-2">
          <Skeleton className="h-5 w-2/3" />
          <Skeleton className="h-5 w-full" />
          <Skeleton className="h-5 w-4/5" />
        </div>
        <p className="mt-3 text-xs text-muted-foreground">Previous data stays visible during a refresh, so the list never flickers.</p>
      </div>
      <div className="rounded-lg border border-status-danger/40 bg-card p-6">
        <div className="flex items-center gap-2">
          <Pill status="unhealthy" label="error" dot />
          <p className="text-sm font-medium">Cannot reach Docker on {MOCK_HOST}</p>
        </div>
        <p className="mt-2 text-xs text-muted-foreground">
          The Docker API refused the connection. Check that the socket is mounted, then retry.
        </p>
        <Button variant="outline" size="sm" className="mt-3" tabIndex={-1}>Retry connection</Button>
      </div>
      <div className="rounded-lg border border-card-border bg-card p-6">
        <div className="flex items-center justify-between">
          <p className="text-sm font-medium">{MOCK_HOST} is offline</p>
          <Pill status="neutral" label="offline" dot />
        </div>
        <p className="mt-2 text-xs text-muted-foreground">
          Last heard from 4 minutes ago. The data below is the last known state; start, stop and remove are disabled
          until the host answers again.
        </p>
        <Button variant="outline" size="sm" className="mt-3" tabIndex={-1} disabled>
          Waiting to reconnect…
        </Button>
      </div>
    </div>
  );
}

export default function DirectionB() {
  return (
    <div className="space-y-6">
      <Frame label="B · Dashboard at 1440 px" hint="spacious rows, sentence-case labels, meters instead of raw numbers">
        <DashboardMock />
      </Frame>
      <Frame label="B · Dashboard at 390 px" hint="list first, compact summary cards, full names and status">
        <PhoneMock />
      </Frame>
      <Frame label="B · States" hint="empty · loading · error · host offline, each with a next step">
        <StatesMock />
      </Frame>
    </div>
  );
}
