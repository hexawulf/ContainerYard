/**
 * Thin compatibility wrapper for local host log helpers.
 * The provider implementation lives in `services/hostLogs/localProvider.ts`.
 */
export {
  LOCAL_HOST_ID,
  newestPm2Log,
  newestPm2LogAsync,
  resolveHostLogs,
  resolveHostLogsAsync,
  isReadableAsync,
} from "../services/hostLogs/localProvider";
