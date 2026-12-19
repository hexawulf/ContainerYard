import { Component, type ErrorInfo, type ReactNode } from "react";
import { Button } from "@/components/ui/button";

interface DashboardErrorBoundaryState {
  hasError: boolean;
  error?: Error;
}

interface DashboardErrorBoundaryProps {
  children: ReactNode;
  fallback?: ReactNode;
}

/** Error boundary for the dashboard: a render error shows a refresh card. */
export class DashboardErrorBoundary extends Component<
  DashboardErrorBoundaryProps,
  DashboardErrorBoundaryState
> {
  constructor(props: DashboardErrorBoundaryProps) {
    super(props);
    this.state = { hasError: false };
  }

  static getDerivedStateFromError(error: Error): DashboardErrorBoundaryState {
    return { hasError: true, error };
  }

  componentDidCatch(error: Error, errorInfo: ErrorInfo) {
    console.error("[DashboardErrorBoundary] Caught error:", error);
    console.error("[DashboardErrorBoundary] Component stack:", errorInfo.componentStack);
  }

  render() {
    if (this.state.hasError) {
      if (this.props.fallback) {
        return this.props.fallback;
      }
      return (
        <div className="p-6 border border-destructive/50 bg-destructive/10 rounded-lg">
          <h3 className="text-lg font-semibold text-destructive mb-2">Dashboard Error</h3>
          <p className="text-sm text-muted-foreground mb-4">
            Something went wrong while rendering the dashboard. Please refresh the page.
          </p>
          <details className="text-xs text-muted-foreground">
            <summary>Error details</summary>
            <pre className="mt-2 p-2 bg-muted rounded overflow-auto">
              {this.state.error?.message}
            </pre>
          </details>
          <Button
            onClick={() => window.location.reload()}
            className="mt-4"
            variant="outline"
          >
            Refresh Page
          </Button>
        </div>
      );
    }

    return this.props.children;
  }
}
