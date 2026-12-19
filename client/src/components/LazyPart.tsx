import { Component, Suspense, lazy, useMemo, useState, type ComponentType, type ReactNode } from "react";
import { Button } from "@/components/ui/button";

/**
 * C5 (7.0 dashboard): a failed lazy chunk must never blank the page. Each lazy
 * part gets its own boundary with its own error state and a "Try again"
 * button. Retry creates a FRESH React.lazy component, so the dynamic import
 * is attempted again (React.lazy caches a rejection forever otherwise).
 *
 * `load` must be a stable module-level function (see dashboardLazy.ts):
 * an inline arrow would create a new lazy component on every render.
 *
 * The chunk-block E2E test (e2e/dashboard-layout.spec.ts) aborts the chunk
 * request, proves the abort took effect, and asserts the rest of the page
 * still renders plus this error state appears.
 */

interface BoundaryState {
  failed: boolean;
}

class ChunkErrorBoundary extends Component<
  { children: ReactNode; onRetry: () => void; label: string },
  BoundaryState
> {
  state: BoundaryState = { failed: false };

  static getDerivedStateFromError(): BoundaryState {
    return { failed: true };
  }

  render() {
    if (this.state.failed) {
      return (
        <div
          role="alert"
          data-testid="lazy-part-error"
          className="flex flex-col items-center gap-2 rounded-md border border-destructive/40 bg-card p-4 text-center"
        >
          <p className="text-sm text-muted-foreground">{this.props.label} failed to load.</p>
          <Button
            variant="outline"
            size="sm"
            onClick={() => {
              this.setState({ failed: false });
              this.props.onRetry();
            }}
          >
            Try again
          </Button>
        </div>
      );
    }
    return this.props.children;
  }
}

interface LazyPartProps<P extends object> {
  /** Stable module-level dynamic import factory. */
  load: () => Promise<{ default: ComponentType<P> }>;
  /** Human label for the error state, e.g. "The container list". */
  label: string;
  fallback?: ReactNode;
  props: P;
}

export function LazyPart<P extends object>({ load, label, fallback, props }: LazyPartProps<P>) {
  const [attempt, setAttempt] = useState(0);
  // A fresh lazy component per attempt: a rejected import is retried on "Try again".
  // eslint-disable-next-line react-hooks/exhaustive-deps -- "attempt" is intentionally a dependency: it forces a fresh lazy() so the failed import is retried.
  const Comp = useMemo(() => lazy(load), [attempt, load]);
  return (
    <ChunkErrorBoundary key={attempt} label={label} onRetry={() => setAttempt((a) => a + 1)}>
      <Suspense fallback={fallback ?? <div className="p-4 text-sm text-muted-foreground">Loading…</div>}>
        <Comp {...props} />
      </Suspense>
    </ChunkErrorBoundary>
  );
}
