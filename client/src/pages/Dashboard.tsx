import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { useAuth } from "@/components/AuthGate";
import { getQueryFn, queryClient } from "@/lib/queryClient";
import { Link } from "wouter";
import type { ContainerDetail, ContainerSummary, HostSummary, NormalizedStats } from "@shared/monitoring";
import { HostSwitcher } from "@/features/monitoring/HostSwitcher";
import { MetricsWidgets } from "@/features/monitoring/MetricsWidgets";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { List, Layers } from "lucide-react";
import { ensureArray } from "@/lib/utils";
import { hostLogsPath, readStoredHostId, storeHostId } from "@/lib/hostSelection";
import {
  filterAndSortContainers,
  mergeSummaryStats,
  pickContainerId,
  type SummaryContainerStat,
} from "@/features/monitoring/dashboardFilters";
import type { LogMomentParams } from "@/lib/logMomentLink";
import { useLogMomentDeepLink } from "@/features/monitoring/useLogMomentDeepLink";
import { DashboardErrorBoundary } from "@/components/DashboardErrorBoundary";
import { LazyPart } from "@/components/LazyPart";
import { loadContainerTable, loadStackView } from "@/features/monitoring/dashboardLazy";
import { FilterSortToolbar } from "@/features/monitoring/FilterSortToolbar";
import { DashboardOverlays } from "@/features/monitoring/DashboardOverlays";
import { ContainerInspector } from "@/features/monitoring/ContainerInspector";
import { EventsCard } from "@/features/monitoring/EventsCard";
import { listRows } from "@/features/monitoring/listRows";
import { usePersistentFilters } from "@/features/monitoring/usePersistentFilters";
import { useHostEvents } from "@/hooks/useHostEvents";
import type { HostEventItem } from "@/hooks/useHostEvents";
import { useStatsHistory } from "@/features/monitoring/useStatsHistory";
import { useFocusReturn } from "@/lib/focusReturn";

export default function Dashboard() {
  const { user } = useAuth();
  const [selectedHostId, setSelectedHostId] = useState<string | null>(() => readStoredHostId());
  const [selectedContainerId, setSelectedContainerId] = useState<string | null>(null);
  const [logsContainerId, setLogsContainerId] = useState<string | null>(null);
  const [inspectContainerId, setInspectContainerId] = useState<string | null>(null);
  // B8: remember the control that opened an overlay and give focus back to it
  // when the overlay closes (Radix's own restore can target a detached node).
  const focusReturn = useFocusReturn();
  const openLogs = useCallback(
    (containerId: string | null) => {
      if (containerId) focusReturn.capture();
      setLogsContainerId(containerId);
    },
    [focusReturn],
  );
  const openInspect = useCallback(
    (containerId: string | null) => {
      if (containerId) focusReturn.capture();
      setInspectContainerId(containerId);
    },
    [focusReturn],
  );
  const [showHistoricalMetrics, setShowHistoricalMetrics] = useState(false);

  // Jump state for Metric-to-Log Quick Jump & shareable Log Moment deep links
  const [jumpTimestamp, setJumpTimestamp] = useState<string | null>(null);
  const [jumpMetric, setJumpMetric] = useState<"cpu" | "mem" | "net" | null>(null);
  const [jumpGrep, setJumpGrep] = useState<string | null>(null);

  const nameSearchInputRef = useRef<HTMLInputElement>(null);

  const { filters, setFilters, sort, setSort } = usePersistentFilters();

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
    if (selectedHostId) {
      storeHostId(selectedHostId);
    }
  }, [selectedHostId]);

  const containersQueryKey = useMemo(() => {
    if (!selectedHostId) return null;
    return ["/api/hosts", selectedHostId, "containers"] as const;
  }, [selectedHostId]);

  // B4/F2: container events arrive over the server's shared per-host
  // events stream (Docker or cAdvisor, one connection per host, shared by all clients). While the
  // stream is live the list refetches on each event plus a 60s safety net;
  // when it is not live (lost stream, ended session, a host without events) the 5s
  // polling fallback applies, so a paused container still shows within seconds.
  const selectedHostSummary = hosts.find((h) => h.id === selectedHostId) ?? null;
  const isCadvisor = selectedHostSummary?.provider === "CADVISOR_ONLY";
  // Events arrive in bursts (a restart is die+start ~200ms apart; a
  // crash-looping container repeats that every few seconds). One refetch runs
  // 750 ms after the first event of a burst, so the request budget stays flat
  // and a host that never goes quiet still refreshes. Only exact keys are
  // invalidated: the stats query keeps its own interval (a prefix invalidation
  // would refetch it on every event too), and the detail panel refetches only when an event
  // of the burst is about the selected container.
  const eventRefetchTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  // The containers of the burst, and for each whether it was removed.
  const burst = useRef(new Map<string, boolean>());
  // The Stacks view polls by itself and does not show the list, so there a burst
  // is read again only when it is about the selected container, with one request.
  // The list is read when it is shown, if something happened in between.
  const listIsShown = viewMode === "containers";
  const listIsShownRef = useRef(listIsShown);
  const missedEvents = useRef(false);
  useEffect(() => {
    listIsShownRef.current = listIsShown;
  }, [listIsShown]);
  useEffect(() => {
    const containersOfBurst = burst.current;
    return () => {
      if (eventRefetchTimer.current) clearTimeout(eventRefetchTimer.current);
      eventRefetchTimer.current = null;
      containersOfBurst.clear();
    };
  }, [selectedHostId, selectedContainerId]);
  const readAgain = useCallback((...key: string[]) => {
    void queryClient.invalidateQueries({ queryKey: ["/api/hosts", ...key], exact: true });
  }, []);
  const refreshOnEvents = useCallback(
    (event: HostEventItem) => {
      if (!selectedHostId) return;
      missedEvents.current = true;
      // cAdvisor knows only containers that run: one that stops leaves the list, until it starts again.
      const isGone = event.action === "destroy" || (isCadvisor && event.action === "stop");
      const wasGone = burst.current.get(event.containerId) === true;
      burst.current.set(event.containerId, isGone || (wasGone && event.action !== "start"));
      if (eventRefetchTimer.current) return;
      eventRefetchTimer.current = setTimeout(() => {
        eventRefetchTimer.current = null;
        // Undefined: no event was about the selected container.
        const selectedRemoved = selectedContainerId ? burst.current.get(selectedContainerId) : undefined;
        burst.current.clear();
        if (listIsShownRef.current) {
          missedEvents.current = false;
          readAgain(selectedHostId, "containers");
          readAgain(selectedHostId, "stacks");
        } else if (selectedRemoved) {
          // There are no details any more. Without it in the list, another container is selected.
          readAgain(selectedHostId, "containers");
          return;
        }
        if (selectedContainerId && selectedRemoved !== undefined)
          readAgain(selectedHostId, "containers", selectedContainerId);
      }, 750);
    },
    [selectedHostId, selectedContainerId, isCadvisor, readAgain],
  );
  // The stream is back after a gap: refetch immediately and broadly (prefix)
  // once, because anything may have been missed.
  const refreshAll = useCallback(() => {
    if (!selectedHostId) return;
    void queryClient.invalidateQueries({ queryKey: ["/api/hosts", selectedHostId, "containers"] });
    void queryClient.invalidateQueries({ queryKey: ["/api/hosts", selectedHostId, "stacks"] });
  }, [selectedHostId]);
  const refreshOnResync = useCallback(() => {
    if (listIsShownRef.current) return refreshAll();
    missedEvents.current = true;
    if (!selectedHostId || !selectedContainerId) return;
    // The selected container may have changed (details) or be gone (list).
    readAgain(selectedHostId, "containers");
    readAgain(selectedHostId, "containers", selectedContainerId);
  }, [selectedHostId, selectedContainerId, refreshAll, readAgain]);
  const { state: eventsState, recent: recentEvents } = useHostEvents({
    hostId: selectedHostId,
    hostKnown: Boolean(selectedHostSummary),
    onEvent: refreshOnEvents,
    onResync: refreshOnResync,
  });
  useEffect(() => {
    if (!listIsShown || !missedEvents.current) return;
    missedEvents.current = false;
    refreshAll();
  }, [listIsShown, refreshAll]);

  const { data: containersData, isLoading: containersLoading } = useQuery<ContainerSummary[]>({
    queryKey: containersQueryKey ?? [],
    queryFn: getQueryFn<ContainerSummary[]>({ on401: "throw" }),
    enabled: Boolean(containersQueryKey),
    // D1: the list refreshes by itself while the containers view is shown
    // (the stacks view has its own query). No polling in a hidden tab, and
    // refetching keeps the previous data, so there is no flicker and the
    // selection, scroll position and open dialogs are untouched. B4: with a
    // live events stream the interval is only a safety net; without one it is
    // the primary refresh (polling fallback).
    refetchInterval: viewMode === "containers" ? (eventsState === "live" ? 60000 : 5000) : false,
    refetchIntervalInBackground: false,
  });

  const containers = useMemo(() => ensureArray<ContainerSummary>(containersData), [containersData]);

  const handleLogMomentResolved = useCallback(
    (match: ContainerSummary, moment: LogMomentParams) => {
      setSelectedContainerId(match.id);
      setJumpTimestamp(moment.timestamp);
      setJumpMetric(null);
      setJumpGrep(moment.filters);
      focusReturn.capture();
      setLogsContainerId(match.id);
    },
    [focusReturn],
  );
  const { pendingLogMoment } = useLogMomentDeepLink(containers, selectedHostId, handleLogMomentResolved);

  useEffect(() => {
    if (!hosts.length) {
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
    // Remote host containers are selected in the same way as local ones.
    const picked = pickContainerId(containers, selectedContainerId);
    if (picked !== selectedContainerId) setSelectedContainerId(picked);
  }, [containers, selectedContainerId]);

  const detailQueryKey = useMemo(() => {
    if (!selectedHostId || !selectedContainerId) return null;
    return ["/api/hosts", selectedHostId, "containers", selectedContainerId] as const;
  }, [selectedHostId, selectedContainerId]);

  const {
    data: containerDetail,
    isLoading: detailLoading,
    error: detailError,
  } = useQuery<ContainerDetail | null>({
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
    // 5s keeps the request budget (<= 35/min together with the 5s summary,
    // the event-driven list refetch and the 60s safety net) while still
    // feeling live; state changes arrive instantly over the events stream.
    refetchInterval: 5000,
    refetchIntervalInBackground: false,
  });

  // ✅ Define host BEFORE using it in hook dependencies
  const host = useMemo(() => hosts.find((item) => item.id === selectedHostId) ?? null, [hosts, selectedHostId]);

  const { history, statsHistory } = useStatsHistory(
    statsQuery.data,
    selectedHostId,
    selectedContainerId,
    host?.provider || "DOCKER",
    statsQuery.errorUpdatedAt,
  );

  // Reuse the same 5s host summary query as MetricsWidgets (shared cache, zero extra requests).
  const { data: hostSummary } = useQuery<{
    byContainer?: Record<string, SummaryContainerStat>;
  }>({
    queryKey: ["/api/hosts", selectedHostId, "summary"],
    queryFn: getQueryFn<{ byContainer?: Record<string, SummaryContainerStat> }>({ on401: "throw" }),
    enabled: Boolean(selectedHostId),
    refetchInterval: 5000,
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
    openInspect(containerId);
  };

  const handleHostChange = (hostId: string) => {
    setSelectedContainerId(null);
    setSelectedHostId(hostId);
    queryClient.removeQueries({ queryKey: ["/api/hosts", hostId, "containers"] });
    // Clear any cached container details when switching hosts
    queryClient.removeQueries({
      queryKey: ["/api/hosts", "containers"],
      predicate: (query) => query.queryKey[2] === "containers" && Boolean(query.queryKey[3]),
    });
  };

  const handleTimelineClick = (timestamp: string, metric?: "cpu" | "mem" | "net") => {
    if (selectedContainerId) {
      setJumpTimestamp(timestamp);
      setJumpMetric(metric || null);
      openLogs(selectedContainerId);
    }
  };

  return (
    <DashboardErrorBoundary>
      <title>Dashboard - ContainerYard</title>
      <div className="mx-auto max-w-container px-4 sm:px-6 py-4 sm:py-6">
        <div className="flex flex-col gap-2 sm:gap-3 sm:flex-row sm:items-end sm:justify-between mb-4 sm:mb-6">
          <div className="min-w-0">
            <h1 className="text-2xl sm:text-display font-semibold tracking-tight">Dashboard</h1>
            <p className="mt-0.5 text-sm text-muted-foreground truncate">
              {containers.filter((c) => c.state === "running").length} of {containers.length} containers running
              {host ? ` · host ${host.name}` : ""}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2 sm:gap-3 shrink-0">
            {/* Historical metrics need the database; the server reports them as unavailable without it. */}
            {window.__CY_FEATURES__?.historicalMetrics !== false && (
              <Button variant="outline" size="sm" onClick={() => setShowHistoricalMetrics(!showHistoricalMetrics)}>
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
            {user?.role === "ADMIN" && (
              <Button asChild variant="outline" size="sm">
                <Link href="/system" data-testid="link-system">
                  System
                </Link>
              </Button>
            )}
          </div>
        </div>

        {/* One grid with one gap: summary cards, list (2 columns) + inspector, events. One column below lg. */}
        <div className="grid grid-cols-1 gap-4 sm:gap-6 lg:grid-cols-3">
          {selectedHostId && <MetricsWidgets hostId={selectedHostId} containers={containers} hostName={host?.name} />}

          <Tabs
            value={viewMode}
            onValueChange={(v) => setViewMode(v as "containers" | "stacks")}
            className="flex min-w-0 flex-col lg:col-span-2"
          >
            <Card className="flex min-w-0 flex-1 flex-col overflow-hidden" data-testid="container-list-card">
              <div className="flex flex-wrap items-center gap-x-4 gap-y-2 border-b px-4 py-3">
                <h2 className="text-base font-semibold leading-6 tracking-tight sm:text-lg sm:leading-6">Containers</h2>
                <HostSwitcher
                  hosts={hosts}
                  selectedHostId={selectedHostId}
                  onChange={handleHostChange}
                  isLoading={hostsLoading}
                  className="flex min-w-0 flex-1 items-center gap-2 sm:ml-auto sm:max-w-64"
                />
                <TabsList className="grid h-9 w-full grid-cols-2 sm:w-auto">
                  <TabsTrigger value="containers" className="h-7 gap-1.5 py-0 text-xs sm:text-sm">
                    <List className="h-3.5 w-3.5" />
                    Containers
                  </TabsTrigger>
                  <TabsTrigger value="stacks" className="h-7 gap-1.5 py-0 text-xs sm:text-sm">
                    <Layers className="h-3.5 w-3.5" />
                    Stacks
                  </TabsTrigger>
                </TabsList>
              </div>
              <TabsContent
                value="containers"
                forceMount
                className="mt-0 flex flex-1 flex-col data-[state=inactive]:hidden"
              >
                {viewMode === "containers" && (
                  <>
                    <FilterSortToolbar
                      filters={filters}
                      setFilters={setFilters}
                      sort={sort}
                      setSort={setSort}
                      nameSearchInputRef={nameSearchInputRef}
                    />

                    <LazyPart
                      load={loadContainerTable}
                      label="The container list"
                      fallback={
                        <div
                          className="list-window p-4 text-sm text-muted-foreground"
                          style={listRows(filteredAndSortedContainers.length)}
                        >
                          Loading list…
                        </div>
                      }
                      props={{
                        containers: filteredAndSortedContainers,
                        host,
                        selectedId: selectedContainerId,
                        onSelect: setSelectedContainerId,
                        statsByContainer: latestStatsByContainer,
                        isLoading: containersLoading,
                        onLogsClick: openLogs,
                        onInspectClick: handleInspectClick,
                      }}
                    />
                  </>
                )}
              </TabsContent>
              {/* From lg the stacks scroll inside the card, which stays as high as the inspector. */}
              <TabsContent
                value="stacks"
                forceMount
                className="relative mt-0 flex-1 data-[state=inactive]:hidden lg:min-h-[614px]"
              >
                {viewMode === "stacks" && selectedHostId && (
                  <div className="p-4 lg:absolute lg:inset-0 lg:overflow-y-auto">
                    <LazyPart
                      load={loadStackView}
                      label="The stacks view"
                      fallback={<div className="p-4 text-sm text-muted-foreground">Loading stacks…</div>}
                      props={{
                        hostId: selectedHostId,
                        host: hosts.find((h) => h.id === selectedHostId) || null,
                        onContainerSelect: setSelectedContainerId,
                        onLogsClick: openLogs,
                        onInspectClick: handleInspectClick,
                        selectedContainerId,
                      }}
                    />
                  </div>
                )}
              </TabsContent>
            </Card>
          </Tabs>

          <ContainerInspector
            host={host}
            container={containerDetail ?? containers.find((c) => c.id === selectedContainerId) ?? null}
            statsHistory={history}
            onTimelineClick={handleTimelineClick}
            events={recentEvents}
          />

          <EventsCard events={recentEvents} state={eventsState} limited={isCadvisor} />
        </div>

        <DashboardOverlays
          showHistoricalMetrics={showHistoricalMetrics}
          selectedHostId={selectedHostId}
          selectedContainerId={selectedContainerId}
          containerDetail={containerDetail}
          detailLoading={detailLoading}
          logsContainerId={logsContainerId}
          logsContainer={logsContainer}
          jumpTimestamp={jumpTimestamp}
          jumpMetric={jumpMetric}
          jumpGrep={jumpGrep}
          onCloseAutoFocus={focusReturn.onCloseAutoFocus}
          onLogsOpenChange={(open) => {
            if (!open) {
              setLogsContainerId(null);
              setJumpTimestamp(null);
              setJumpMetric(null);
              setJumpGrep(null);
            }
          }}
          inspectContainerId={inspectContainerId}
          inspectContainer={inspectContainer}
          onInspectOpenChange={(open) => !open && setInspectContainerId(null)}
        />
      </div>
    </DashboardErrorBoundary>
  );
}
