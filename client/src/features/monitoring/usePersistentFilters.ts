import { useEffect, useState } from "react";
import type { ContainerFilterState, ContainerSortState } from "@/features/monitoring/dashboardFilters";

const FILTERS_STORAGE_KEY = "cy.containerFilters";
const SORT_STORAGE_KEY = "cy.containerSort";

/**
 * Filter and sort state for the container list, persisted to localStorage so
 * a reload keeps the operator's view. Corrupt or unavailable storage falls
 * back to the defaults.
 */
export function usePersistentFilters() {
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

  return { filters, setFilters, sort, setSort };
}
