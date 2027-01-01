import { useState } from "react";
import { useInfiniteQuery } from "@tanstack/react-query";
import { StatusPill } from "@/components/StatusPill";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { apiFetch } from "@/lib/api";
import { AUDIT_CATEGORIES, auditActionLabel, auditOutcome, shortId, type AuditRow } from "@/lib/auditLabels";
import { errorMessage } from "@/lib/errors";

const PAGE_SIZE = 50;

interface AuditPage {
  entries: AuditRow[];
  nextBefore: number | null;
}

/** The audit log as a readable list: who did what, when, and whether it worked. */
export function ActivityCard() {
  const [category, setCategory] = useState<string>("all");
  const prefix = AUDIT_CATEGORIES.find((c) => c.value === category)?.prefix ?? "";
  const query = useInfiniteQuery({
    queryKey: ["/api/audit", prefix],
    staleTime: 0,
    initialPageParam: null as number | null,
    queryFn: async ({ pageParam }) => {
      const params = new URLSearchParams({ limit: String(PAGE_SIZE) });
      if (prefix) params.set("action", prefix);
      if (pageParam !== null) params.set("before", String(pageParam));
      return (await (await apiFetch(`/api/audit?${params}`)).json()) as AuditPage;
    },
    getNextPageParam: (page) => (page.entries.length === PAGE_SIZE ? page.nextBefore : null),
  });
  const rows = query.data?.pages.flatMap((page) => page.entries) ?? [];

  return (
    <Card data-testid="activity-card">
      <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-2 space-y-0">
        <CardTitle className="text-base">Activity</CardTitle>
        <Select value={category} onValueChange={setCategory}>
          <SelectTrigger className="h-9 w-40" aria-label="Filter activity" data-testid="select-activity">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {AUDIT_CATEGORIES.map((c) => (
              <SelectItem key={c.value} value={c.value}>
                {c.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </CardHeader>
      <CardContent className="space-y-3">
        {query.isError ? (
          <p className="text-sm text-status-danger" role="alert">
            The activity did not load: {errorMessage(query.error)}
          </p>
        ) : query.isLoading ? (
          <Skeleton className="h-40 w-full" />
        ) : rows.length === 0 ? (
          <p className="text-sm text-muted-foreground" data-testid="activity-empty">
            Nothing recorded here yet.
          </p>
        ) : (
          <ul className="divide-y rounded-md border" data-testid="activity-list">
            {rows.map((row) => (
              <ActivityRow key={row.id} row={row} />
            ))}
          </ul>
        )}
        {query.hasNextPage && (
          <Button
            size="sm"
            variant="outline"
            onClick={() => void query.fetchNextPage()}
            disabled={query.isFetchingNextPage}
            data-testid="button-older-activity"
          >
            {query.isFetchingNextPage ? "Loading…" : "Show older"}
          </Button>
        )}
      </CardContent>
    </Card>
  );
}

function ActivityRow({ row }: { row: AuditRow }) {
  const who = [row.userEmail ?? "not signed in", row.ip].filter(Boolean).join(" · ");
  return (
    <li className="flex flex-col gap-1 px-3 py-2 sm:flex-row sm:items-baseline sm:gap-3" data-testid="activity-row">
      <span className="flex shrink-0 items-center gap-2 sm:w-64">
        <StatusPill {...auditOutcome(row.outcome)} />
        <time className="whitespace-nowrap text-xs text-muted-foreground" dateTime={row.createdAt}>
          {new Date(row.createdAt).toLocaleString("en-US", { hour12: false })}
        </time>
      </span>
      <span className="min-w-0 flex-1 text-sm">
        <span className="font-medium" title={row.action}>
          {auditActionLabel(row.action)}
        </span>
        {row.target && (
          <span className="ml-1.5 break-all font-mono text-xs" title={row.target}>
            {shortId(row.target)}
          </span>
        )}
        {row.hostId && <span className="ml-1.5 text-xs text-muted-foreground">on {row.hostId}</span>}
        {row.detail && <span className="block break-words text-xs text-muted-foreground">{row.detail}</span>}
      </span>
      <span className="min-w-0 break-all text-xs text-muted-foreground sm:max-w-64 sm:text-right">{who}</span>
    </li>
  );
}
