// client/src/demo/Banner.tsx
// The demo banner: one line at 1440 px, at most two at 390 px, built from the
// existing tokens, covering nothing. The links that leave the demo (Install,
// Sign in) are plain anchors, so the page loads again.

import { FlaskConical } from "lucide-react";

export function DemoBanner() {
  return (
    <div
      data-testid="demo-banner"
      className="border-b border-border/80 bg-muted/50 px-3 py-1.5 sm:px-6"
    >
      <p className="mx-auto max-w-container text-center text-xs leading-5 text-muted-foreground">
        <FlaskConical className="mr-1 inline h-3.5 w-3.5 text-primary" aria-hidden="true" />
        Demo with made-up data. Changes stay in this tab and reset on reload.{" "}
        <a
          href="https://github.com/hexawulf/ContainerYard#readme"
          className="font-medium text-primary underline-offset-2 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring rounded-sm"
        >
          Install
        </a>
        <span aria-hidden="true"> · </span>
        <a
          href="/login"
          className="font-medium text-primary underline-offset-2 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring rounded-sm"
        >
          Sign in
        </a>
      </p>
    </div>
  );
}
