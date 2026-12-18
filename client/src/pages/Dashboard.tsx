import { useEffect, useMemo, useRef, useState, lazy, Suspense, Component, type ErrorInfo, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Separator } from "@/components/ui/separator";
import { useAuth } from "@/components/AuthGate";
import { getQueryFn, queryClient } from "@/lib/queryClient";
import { Link } from "wouter";
import type {
  ContainerDetail,
  ContainerStats,
  ContainerSummary,
  HostSummary,
} from "@shared/monitoring";
import { HostSwitcher } from "@/features/monitoring/HostSwitcher";
import { StatsPanel } from "@/features/monitoring/StatsPanel";
import { MetricsWidgets } from "@/features/monitoring/MetricsWidgets";

const StatsChips = lazy(() =>
  import("@/features/monitoring/StatsChips").then((m) => ({ default: m.StatsChips })),
);
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { X, List, Layers, Search } from "lucide-react";
import { Skeleton } from "@/components/ui/skeleton";
import type { NormalizedStats } from "@shared/monitoring";
import { ensureArray } from "@/lib/utils";
import {
  hostLogsPath,
  readStoredHostId,
  storeHostId,
} from "@/lib/hostSelection";
import {
  filterAndSortContainers,
  mergeSummaryStats,
  type ContainerFilterState,
  type ContainerSortState,
  type SummaryContainerStat,
} from "@/features/monitoring/dashboardFilters";
import { parseLogMomentParams, type LogMomentParams } from "@/lib/logMomentLink";

// Lazy load components with error handling
const ContainerTable = lazy(() => 
  import("@/features/monitoring/ContainerTable").then(m => ({ 
    default: m.ContainerTable 
  }))
);
const StackView = lazy(() => 
  import("@/features/monitoring/StackView").then(m => ({ 
    default: m.StackView 
  }))
);
const LogsDrawer = lazy(() => 
  import("@/features/monitoring/LogsDrawer").then(m => ({ 
    default: m.LogsDrawer 
  }))
);
const InspectModal = lazy(() => 
  import("@/features/monitoring/InspectModal").then(m => ({ 
    default: m.InspectModal 
  }))
);
const HistoricalMetricsChart = lazy(() => 
  import("@/features/monitoring/HistoricalMetricsChart").then(m => ({ 
    default: m.HistoricalMetricsChart 
  }))
);

// Error Boundary Component for Dashboard
interface DashboardErrorBoundaryState {
  hasError: boolean;
  error?: Error;
}

interface DashboardErrorBoundaryProps {
  children: ReactNode;
  fallback?: ReactNode;
}

class DashboardErrorBoundary extends Component<DashboardErrorBoundaryProps, DashboardErrorBoundaryState> {
  constructor(props: DashboardErrorBoundaryProps) {
    super(props);
    this.state = { hasError: false };
  }

  static getDerivedStateFromError(error: Error): DashboardErrorBoundaryState {
    return { hasError: true, error };
  }

  componentDidCatch(error: Error, errorInfo: ErrorInfo) {
    console.error('[DashboardErrorBoundary] Caught error:', error);
    console.error('[DashboardErrorBoundary] Component stack:', errorInfo.componentStack);
  }

  render() {
    if (this.state.hasError) {
      if (this.props.fallback) {
        return this.props.fallback;
      }
      return (
        <div className="p-6 border border-destructive/50 bg-destructive/10 rounded-lg">
          <h3 className="text-lg font-semibold text-destructive mb-2">Dashboard Error</h3>
          <p className="text-sm text-muted-foreground mb-4">
            Something went wrong while rendering the dashboard. Please refresh the page.
          </p>
          <details className="text-xs text-muted-foreground">
            <summary>Error details</summary>
            <pre className="mt-2 p-2 bg-muted rounded overflow-auto">
              {this.state.error?.message}
            </pre>
          </details>
          <Button 
            onClick={() => window.location.reload()} 
            className="mt-4"
            variant="outline"
          >
            Refresh Page
          </Button>
        </div>
      );
    }

    return this.props.children;
  }
}

const FILTERS_STORAGE_KEY = "cy.containerFilters";
const SORT_STORAGE_KEY = "cy.containerSort";
const HISTORY_POINTS = 30;

function createHistoryKey(hostId: string, containerId: string) {
  return `${hostId}:${containerId}`;
}

export default function Dashboard() {
  const { user } = useAuth();
  const [selectedHostId, setSelectedHostId] = useState<string | null>(() => readStoredHostId());
  const [selectedContainerId, setSelectedContainerId] = useState<string | null>(null);
  const [statsHistory, setStatsHistory] = useState<Record<string, ContainerStats[]>>({});
  const [normalizedStatsHistory, setNormalizedStatsHistory] = useState<Record<string, NormalizedStats[]>>({});
  const [logsContainerId, setLogsContainerId] = useState<string | null>(null);
  const [inspectContainerId, setInspectContainerId] = useState<string | null>(null);
  const [showHistoricalMetrics, setShowHistoricalMetrics] = useState(false);
  
  // Jump state for Metric-to-Log Quick Jump & shareable Log Moment deep links
  const [jumpTimestamp, setJumpTimestamp] = useState<string | null>(null);
  const [jumpMetric, setJumpMetric] = useState<"cpu" | "mem" | "net" | null>(null);
  const [jumpGrep, setJumpGrep] = useState<string | null>(null);
  const [pendingLogMoment, setPendingLogMoment] = useState<LogMomentParams | null>(() =>
    typeof window !== "undefined" ? parseLogMomentParams(window.location.search) : null,
  );
  
  const nameSearchInputRef = useRef<HTMLInputElement>(null);

  const [filters, setFilters] = useState<ContainerFilterState>(() => {
    try {
      const saved = localStorage.getItem(FILTERS_STORAGE_KEY);
      if (saved) {
        const parsed = JSON.parse(saved) as Partial<ContainerFilterState>;
        return {
          name: typeof parsed.name === "string" ? parsed.name : "",
          state: typeof parsed.state === "string" ? parsed.state : "all",
          label: typeof parsed.label === "string" ? parsed.label : "",
          image: typeof parsed.image === "string" ? parsed.image : "",
        };
      }
    } catch {
      // Ignore corrupt or unavailable localStorage
    }
    return { name: "", state: "all", label: "", image: "" };
  });
  const [sort, setSort] = useState<ContainerSortState>(() => {
    try {
      const saved = localStorage.getItem(SORT_STORAGE_KEY);
      if (saved) {
        const parsed = JSON.parse(saved) as Partial<ContainerSortState>;
        return {
          field: typeof parsed.field === "string" ? parsed.field : "name",
          direction: parsed.direction === "desc" ? "desc" : "asc",
        };
      }
    } catch {
      // Ignore corrupt or unavailable localStorage
    }
    return { field: "name", direction: "asc" };
  });
  
  const [viewMode, setViewMode] = useState<"containers" | "stacks">("containers");

  // Keyboard shortcut: Cmd/Ctrl + K focuses container search.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && !event.altKey && event.key.toLowerCase() === "k") {
        event.preventDefault();
        if (nameSearchInputRef.current) {
          nameSearchInputRef.current.focus();
          nameSearchInputRef.current.select();
          return;
        }
        setViewMode("containers");
        requestAnimationFrame(() => {
          nameSearchInputRef.current?.focus();
          nameSearchInputRef.current?.select();
        });
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  const { data: hostsData, isLoading: hostsLoading } = useQuery<HostSummary[]>({
    queryKey: ["/api/hosts"],
    enabled: Boolean(user) || import.meta.env.VITE_AUTH_DISABLED === "true",
  });

  const hosts = useMemo(() => ensureArray<HostSummary>(hostsData), [hostsData]);

  useEffect(() => {
    if (!Array.isArray(hosts) || !hosts.length) {
      setSelectedHostId(null);
      return;
    }

    if (pendingLogMoment?.hostId && hosts.some((host) => host.id === pendingLogMoment.hostId)) {
      if (selectedHostId !== pendingLogMoment.hostId) {
        setSelectedHostId(pendingLogMoment.hostId);
      }
      return;
    }

    if (!selectedHostId || !hosts.some((host) => host.id === selectedHostId)) {
      setSelectedHostId(hosts[0].id);
    }
  }, [hosts, selectedHostId, pendingLogMoment]);

  useEffect(() => {
    if (selectedHostId) {
      storeHostId(selectedHostId);
    }
  }, [selectedHostId]);

  useEffect(() => {
    try {
      localStorage.setItem(FILTERS_STORAGE_KEY, JSON.stringify(filters));
    } catch {
      // Storage unavailable
    }
  }, [filters]);

  useEffect(() => {
    try {
      localStorage.setItem(SORT_STORAGE_KEY, JSON.stringify(sort));
    } catch {
      // Storage unavailable
    }
  }, [sort]);

  const containersQueryKey = useMemo(() => {
    if (!selectedHostId) return null;
    return ["/api/hosts", selectedHostId, "containers"] as const;
  }, [selectedHostId]);


  const { data: containersData, isLoading: containersLoading } = useQuery<ContainerSummary[]>({
    queryKey: containersQueryKey ?? [],
    queryFn: getQueryFn<ContainerSummary[]>({ on401: "throw" }),
    enabled: Boolean(containersQueryKey),
    // D1: the list refreshes by itself while the containers view is shown
    // (the stacks view has its own query). No polling in a hidden tab, and
    // refetching keeps the previous data, so there is no flicker and the
    // selection, scroll position and open dialogs are untouched.
    refetchInterval: viewMode === "containers" ? 5000 : false,
    refetchIntervalInBackground: false,
  });

  const containers = useMemo(() => ensureArray<ContainerSummary>(containersData), [containersData]);

  useEffect(() => {
    if (!Array.isArray(containers) || !containers.length) {
      setSelectedContainerId(null);
      return;
    }

    // Ensure a container is selected when containers are loaded
    // This fixes the issue where remote host containers wouldn't auto-select
    if (!selectedContainerId || !containers.some((container) => container.id === selectedContainerId)) {
      setSelectedContainerId(containers[0].id);
    }
  }, [containers, selectedContainerId]);

  const detailQueryKey = useMemo(() => {
    if (!selectedHostId || !selectedContainerId) return null;
    return ["/api/hosts", selectedHostId, "containers", selectedContainerId] as const;
  }, [selectedHostId, selectedContainerId]);

  const { data: containerDetail, isLoading: detailLoading, error: detailError } = useQuery<ContainerDetail | null>({
    queryKey: detailQueryKey ?? [],
    queryFn: getQueryFn<ContainerDetail>({ on401: "throw" }),
    enabled: Boolean(detailQueryKey),
  });

  // Log detail errors for debugging
  useEffect(() => {
    if (detailError) {
      console.error("Container detail fetch error:", detailError, {
        hostId: selectedHostId,
        containerId: selectedContainerId,
      });
    }
  }, [detailError, selectedHostId, selectedContainerId]);

  const statsQueryKey = useMemo(() => {
    if (!selectedHostId || !selectedContainerId) return null;
    return ["/api/hosts", selectedHostId, "containers", selectedContainerId, "stats"] as const;
  }, [selectedHostId, selectedContainerId]);

  const statsQuery = useQuery<NormalizedStats>({
    queryKey: statsQueryKey ?? [],
    queryFn: getQueryFn<NormalizedStats>({ on401: "throw" }),
    enabled: Boolean(statsQueryKey),
    // 3s keeps the request budget (<= 50/min together with the 4s summary and
    // the 5s list refresh) while still feeling live.
    refetchInterval: 3000,
    refetchIntervalInBackground: false,
  });

  // ✅ Define host BEFORE using it in hook dependencies
  const host = useMemo(
    () => hosts.find((item) => item.id === selectedHostId) ?? null,
    [hosts, selectedHostId]
  );

  useEffect(() => {
    const stats = statsQuery.data;
    if (!stats || !selectedHostId || !selectedContainerId) return;

    const key = createHistoryKey(selectedHostId, selectedContainerId);

    // Store normalized stats for sparklines
    setNormalizedStatsHistory((prev) => {
      const history = [...(prev[key] ?? []), stats];
      return { ...prev, [key]: history.slice(-HISTORY_POINTS) };
    });

    // Convert to ContainerStats for backward compatibility
    const legacyStats: ContainerStats = {
      id: selectedContainerId,
      hostId: selectedHostId,
      provider: host?.provider || "DOCKER",
      cpuPercent: stats.cpuPct,
      memoryUsage: stats.memBytes,
      memoryLimit: stats.memLimitBytes ?? 0,
      memoryPercent: stats.memPct,
      networkRx: stats.netRx,
      networkTx: stats.netTx,
      blockRead: stats.blkRead,
      blockWrite: stats.blkWrite,
      timestamp: stats.ts,
    };

    setStatsHistory((prev) => {
      const history = [...(prev[key] ?? []), legacyStats];
      return { ...prev, [key]: history.slice(-HISTORY_POINTS) };
    });
  }, [statsQuery.data, selectedHostId, selectedContainerId, host]);
  const statsKey = selectedHostId && selectedContainerId ? createHistoryKey(selectedHostId, selectedContainerId) : null;
  const history = statsKey ? statsHistory[statsKey] ?? [] : [];
  const normalizedHistory = statsKey ? normalizedStatsHistory[statsKey] ?? [] : [];

  // Reuse the same 4s host summary query as MetricsWidgets (shared cache, zero extra requests).
  const { data: hostSummary } = useQuery<{
    byContainer?: Record<string, SummaryContainerStat>;
  }>({
    queryKey: ["/api/hosts", selectedHostId, "summary"],
    queryFn: getQueryFn<{ byContainer?: Record<string, SummaryContainerStat> }>({ on401: "throw" }),
    enabled: Boolean(selectedHostId),
    refetchInterval: 4000,
    refetchIntervalInBackground: false,
  });

  const logsContainer = containers.find((c) => c.id === logsContainerId);
  const inspectContainer = containers.find((c) => c.id === inspectContainerId);

  const latestStatsByContainer = useMemo(
    () =>
      mergeSummaryStats(
        hostSummary?.byContainer,
        statsHistory,
        selectedHostId,
        host?.provider || "DOCKER",
        selectedContainerId,
      ),
    [hostSummary?.byContainer, statsHistory, selectedHostId, host?.provider, selectedContainerId],
  );

  // Filter and sort containers
  const filteredAndSortedContainers = useMemo(
    () => filterAndSortContainers(containers, filters, sort, latestStatsByContainer),
    [containers, filters, sort, latestStatsByContainer],
  );

  const handleInspectClick = (containerId: string) => {
    setSelectedContainerId(containerId);
    setInspectContainerId(containerId);
  };

  const handleHostChange = (hostId: string) => {
    setSelectedContainerId(null);
    setSelectedHostId(hostId);
    queryClient.removeQueries({ queryKey: ["/api/hosts", hostId, "containers"] });
    // Clear any cached container details when switching hosts
    queryClient.removeQueries({ queryKey: ["/api/hosts", "containers"], predicate: (query) => 
      query.queryKey[2] === "containers" && Boolean(query.queryKey[3])
    });
  };

  // Resolve a shareable Log Moment deep link once the target host's containers load.
  useEffect(() => {
    if (!pendingLogMoment || !selectedHostId || !containers.length) return;
    if (pendingLogMoment.hostId && pendingLogMoment.hostId !== selectedHostId) return;

    const match = containers.find(
      (c) =>
        c.id === pendingLogMoment.containerId ||
        c.id.startsWith(pendingLogMoment.containerId) ||
        c.name === pendingLogMoment.containerId,
    );
    if (!match) return;

    setSelectedContainerId(match.id);
    setJumpTimestamp(pendingLogMoment.timestamp);
    setJumpMetric(null);
    setJumpGrep(pendingLogMoment.filters);
    setLogsContainerId(match.id);
    setPendingLogMoment(null);

    if (typeof window !== "undefined") {
      const cleanUrl = new URL(window.location.href);
      cleanUrl.searchParams.delete("host");
      cleanUrl.searchParams.delete("container");
      cleanUrl.searchParams.delete("timestamp");
      cleanUrl.searchParams.delete("filters");
      window.history.replaceState({}, "", cleanUrl.pathname + cleanUrl.search + cleanUrl.hash);
    }
  }, [pendingLogMoment, selectedHostId, containers]);

  const handleTimelineClick = (timestamp: string, metric?: "cpu" | "mem" | "net") => {
    if (selectedContainerId) {
      setJumpTimestamp(timestamp);
      setJumpMetric(metric || null);
      setLogsContainerId(selectedContainerId);
    }
  };

  return (
    <DashboardErrorBoundary>
    <title>Dashboard - ContainerYard</title>
    <div className="mx-auto max-w-container px-4 sm:px-6 py-6">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between mb-6">
        <h1 className="text-2xl sm:text-display font-semibold tracking-tight">Dashboard</h1>
        <div className="flex flex-wrap items-center gap-2 sm:gap-3">
          {/* Needs PostgreSQL; the server reports it as unavailable in SQLite mode. */}
          {window.__CY_FEATURES__?.historicalMetrics !== false && (
            <Button
              variant="outline"
              size="sm"
              onClick={() => setShowHistoricalMetrics(!showHistoricalMetrics)}
            >
              {showHistoricalMetrics ? "Hide" : "Show"} Historical Metrics
            </Button>
          )}
          {user?.role === "ADMIN" && (
            <Link href={hostLogsPath(selectedHostId ?? hosts[0]?.id ?? "local")}>
              <Button variant="outline" size="sm">
                Host Logs
              </Button>
            </Link>
          )}
        </div>
      </div>

      {/* Metrics Widgets */}
      {selectedHostId && (
        <div className="mb-6">
          <MetricsWidgets hostId={selectedHostId} />
        </div>
      )}

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-[minmax(0,1.25fr)_minmax(0,1fr)]">
        <Card className="overflow-hidden min-w-0">
          <CardHeader className="space-y-2.5 pb-3 pt-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <CardTitle className="text-lg">Hosts</CardTitle>
              <Tabs value={viewMode} onValueChange={(v) => setViewMode(v as "containers" | "stacks")}>
                <TabsList className="grid w-full grid-cols-2">
                  <TabsTrigger value="containers" className="gap-1.5 text-xs sm:text-sm">
                    <List className="h-3.5 w-3.5" />
                    Containers
                  </TabsTrigger>
                  <TabsTrigger value="stacks" className="gap-1.5 text-xs sm:text-sm">
                    <Layers className="h-3.5 w-3.5" />
                    Stacks
                  </TabsTrigger>
                </TabsList>
              </Tabs>
            </div>
            <HostSwitcher
              hosts={hosts}
              selectedHostId={selectedHostId}
              onChange={handleHostChange}
              isLoading={hostsLoading}
            />
          </CardHeader>
          <Separator />
          <CardContent className="p-0">
            <Suspense fallback={<div className="p-4 text-sm text-muted-foreground">Loading view...</div>}>
              {viewMode === "containers" && (
              <>
              {/* Compact Filter & Sort Toolbar */}
              <div className="px-4 py-2.5 border-b bg-muted/20 flex flex-wrap items-center gap-2">
                <span className="text-[11px] font-medium uppercase tracking-wider text-muted-foreground">Filter</span>

                {/* Name Search (Cmd/Ctrl + K) */}
                <div className="relative flex-1 min-w-[140px] sm:max-w-[180px]">
                  <Search className="h-3.5 w-3.5 text-muted-foreground absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <Input
                    ref={nameSearchInputRef}
                    placeholder="Search name…"
                    aria-label="Search containers by name"
                    value={filters.name}
                    onChange={(e) => setFilters(prev => ({ ...prev, name: e.target.value }))}
                    onKeyDown={(e) => {
                      if (e.key === "Escape" && filters.name) {
                        e.stopPropagation();
                        setFilters(prev => ({ ...prev, name: "" }));
                      }
                    }}
                    className="h-8 pl-8 pr-9 text-xs"
                  />
                  <kbd className="hidden sm:inline-flex items-center px-1 py-0.5 text-[10px] font-mono text-muted-foreground bg-muted border border-border/80 rounded absolute right-1.5 top-1/2 -translate-y-1/2 pointer-events-none">
                    ⌘K
                  </kbd>
                </div>

                {/* State Filter */}
                <Select value={filters.state} onValueChange={(value) => setFilters(prev => ({ ...prev, state: value }))}>
                  <SelectTrigger className="w-24 h-8 text-xs" aria-label="Filter by state">
                    <SelectValue placeholder="State" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="all">All</SelectItem>
                    <SelectItem value="running">Running</SelectItem>
                    <SelectItem value="exited">Exited</SelectItem>
                  </SelectContent>
                </Select>

                {/* Label Filter */}
                <Input
                  placeholder="Label"
                  aria-label="Filter by label"
                  value={filters.label}
                  onChange={(e) => setFilters(prev => ({ ...prev, label: e.target.value }))}
                  className="flex-1 min-w-[96px] sm:max-w-[120px] h-8 text-xs"
                />

                {/* Image Filter */}
                <Input
                  placeholder="Image"
                  aria-label="Filter by image"
                  value={filters.image}
                  onChange={(e) => setFilters(prev => ({ ...prev, image: e.target.value }))}
                  className="flex-1 min-w-[96px] sm:max-w-[120px] h-8 text-xs"
                />

                {/* Clear Filters */}
                {(filters.name || filters.state !== "all" || filters.label || filters.image) && (
                  <Button
                    variant="ghost"
                    size="sm"
                    className="h-8 px-2"
                    aria-label="Clear filters"
                    onClick={() => setFilters({ name: "", state: "all", label: "", image: "" })}
                  >
                    <X className="h-4 w-4" />
                  </Button>
                )}

                <span className="hidden sm:block h-4 w-px bg-border mx-0.5" aria-hidden="true" />

                <span className="text-[11px] font-medium uppercase tracking-wider text-muted-foreground">Sort</span>
                <Select
                  value={sort.field}
                  onValueChange={(field) => setSort(prev => ({ ...prev, field }))}
                >
                  <SelectTrigger className="w-28 h-8 text-xs" aria-label="Sort field">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="name">Name</SelectItem>
                    <SelectItem value="cpu">CPU %</SelectItem>
                    <SelectItem value="memory">Memory %</SelectItem>
                    <SelectItem value="uptime">Uptime</SelectItem>
                  </SelectContent>
                </Select>

                <Select
                  value={sort.direction}
                  onValueChange={(direction) => setSort(prev => ({ ...prev, direction }))}
                >
                  <SelectTrigger className="w-24 h-8 text-xs" aria-label="Sort direction">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="asc">Asc</SelectItem>
                    <SelectItem value="desc">Desc</SelectItem>
                  </SelectContent>
                </Select>
              </div>

              <ContainerTable
                containers={filteredAndSortedContainers}
                host={host}
                selectedId={selectedContainerId}
                onSelect={setSelectedContainerId}
                statsByContainer={latestStatsByContainer}
                isLoading={containersLoading}
                onLogsClick={setLogsContainerId}
                onInspectClick={handleInspectClick}
              />
              </>
              )}
              {viewMode === "stacks" && selectedHostId && (
                <div className="p-4">
                  <StackView
                    hostId={selectedHostId}
                    host={hosts.find(h => h.id === selectedHostId) || null}
                    onContainerSelect={setSelectedContainerId}
                    onLogsClick={setLogsContainerId}
                    onInspectClick={handleInspectClick}
                    selectedContainerId={selectedContainerId}
                  />
                </div>
              )}
            </Suspense>
          </CardContent>
        </Card>

        <div className="flex min-w-0 flex-col gap-6">
           {Array.isArray(normalizedHistory) && normalizedHistory.length > 0 && (
            <Card>
              <CardHeader className="pb-3 pt-4">
                <CardTitle className="text-lg">Real-time Metrics</CardTitle>
              </CardHeader>
              <CardContent>
                <Suspense fallback={<div className="h-24 bg-muted/20 animate-pulse rounded" />}>
                  <StatsChips statsHistory={normalizedHistory} />
                </Suspense>
              </CardContent>
            </Card>
          )}
          
          {detailLoading ? (
            <Card className="flex-1">
              <CardHeader className="pb-3 pt-4">
                <CardTitle className="text-lg">Container overview</CardTitle>
              </CardHeader>
              <CardContent className="space-y-4">
                <p className="text-sm text-muted-foreground">Loading container details…</p>
                <Skeleton className="h-6 w-48" />
                <Skeleton className="h-28 w-full" />
                <div className="grid grid-cols-2 gap-4">
                  <Skeleton className="h-12 w-full" />
                  <Skeleton className="h-12 w-full" />
                </div>
              </CardContent>
            </Card>
          ) : (
            <StatsPanel 
              host={host} 
              detail={containerDetail ?? null} 
              statsHistory={history} 
              onTimelineClick={handleTimelineClick}
            />
          )}
        </div>
      </div>

      {/* Historical Metrics Section */}
      {showHistoricalMetrics && selectedHostId && selectedContainerId && containerDetail && (
        <div className="mt-6">
          <Suspense fallback={<div className="text-sm text-muted-foreground">Loading chart...</div>}>
            <HistoricalMetricsChart
              hostId={selectedHostId}
              containerId={selectedContainerId}
              containerName={containerDetail.name}
            />
          </Suspense>
        </div>
      )}

      {logsContainerId && logsContainer && selectedHostId && (
        <Suspense>
          <LogsDrawer
            open={Boolean(logsContainerId)}
            onOpenChange={(open) => {
              if (!open) {
                setLogsContainerId(null);
                setJumpTimestamp(null);
                setJumpMetric(null);
                setJumpGrep(null);
              }
            }}
            hostId={selectedHostId}
            containerId={logsContainerId}
            containerName={logsContainer.name}
            initialJumpTimestamp={jumpTimestamp}
            initialJumpMetric={jumpMetric}
            initialGrep={jumpGrep}
          />
        </Suspense>
      )}

      {inspectContainerId && (
        <Suspense>
          <InspectModal
            open={Boolean(inspectContainerId)}
            onOpenChange={(open) => !open && setInspectContainerId(null)}
            container={containerDetail?.id === inspectContainerId ? containerDetail : null}
            containerName={inspectContainer?.name}
            isLoading={detailLoading || containerDetail?.id !== inspectContainerId}
          />
        </Suspense>
      )}
    </div>
    </DashboardErrorBoundary>
  );
}