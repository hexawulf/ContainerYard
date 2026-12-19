// client/src/demo/DemoShell.tsx
// The chrome of the demo pages: the banner, a header without password change,
// user management and log-out (none of them exist in a demo), and the shared
// footer with plain links. Feature components are untouched; they get their
// demo user through the AuthContext the demo provides.

import React from "react";
import { Bell, LayoutDashboard } from "lucide-react";
import { Link, useLocation } from "wouter";
import Logo from "@/components/Logo";
import { ThemeToggle } from "@/components/theme-toggle";
import { Button } from "@/components/ui/button";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { AboutModal } from "@/components/header/AboutModal";
import { ApiStatusBanner } from "@/components/ApiStatusBanner";
import Footer from "@/components/Footer";
import { DemoBanner } from "./Banner";

function DemoNavbar() {
  const [location] = useLocation();
  // With the router base "/demo" the location still carries the base.
  const path = location.startsWith("/demo") ? location.slice("/demo".length) || "/" : location;
  const isDashboard = path === "/" || path === "/dashboard";
  const isAlerts = path === "/alerts";

  return (
    <header className="sticky top-0 z-50 w-full border-b border-border/80 bg-background/85 backdrop-blur-md supports-[backdrop-filter]:bg-background/75">
      <div className="mx-auto flex h-14 max-w-container items-center justify-between gap-2 px-3 sm:px-6">
        <Link
          href="/"
          aria-label="ContainerYard demo home"
          className="flex shrink-0 items-center gap-2.5 rounded-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <Logo size="sm" />
          <span className="hidden text-sm font-semibold tracking-tight text-foreground sm:inline">
            ContainerYard
          </span>
        </Link>

        <div data-testid="navbar-actions" className="flex items-center gap-1.5 sm:gap-2">
          {!isAlerts && (
            <Tooltip>
              <TooltipTrigger asChild>
                <Button asChild size="sm" variant="ghost" className="h-9 w-9 shrink-0 px-0 sm:w-auto sm:px-3">
                  <Link href="/alerts" aria-label="Open Alerts" data-testid="button-open-alerts">
                    <Bell className="h-4 w-4 sm:mr-1.5" aria-hidden="true" />
                    <span className="hidden sm:inline">Alerts</span>
                  </Link>
                </Button>
              </TooltipTrigger>
              <TooltipContent className="sm:hidden">Alerts</TooltipContent>
            </Tooltip>
          )}
          {!isDashboard && (
            <Tooltip>
              <TooltipTrigger asChild>
                <Button asChild size="sm" className="h-9 w-9 shrink-0 px-0 sm:w-auto sm:px-3">
                  <Link href="/dashboard" aria-label="Open Dashboard" data-testid="button-open-dashboard">
                    <LayoutDashboard className="h-4 w-4 sm:mr-1.5" aria-hidden="true" />
                    <span className="hidden sm:inline">Open Dashboard</span>
                  </Link>
                </Button>
              </TooltipTrigger>
              <TooltipContent className="sm:hidden">Open Dashboard</TooltipContent>
            </Tooltip>
          )}

          <AboutModal />
          <ThemeToggle />
        </div>
      </div>
    </header>
  );
}

interface DemoShellProps {
  children: React.ReactNode;
}

const DemoShell: React.FC<DemoShellProps> = ({ children }) => {
  return (
    <div className="flex flex-col min-h-screen">
      <ApiStatusBanner />
      <DemoNavbar />
      <DemoBanner />
      <main id="main-content" tabIndex={-1} className="flex-grow outline-none">{children}</main>
      <Footer plainLinks />
    </div>
  );
};

export default DemoShell;
