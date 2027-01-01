import { errorMessage } from "@/lib/errors";
import { Switch, Route, useLocation } from "wouter";
import { queryClient } from "./lib/queryClient";
import { QueryClientProvider } from "@tanstack/react-query";
import { Toaster } from "@/components/ui/toaster";
import { TooltipProvider } from "@/components/ui/tooltip";
import { ThemeProvider } from "@/components/theme-provider";
import { useEffect, useState, lazy, Suspense, type ComponentType } from "react";
import { AuthProvider, AuthGate } from "@/components/AuthGate";
import Layout from "@/components/Layout";
import { checkApiHealthSafe, bootstrapRuntimeConfig } from "@/lib/authBootstrap";
import { Skeleton } from "@/components/ui/skeleton";
import { applyRouteSeo } from "@/lib/seo";
import { loadWithRetry } from "@/lib/loadWithRetry";

/** A page chunk: one dropped request is tried again and does not take the app down. */
const lazyPage = <P,>(load: () => Promise<{ default: ComponentType<P> }>) => lazy(() => loadWithRetry(load));

const Dashboard = lazyPage(() => import("@/pages/Dashboard"));
const Login = lazyPage(() => import("@/pages/Login"));
const NotFound = lazyPage(() => import("@/pages/not-found"));
const HostLogs = lazyPage(() => import("@/pages/HostLogs"));
const LandingPage = lazyPage(() => import("@/pages/Landing"));
const StyleGuidePage = lazyPage(() => import("@/pages/StyleGuide"));
const AlertsPage = lazyPage(() => import("@/pages/Alerts"));
const SystemPage = lazyPage(() => import("@/pages/System"));

function ProtectedDashboard() {
  return (
    <AuthGate>
      <Layout>
        <Dashboard />
      </Layout>
    </AuthGate>
  );
}

function ProtectedAlerts() {
  return (
    <AuthGate>
      <Layout>
        <AlertsPage />
      </Layout>
    </AuthGate>
  );
}

function ProtectedSystem() {
  return (
    <AuthGate>
      <Layout>
        <SystemPage />
      </Layout>
    </AuthGate>
  );
}

function ProtectedHostLogs({ params }: { params: { hostId: string } }) {
  return (
    <AuthGate>
      <Layout>
        <HostLogs hostId={params.hostId} />
      </Layout>
    </AuthGate>
  );
}

/** Keeps <link rel="canonical"> and the robots meta in sync with the current route. */
function RouteSeo() {
  const [location] = useLocation();
  useEffect(() => {
    applyRouteSeo(document, window.location.pathname);
  }, [location]);
  return null;
}

function Router() {

  return (
    <Suspense fallback={
      <div className="min-h-screen bg-background flex items-center justify-center p-6">
        <div className="space-y-4 w-full max-w-md">
          <Skeleton className="h-12 w-[250px] mx-auto" />
          <Skeleton className="h-4 w-[300px] mx-auto" />
          <Skeleton className="h-4 w-[200px] mx-auto" />
        </div>
      </div>
    }>
      <RouteSeo />
      <Switch>
        <Route path="/">
          <Layout>
            <LandingPage />
          </Layout>
        </Route>
        <Route path="/login">
          <Layout>
            <Login />
          </Layout>
        </Route>
        <Route path="/dashboard" component={ProtectedDashboard} />
        <Route path="/alerts" component={ProtectedAlerts} />
        <Route path="/system" component={ProtectedSystem} />
        <Route path="/hosts/:hostId/logs" component={ProtectedHostLogs} />
        <Route path="/styleguide" component={StyleGuidePage} />
        <Route>
          <Layout>
            <NotFound />
          </Layout>
        </Route>
      </Switch>
    </Suspense>
  );
}

function App() {
  const [bootError, setBootError] = useState<string | null>(null);
  const [bootChecking, setBootChecking] = useState(true);

  useEffect(() => {
    // Bootstrap runtime config and perform health check in parallel
    (async () => {
      try {
        const [, healthy] = await Promise.all([
          bootstrapRuntimeConfig(),
          checkApiHealthSafe(),
        ]);

        if (!healthy) {
          setBootError("API health check failed - server may be offline");
        }
      } catch (e: unknown) {
        // Catch any unexpected errors during bootstrap
        const message = errorMessage(e) ?? "Unknown boot error";
        setBootError(message);
        console.error("[ContainerYard] Boot health check failed", e);
      } finally {
        // Always complete boot check, even if it failed
        setBootChecking(false);
      }
    })();
  }, []);

  return (
    <ThemeProvider>
      <QueryClientProvider client={queryClient}>
          <TooltipProvider>
            <Toaster />
            {bootError ? (
              <div className="min-h-screen bg-background flex items-center justify-center p-6">
                <div className="max-w-md w-full space-y-4 text-center">
                  <div className="text-destructive text-5xl mb-4">⚠️</div>
                  <h1 className="text-2xl font-semibold text-foreground">Startup Error</h1>
                  <p className="text-muted-foreground">{bootError}</p>
                  <p className="text-sm text-muted-foreground/75">
                    Check server logs and verify <code className="px-1 py-0.5 bg-muted rounded">/api/health</code> is accessible.
                  </p>
                  <button
                    onClick={() => window.location.reload()}
                    className="mt-4 px-4 py-2 bg-primary text-primary-foreground rounded-md hover:bg-primary/90"
                  >
                    Retry
                  </button>
                </div>
              </div>
            ) : bootChecking ? (
              <div className="min-h-screen bg-background flex items-center justify-center p-6">
                <div className="space-y-4 w-full max-w-md">
                  <Skeleton className="h-12 w-[250px] mx-auto" />
                  <Skeleton className="h-4 w-[300px] mx-auto" />
                  <Skeleton className="h-4 w-[200px] mx-auto" />
                </div>
              </div>
            ) : (
              <AuthProvider>
                <Router />
              </AuthProvider>
            )}
          </TooltipProvider>
        </QueryClientProvider>
    </ThemeProvider>
  );
}

export default App;
