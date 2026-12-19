import React from "react";
import { Link } from "wouter";
import Logo from "./Logo";
import { APP_VERSION } from "@/lib/buildInfo";

const Footer: React.FC = () => {
  return (
    <footer className="border-t border-border/80 bg-card/40">
      <div className="mx-auto flex max-w-container flex-col items-center justify-between gap-2 px-4 py-3 sm:px-6 sm:py-5 md:h-14 md:flex-row md:py-0">
        <div className="flex items-center gap-2.5 text-center md:text-left">
          <span className="hidden sm:inline"><Logo size="xs" /></span>
          <p className="text-xs text-muted-foreground sm:text-sm">
            © 2026 ContainerYard ·{" "}
            <span className="font-mono text-xs">v{APP_VERSION}</span> ·
            Self-hosted Docker observability
          </p>
        </div>
        <div className="flex items-center gap-5">
          <Link
            href="/styleguide"
            className="inline-flex min-h-6 items-center text-xs font-medium text-muted-foreground transition-colors hover:text-foreground sm:text-sm"
          >
            Style Guide
          </Link>
        </div>
      </div>
    </footer>
  );
};

export default Footer;
