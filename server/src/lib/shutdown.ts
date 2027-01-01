import { withTimeout } from "./withTimeout";
import { log } from "../../vite";

const ALERTS_MS = 3_000;
const METRICS_MS = 10_000;

/**
 * What the app still does when it is told to stop. Alerts go first: they are
 * few and somebody waits for them. Metrics of many containers can take long on
 * a slow disk, so they get a limit. Both fit in the 20 seconds that the
 * Compose file gives.
 */
export async function saveBeforeExit(
  work: { alerts(limitMs: number): Promise<void>; metrics(): Promise<void> },
  { alertsMs = ALERTS_MS, metricsMs = METRICS_MS } = {},
): Promise<void> {
  await work
    .alerts(alertsMs)
    .catch((error) => log("Failed to send the waiting alerts during shutdown", "error", error));
  await withTimeout(work.metrics(), metricsMs, "Saving the metrics took too long").catch((error) =>
    log("Failed to flush metrics during shutdown", "error", error),
  );
}
