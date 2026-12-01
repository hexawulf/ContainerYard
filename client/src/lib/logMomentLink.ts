export interface LogMomentParams {
  hostId: string | null;
  containerId: string;
  timestamp: string;
  filters: string | null;
}

export function buildLogMomentUrl(
  baseHref: string,
  params: {
    hostId?: string | null;
    containerId: string;
    timestamp: string;
    filters?: string | null;
  },
): string {
  const url = new URL(baseHref);
  url.search = "";
  if (params.hostId) {
    url.searchParams.set("host", params.hostId);
  }
  url.searchParams.set("container", params.containerId);
  url.searchParams.set("timestamp", params.timestamp);
  if (params.filters) {
    url.searchParams.set("filters", params.filters);
  }
  return url.toString();
}

export function parseLogMomentParams(search: string): LogMomentParams | null {
  if (!search) return null;
  const params = new URLSearchParams(search);
  const containerId = params.get("container")?.trim();
  const timestamp = params.get("timestamp")?.trim();
  if (!containerId || !timestamp) return null;

  const hostId = params.get("host")?.trim() || null;
  const filters = params.get("filters")?.trim() || null;
  return { hostId, containerId, timestamp, filters };
}
