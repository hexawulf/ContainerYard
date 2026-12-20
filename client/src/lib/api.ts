// client/src/lib/api.ts
// The network door lives in ./transport (the only fetch/EventSource in the
// client, and the place a demo is plugged in). This module keeps the old
// import paths working: API_BASE, ApiError and apiFetch are transport's.

export { API_BASE, ApiError, apiFetch, apiFetchRaw, openEventStream, openOrDownloadApiUrl } from "./transport";
