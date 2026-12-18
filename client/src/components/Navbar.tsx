import React, { lazy, Suspense } from "react";
import { LayoutDashboard } from "lucide-react";
import { Link, useLocation } from "wouter";
import Logo from "./Logo";
import { useAuth } from "./AuthGate";
import { ThemeToggle } from "./theme-toggle";
import { Button } from "./ui/button";
import { Tooltip, TooltipContent, TooltipTrigger } from "./ui/tooltip";
// Header modals are lazy: they are opened rarely, and their chunks (the user
// administration dialog especially) stay out of the initial bundle.
const AboutModal = lazy(() =>
  import("./header/AboutModal").then((m) => ({ default: m.AboutModal })),
);
const ChangePasswordModal = lazy(() =>
  import("./header/ChangePasswordModal").then((m) => ({ default: m.ChangePasswordModal })),
);
const UsersModal = lazy(() =>
  import("./header/UsersModal").then((m) => ({ default: m.UsersModal })),
);
import { LogoutButton } from "./header/LogoutButton";

const Navbar: React.FC = () => {
  const { user } = useAuth();
  const [location] = useLocation();
  const homeHref = user ? "/dashboard" : "/";
  const isDashboard = location === "/dashboard";

  return (
    <header className="sticky top-0 z-50 w-full border-b border-border/80 bg-background/85 backdrop-blur-md supports-[backdrop-filter]:bg-background/75">
      <div className="mx-auto flex h-14 max-w-container items-center justify-between gap-2 px-3 sm:px-6">
        <Link
          href={homeHref}
          aria-label="ContainerYard home"
          className="flex shrink-0 items-center gap-2.5 rounded-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <Logo size="sm" />
          <span className="hidden text-sm font-semibold tracking-tight text-foreground sm:inline">
            ContainerYard
          </span>
        </Link>

        <div
          data-testid="navbar-actions"
          className="flex items-center gap-1.5 sm:gap-2"
        >
          {!isDashboard && (
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  asChild
                  size="sm"
                  className="h-9 w-9 shrink-0 px-0 sm:w-auto sm:px-3"
                >
                  <Link
                    href="/dashboard"
                    aria-label="Open Dashboard"
                    data-testid="button-open-dashboard"
                  >
                    <LayoutDashboard
                      className="h-4 w-4 sm:mr-1.5"
                      aria-hidden="true"
                    />
                    <span className="hidden sm:inline">Open Dashboard</span>
                  </Link>
                </Button>
              </TooltipTrigger>
              <TooltipContent className="sm:hidden">
                Open Dashboard
              </TooltipContent>
            </Tooltip>
          )}

          <Suspense fallback={null}>
            <AboutModal />
          </Suspense>
          <ThemeToggle />

          {user && (
            <Suspense fallback={null}>
              <ChangePasswordModal />
            </Suspense>
          )}
          {user?.role === "ADMIN" && (
            <Suspense fallback={null}>
              <UsersModal />
            </Suspense>
          )}
          {user && <LogoutButton />}
        </div>
      </div>
    </header>
  );
};

export default Navbar;
