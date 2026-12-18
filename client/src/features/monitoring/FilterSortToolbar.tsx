import { useEffect, useState, type Dispatch, type RefObject, type SetStateAction } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Search, SlidersHorizontal, X } from "lucide-react";
import type {
  ContainerFilterState,
  ContainerSortState,
} from "@/features/monitoring/dashboardFilters";

interface FilterSortToolbarProps {
  filters: ContainerFilterState;
  setFilters: Dispatch<SetStateAction<ContainerFilterState>>;
  sort: ContainerSortState;
  setSort: Dispatch<SetStateAction<ContainerSortState>>;
  nameSearchInputRef: RefObject<HTMLInputElement | null>;
}

/** True below the sm breakpoint (639px), live-updating. SPA only, no SSR. */
function useIsPhone(): boolean {
  const [isPhone, setIsPhone] = useState(
    () => typeof window !== "undefined" && window.matchMedia("(max-width: 639px)").matches,
  );
  useEffect(() => {
    const mq = window.matchMedia("(max-width: 639px)");
    const onChange = () => setIsPhone(mq.matches);
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, []);
  return isPhone;
}

function activeFilterCount(filters: ContainerFilterState, sort: ContainerSortState): number {
  let n = 0;
  if (filters.name) n++;
  if (filters.state !== "all") n++;
  if (filters.label) n++;
  if (filters.image) n++;
  if (sort.field !== "name" || sort.direction !== "asc") n++;
  return n;
}

/**
 * Filter and sort toolbar above the container list.
 *
 * C1: at 1440 px (and down to the lg two-column breakpoint) search, state,
 * label, image and sort (field and direction) sit on ONE line — no "Filters"
 * button hiding them. Below sm, search stays visible and the rest collapses
 * behind one button that shows how many filters are active.
 *
 * C2: every filter and sort option of 6.2 stays (state all/running/exited,
 * sort name/cpu/memory/uptime, asc/desc), the app's own Select is used, the
 * Cmd/Ctrl+K shortcut still focuses search, and the localStorage keys are
 * untouched (usePersistentFilters). Each control is rendered exactly once
 * (matchMedia switches layout), so aria-labels never duplicate in the DOM.
 */
export function FilterSortToolbar({
  filters,
  setFilters,
  sort,
  setSort,
  nameSearchInputRef,
}: FilterSortToolbarProps) {
  const isPhone = useIsPhone();
  const [panelOpen, setPanelOpen] = useState(false);
  const activeCount = activeFilterCount(filters, sort);
  const hasActive = activeCount > 0;

  const clearFilters = () => setFilters({ name: "", state: "all", label: "", image: "" });

  const searchInput = (
    <div className="relative min-w-0 flex-1">
      <Search className="h-3.5 w-3.5 text-muted-foreground absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
      <Input
        ref={nameSearchInputRef}
        placeholder="Search name…"
        aria-label="Search containers by name"
        value={filters.name}
        onChange={(e) => setFilters((prev) => ({ ...prev, name: e.target.value }))}
        onKeyDown={(e) => {
          if (e.key === "Escape" && filters.name) {
            e.stopPropagation();
            setFilters((prev) => ({ ...prev, name: "" }));
          }
        }}
        className="h-8 pl-8 pr-9 text-xs"
      />
      <kbd className="hidden sm:inline-flex items-center px-1 py-0.5 text-[10px] font-mono text-muted-foreground bg-muted border border-border/80 rounded absolute right-1.5 top-1/2 -translate-y-1/2 pointer-events-none">
        ⌘K
      </kbd>
    </div>
  );

  const stateSelect = (
    <Select value={filters.state} onValueChange={(value) => setFilters((prev) => ({ ...prev, state: value }))}>
      <SelectTrigger className="w-[6.5rem] h-8 text-xs" aria-label="Filter by state">
        <SelectValue placeholder="State" />
      </SelectTrigger>
      <SelectContent>
        <SelectItem value="all">All</SelectItem>
        <SelectItem value="running">Running</SelectItem>
        <SelectItem value="exited">Exited</SelectItem>
      </SelectContent>
    </Select>
  );

  const labelInput = (
    <Input
      placeholder="Label"
      aria-label="Filter by label"
      value={filters.label}
      onChange={(e) => setFilters((prev) => ({ ...prev, label: e.target.value }))}
      className="w-20 h-8 text-xs"
    />
  );

  const imageInput = (
    <Input
      placeholder="Image"
      aria-label="Filter by image"
      value={filters.image}
      onChange={(e) => setFilters((prev) => ({ ...prev, image: e.target.value }))}
      className="w-20 h-8 text-xs"
    />
  );

  const sortFieldSelect = (
    <Select value={sort.field} onValueChange={(field) => setSort((prev) => ({ ...prev, field }))}>
      <SelectTrigger className="w-[6.5rem] h-8 text-xs" aria-label="Sort field">
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        <SelectItem value="name">Name</SelectItem>
        <SelectItem value="cpu">CPU %</SelectItem>
        <SelectItem value="memory">Memory %</SelectItem>
        <SelectItem value="uptime">Uptime</SelectItem>
      </SelectContent>
    </Select>
  );

  const sortDirectionSelect = (
    <Select
      value={sort.direction}
      onValueChange={(direction) => setSort((prev) => ({ ...prev, direction }))}
    >
      <SelectTrigger className="w-20 h-8 text-xs" aria-label="Sort direction">
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        <SelectItem value="asc">Asc</SelectItem>
        <SelectItem value="desc">Desc</SelectItem>
      </SelectContent>
    </Select>
  );

  const clearButton = hasActive ? (
    <Button
      variant="ghost"
      size="sm"
      className="h-8 w-8 px-0 shrink-0"
      aria-label="Clear filters"
      onClick={clearFilters}
    >
      <X className="h-4 w-4" />
    </Button>
  ) : null;

  if (isPhone) {
    return (
      <div className="px-3 py-2 border-b bg-muted/20" data-testid="filter-toolbar">
        <div className="flex items-center gap-1.5">
          {searchInput}
          <Button
            variant="outline"
            size="sm"
            className="h-8 gap-1.5 px-2 shrink-0"
            aria-expanded={panelOpen}
            aria-controls="filter-panel"
            data-testid="button-filters-toggle"
            onClick={() => setPanelOpen((o) => !o)}
          >
            <SlidersHorizontal className="h-3.5 w-3.5" aria-hidden />
            Filters
            {activeCount > 0 && (
              <span
                className="inline-flex items-center justify-center rounded-full bg-primary text-primary-foreground text-[10px] font-semibold min-w-4 h-4 px-1"
                data-testid="filters-active-count"
              >
                {activeCount}
              </span>
            )}
          </Button>
        </div>
        {panelOpen && (
          <div
            id="filter-panel"
            data-testid="filter-panel"
            className="mt-2 grid grid-cols-2 gap-2 rounded-md border border-border bg-card p-2"
          >
            <div className="col-span-2 flex items-center gap-2">
              <span className="text-[11px] font-medium uppercase tracking-wider text-muted-foreground">State</span>
              {stateSelect}
              {clearButton}
            </div>
            {labelInput}
            {imageInput}
            <div className="col-span-2 flex items-center gap-2">
              <span className="text-[11px] font-medium uppercase tracking-wider text-muted-foreground">Sort</span>
              {sortFieldSelect}
              {sortDirectionSelect}
            </div>
          </div>
        )}
      </div>
    );
  }

  // Desktop/tablet: one line (C1).
  return (
    <div className="px-3 py-2 border-b bg-muted/20" data-testid="filter-toolbar">
      <div className="flex flex-nowrap items-center gap-1.5">
        {searchInput}
        {stateSelect}
        {labelInput}
        {imageInput}
        {clearButton}
        <span className="h-4 w-px bg-border mx-0.5 shrink-0" aria-hidden="true" />
        {sortFieldSelect}
        {sortDirectionSelect}
      </div>
    </div>
  );
}
