import React from "react";
import Layout from "@/components/Layout";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { StatusPill } from "@/components/StatusPill";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import Logo from "@/components/Logo";
import { useTheme } from "@/components/theme-provider";

/**
 * /styleguide shows the design system AS BUILT (7.0, direction B): the real
 * tokens, buttons, status pills, cards, the table pattern and the empty /
 * loading / error states the app uses. The two 7.0 proposal mockups that
 * lived here during the design phase are gone; the approved look they led to
 * is what the app renders today. Every sample on this page is synthetic.
 */

const TOKEN_SWATCHES = [
  { name: "background", className: "bg-background text-foreground border" },
  { name: "card", className: "bg-card text-card-foreground border" },
  { name: "muted", className: "bg-muted text-muted-foreground border" },
  { name: "primary", className: "bg-primary text-primary-foreground" },
  { name: "secondary", className: "bg-secondary text-secondary-foreground" },
  { name: "destructive", className: "bg-destructive text-destructive-foreground" },
];

const STATUS_TOKENS = [
  { name: "status-running", className: "bg-status-running" },
  { name: "status-warning", className: "bg-status-warning" },
  { name: "status-danger", className: "bg-status-danger" },
  { name: "status-info", className: "bg-status-info" },
];

const StyleGuidePage: React.FC = () => {
  const { resolvedTheme, setTheme, toggleTheme } = useTheme();

  return (
    <Layout>
      <title>Style Guide - ContainerYard</title>
      <div className="mx-auto max-w-container px-4 py-10 sm:px-6 space-y-12">
        <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between border-b pb-6">
          <div>
            <h1 className="text-display">Style Guide</h1>
            <p className="text-muted-foreground mt-1 text-sm">
              The ContainerYard design system as built: tokens, buttons, status pills, cards, the table pattern and the
              empty, loading and error states. Use the theme buttons to see every sample in light and dark; light stays
              the default.
            </p>
          </div>
          <div className="flex items-center gap-2">
            <Badge variant="outline" className="font-mono text-xs">
              Active: {resolvedTheme}
            </Badge>
            <Button
              size="sm"
              variant={resolvedTheme === "light" ? "default" : "outline"}
              onClick={() => setTheme("light")}
            >
              Light
            </Button>
            <Button
              size="sm"
              variant={resolvedTheme === "dark" ? "default" : "outline"}
              onClick={() => setTheme("dark")}
            >
              Dark
            </Button>
            <Button size="sm" variant="secondary" onClick={toggleTheme}>
              Toggle
            </Button>
          </div>
        </div>

        {/* Semantic Color Swatches */}
        <section className="space-y-4">
          <h2 className="text-heading">Semantic Tokens</h2>
          <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-6">
            {TOKEN_SWATCHES.map((swatch) => (
              <div key={swatch.name} className={`rounded-lg p-4 text-xs font-mono font-medium ${swatch.className}`}>
                --{swatch.name}
              </div>
            ))}
          </div>
          <div className="grid grid-cols-2 gap-4 sm:grid-cols-4">
            {STATUS_TOKENS.map((swatch) => (
              <div
                key={swatch.name}
                className="flex items-center gap-2 rounded-lg border border-border/80 p-3 text-xs font-mono"
              >
                <span className={`h-3 w-3 rounded-full ${swatch.className}`} aria-hidden="true" />
                --{swatch.name}
              </div>
            ))}
          </div>
        </section>

        {/* Status pills and log severity colours, as the app renders them */}
        <section className="space-y-4">
          <h2 className="text-heading">Status Pills &amp; Log Levels</h2>
          <p className="text-sm text-muted-foreground max-w-3xl">
            Container and stack states render as outline pills — a dot plus the word in the status colour, no tint fill.
            Log severity uses the --log-* text colours.
          </p>
          <div className="flex flex-wrap gap-3 items-center">
            <StatusPill tone="running" label="running" />
            <StatusPill tone="running" label="healthy" />
            <StatusPill tone="warning" label="restarting" />
            <StatusPill tone="danger" label="unhealthy" />
            <StatusPill tone="info" label="paused" />
            <StatusPill tone="neutral" label="exited" />
            <span className="font-mono text-xs font-semibold log-info">INFO</span>
            <span className="font-mono text-xs font-semibold log-warn">WARN</span>
            <span className="font-mono text-xs font-semibold log-error">ERROR</span>
            <span className="font-mono text-xs font-semibold log-debug">DEBUG</span>
            <span className="font-mono text-xs font-semibold log-fatal">FATAL</span>
          </div>
        </section>

        {/* Typography */}
        <section className="space-y-4">
          <h2 className="text-heading">Typography</h2>
          <Card>
            <CardContent className="p-6 space-y-4">
              <p className="text-display">Display: The quick brown fox jumps over the lazy dog.</p>
              <p className="text-heading">Heading: The quick brown fox jumps over the lazy dog.</p>
              <p className="text-body">Body: The quick brown fox jumps over the lazy dog.</p>
              <p className="text-small text-muted-foreground">Small: The quick brown fox jumps over the lazy dog.</p>
              <p className="text-code font-mono">Code: The quick brown fox jumps over the lazy dog.</p>
            </CardContent>
          </Card>
        </section>

        {/* Buttons */}
        <section className="space-y-4">
          <h2 className="text-heading">Buttons</h2>
          <div className="flex flex-wrap gap-3 items-center">
            <Button>Primary</Button>
            <Button variant="secondary">Secondary</Button>
            <Button variant="destructive">Destructive</Button>
            <Button variant="outline">Outline</Button>
            <Button variant="ghost">Ghost</Button>
            <Button size="sm" variant="outline">
              Small outline
            </Button>
            <Button size="sm" disabled>
              Disabled
            </Button>
          </div>
        </section>

        {/* Cards, with the header padding the app uses */}
        <section className="space-y-4">
          <h2 className="text-heading">Cards</h2>
          <div className="grid grid-cols-1 gap-6 md:grid-cols-2 lg:grid-cols-3">
            <Card className="overflow-hidden">
              <CardHeader className="space-y-2 pb-2 pt-3 sm:space-y-2.5 sm:pb-3 sm:pt-4">
                <CardTitle className="text-lg">Card title</CardTitle>
                <CardDescription>One clear number per card</CardDescription>
              </CardHeader>
              <CardContent>
                <p className="text-2xl font-semibold tracking-tight">8 of 23</p>
                <p className="mt-0.5 text-sm text-muted-foreground">containers running</p>
              </CardContent>
            </Card>
            <Card className="overflow-hidden">
              <CardHeader className="space-y-2 pb-2 pt-3 sm:space-y-2.5 sm:pb-3 sm:pt-4">
                <CardTitle className="text-base">Compact card</CardTitle>
              </CardHeader>
              <CardContent className="text-sm text-muted-foreground">
                Calm surfaces, crisp 1px borders, WCAG AA contrast in both themes.
              </CardContent>
            </Card>
          </div>
        </section>

        {/* The table pattern of the container list */}
        <section className="space-y-4">
          <h2 className="text-heading">Table</h2>
          <Card className="overflow-hidden">
            <Table className="w-full table-fixed">
              <TableHeader>
                <TableRow className="hover:bg-transparent">
                  <TableHead className="px-3 h-9">Name</TableHead>
                  <TableHead className="px-2 h-9 w-[120px]">Status</TableHead>
                  <TableHead className="px-3 h-9 w-[96px] text-right">Actions</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                <TableRow className="h-14 border-l-2 border-l-transparent">
                  <TableCell className="px-2 py-1 sm:px-3">
                    <div className="font-medium text-sm leading-5 truncate">api-gateway</div>
                    <div className="text-xs leading-4 text-muted-foreground truncate">example/api:1.4</div>
                  </TableCell>
                  <TableCell className="px-1 py-1 sm:px-2">
                    <StatusPill tone="running" label="running" />
                  </TableCell>
                  <TableCell className="px-2 py-1 sm:px-3 text-right text-xs text-muted-foreground">···</TableCell>
                </TableRow>
                <TableRow className="h-14 border-l-2 border-l-primary bg-primary/5 dark:bg-primary/10">
                  <TableCell className="px-2 py-1 sm:px-3">
                    <div className="font-medium text-sm leading-5 truncate">worker-queue</div>
                    <div className="text-xs leading-4 text-muted-foreground truncate">example/worker:2.1</div>
                  </TableCell>
                  <TableCell className="px-1 py-1 sm:px-2">
                    <StatusPill tone="warning" label="restarting" />
                  </TableCell>
                  <TableCell className="px-2 py-1 sm:px-3 text-right text-xs text-muted-foreground">···</TableCell>
                </TableRow>
              </TableBody>
            </Table>
          </Card>
          <p className="text-sm text-muted-foreground max-w-3xl">
            Rows keep a fixed height so the list scroll window is an exact multiple of it; the selected row keeps the
            same text x position as every other row.
          </p>
        </section>

        {/* Empty, loading and error states, as the app renders them */}
        <section className="space-y-4">
          <h2 className="text-heading">States</h2>
          <div className="grid grid-cols-1 gap-6 md:grid-cols-3">
            <Card className="overflow-hidden">
              <CardHeader className="space-y-2 pb-2 pt-3 sm:space-y-2.5 sm:pb-3 sm:pt-4">
                <CardTitle className="text-base">Empty</CardTitle>
              </CardHeader>
              <CardContent>
                <p className="text-sm text-muted-foreground">No containers match the current filters.</p>
                <p className="mt-2 text-xs text-muted-foreground">
                  An empty state says why it is empty and what to do next.
                </p>
              </CardContent>
            </Card>
            <Card className="overflow-hidden">
              <CardHeader className="space-y-2 pb-2 pt-3 sm:space-y-2.5 sm:pb-3 sm:pt-4">
                <CardTitle className="text-base">Loading</CardTitle>
              </CardHeader>
              <CardContent className="space-y-2">
                <Skeleton className="h-4 w-3/4" />
                <Skeleton className="h-4 w-1/2" />
                <Skeleton className="h-4 w-2/3" />
              </CardContent>
            </Card>
            <Card className="overflow-hidden">
              <CardHeader className="space-y-2 pb-2 pt-3 sm:space-y-2.5 sm:pb-3 sm:pt-4">
                <CardTitle className="text-base">Error</CardTitle>
              </CardHeader>
              <CardContent className="space-y-3">
                <p className="text-sm text-muted-foreground">
                  Could not load historical metrics. Check the server log, then try again.
                </p>
                <Button size="sm" variant="outline">
                  Try again
                </Button>
              </CardContent>
            </Card>
          </div>
        </section>

        {/* Brand Logo */}
        <section className="space-y-4">
          <h2 className="text-heading">Brand Logo</h2>
          <div className="flex flex-wrap gap-8 items-end">
            <div>
              <p className="text-small text-muted-foreground mb-2">Extra Small (xs)</p>
              <Logo size="xs" />
            </div>
            <div>
              <p className="text-small text-muted-foreground mb-2">Small (sm)</p>
              <Logo size="sm" />
            </div>
            <div>
              <p className="text-small text-muted-foreground mb-2">Medium (md)</p>
              <Logo size="md" />
            </div>
            <div>
              <p className="text-small text-muted-foreground mb-2">Large (lg)</p>
              <Logo size="lg" />
            </div>
            <div>
              <p className="text-small text-muted-foreground mb-2">Extra Large (xl)</p>
              <Logo size="xl" />
            </div>
          </div>
        </section>
      </div>
    </Layout>
  );
};

export default StyleGuidePage;
