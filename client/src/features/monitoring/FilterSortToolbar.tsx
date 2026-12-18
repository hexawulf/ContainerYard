import type { Dispatch, RefObject, SetStateAction } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Search, X } from "lucide-react";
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

/** Filter and sort toolbar above the container table. */
export function FilterSortToolbar({
  filters,
  setFilters,
  sort,
  setSort,
  nameSearchInputRef,
}: FilterSortToolbarProps) {
  return (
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
  );
}
