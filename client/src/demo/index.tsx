// client/src/demo/index.tsx
// The demo entry. main.tsx loads this chunk instead of App when the address
// is /demo or below it, so the app's start-up checks, the health poll and
// Firebase never run in the demo. The demo is decided once, at page load,
// from the address; links into and out of it are full page loads.

import { lazy, Suspense } from "react";
import { createRoot } from "react-dom/client";
import { QueryClientProvider, onlineManager } from "@tanstack/react-query";
import { Router, Switch, Route, useLocation } from "wouter";
import { useEffect } from "react";
import { Toaster } from "@/components/ui/toaster";
import { TooltipProvider } from "@/components/ui/tooltip";
import { ThemeProvider } from "@/components/theme-provider";
import { Skeleton } from "@/components/ui/skeleton";
import { AuthContext, type AuthContextValue } from "@/components/AuthGate";
import { ErrorBoundary } from "@/ErrorBoundary";
import { queryClient } from "@/lib/queryClient";
import { apiFetchRaw, installDemo } from "@/lib/transport";
import { setStoragePrefix } from "@/lib/storageKeys";
import { applyRouteSeo } from "@/lib/seo";
import DemoShell from "./DemoShell";
import { createDemoTransport, demoAnswerStats } from "./transport";
import { demoStreamStats } from "./streams";
import { createWorld, DEMO_SEED, DEMO_USER_EMAIL } from "./fleet";
import type { DemoWorld } from "./types";

const Dashboard = lazy(() => import("@/pages/Dashboard"));
const AlertsPage = lazy(() => import("@/pages/Alerts"));
const SystemPage = lazy(() => import("@/pages/System"));
const HostLogs = lazy(() => import("@/pages/HostLogs"));
const NotFound = lazy(() => import("@/pages/not-found"));

/** The made-up signed-in user of the demo tab. */
const demoAuth: AuthContextValue = {
  user: { id: "u1", email: DEMO_USER_EMAIL, role: "ADMIN", authMethod: "password" },
  loading: false,
  refresh: async () => {},
  logout: async () => {},
};

/** Keeps the canonical link at https://containeryard.org/demo inside the demo. */
function DemoSeo() {
  const [location] = useLocation();
  useEffect(() => {
    applyRouteSeo(document, { origin: window.location.origin, pathname: window.location.pathname });
  }, [location]);
  return null;
}

function DemoPage({ children }: { children: React.ReactNode }) {
  return <DemoShell>{children}</DemoShell>;
}

function DemoHostLogs({ params }: { params: { hostId: string } }) {
  return (
    <DemoPage>
      <HostLogs hostId={params.hostId} />
    </DemoPage>
  );
}

function DemoRouter() {
  return (
    <Suspense
      fallback={
        <div className="min-h-screen bg-background flex items-center justify-center p-6">
          <div className="space-y-4 w-full max-w-md">
            <Skeleton className="h-12 w-[250px] mx-auto" />
            <Skeleton className="h-4 w-[300px] mx-auto" />
            <Skeleton className="h-4 w-[200px] mx-auto" />
          </div>
        </div>
      }
    >
      <DemoSeo />
      <Router base="/demo">
        <Switch>
          <Route path="/">
            <DemoPage>
              <Dashboard />
            </DemoPage>
          </Route>
          <Route path="/dashboard">
            <DemoPage>
              <Dashboard />
            </DemoPage>
          </Route>
          <Route path="/alerts">
            <DemoPage>
              <AlertsPage />
            </DemoPage>
          </Route>
          <Route path="/system">
            <DemoPage>
              <SystemPage />
            </DemoPage>
          </Route>
          <Route path="/hosts/:hostId/logs" component={DemoHostLogs} />
          <Route>
            <DemoPage>
              <NotFound />
            </DemoPage>
          </Route>
        </Switch>
      </Router>
    </Suspense>
  );
}

function DemoApp() {
  return (
    <ThemeProvider>
      <QueryClientProvider client={queryClient}>
        <TooltipProvider>
          <Toaster />
          <AuthContext.Provider value={demoAuth}>
            <DemoRouter />
          </AuthContext.Provider>
        </TooltipProvider>
      </QueryClientProvider>
    </ThemeProvider>
  );
}

/**
 * Mount the demo into the root element. Called once per page load, before the
 * first render: installDemo plugs the world into the transport (and throws if
 * a demo is already installed) and the storage prefix keeps the demo off the
 * real app's keys.
 */
export function mountDemo(root: HTMLElement, world?: DemoWorld): void {
  const demoWorld = world ?? createWorld(DEMO_SEED, Date.now());
  installDemo(createDemoTransport({ world: demoWorld, now: () => Date.now() }));
  setStoragePrefix("cy.demo.");
  // The demo has no server behind it: when the browser (or the machine) goes
  // offline after the page has loaded, the demo goes on, so the query layer
  // must not follow the browser's online state.
  onlineManager.setEventListener(() => () => {});
  onlineManager.setOnline(true);
  // Read by the E2E stream-limit and contract tests.
  (window as unknown as { __cyDemoStats?: unknown }).__cyDemoStats = { streams: demoStreamStats, answers: demoAnswerStats };
  // Answer an API address through the demo transport (never the network), so
  // tests can compare the demo's answers with the real API field by field.
  (window as unknown as { __cyDemoFetch?: unknown }).__cyDemoFetch = async (url: string) => {
    const res = await apiFetchRaw(url);
    const text = await res.text();
    let json: unknown = text;
    try {
      json = JSON.parse(text);
    } catch {
      /* not JSON: keep the raw text */
    }
    return { status: res.status, json };
  };
  createRoot(root).render(
    <ErrorBoundary>
      <DemoApp />
    </ErrorBoundary>
  );
}
