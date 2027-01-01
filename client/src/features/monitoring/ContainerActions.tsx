import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useMutation } from "@tanstack/react-query";
import { MoreHorizontal, Pause, Play, RotateCw, Square, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { ActionConfirmDialog } from "@/components/ActionConfirmDialog";
import { useAuth } from "@/components/AuthGate";
import { apiRequest, queryClient } from "@/lib/queryClient";
import { ApiError } from "@/lib/api";
import { useToast } from "@/hooks/use-toast";
import type { ContainerAction } from "@shared/schema";
import type { ContainerSummary, HostSummary } from "@shared/monitoring";

// Actions that interrupt a workload ask for confirmation first.
const NEEDS_CONFIRM: ReadonlySet<ContainerAction> = new Set<ContainerAction>(["stop", "restart", "pause", "remove"]);

const PAST_TENSE: Record<ContainerAction, string> = {
  start: "started",
  stop: "stopped",
  restart: "restarted",
  pause: "paused",
  unpause: "unpaused",
  remove: "removed",
};

function actionsForState(state: string): ContainerAction[] {
  switch (state) {
    case "running":
      return ["pause", "restart", "stop"];
    case "paused":
      return ["unpause"];
    case "restarting":
      return ["stop"];
    default: // created, exited, dead
      return ["start"];
  }
}

const ICONS: Record<ContainerAction, typeof Play> = {
  start: Play,
  stop: Square,
  restart: RotateCw,
  pause: Pause,
  unpause: Play,
  remove: Trash2,
};

const LABELS: Record<ContainerAction, string> = {
  start: "Start",
  stop: "Stop",
  restart: "Restart",
  pause: "Pause",
  unpause: "Unpause",
  remove: "Remove",
};

export function errorMessage(error: unknown): string {
  if (error instanceof ApiError) {
    try {
      const parsed = JSON.parse(error.body);
      if (parsed?.error) return String(parsed.error);
    } catch {
      // fall through
    }
  }
  return error instanceof Error ? error.message : String(error);
}

interface ContainerActionsProps {
  container: Pick<ContainerSummary, "id" | "name" | "state">;
  host: HostSummary | null;
}

/**
 * Lifecycle actions for one container (ADMIN + Docker hosts only), collapsed
 * into a per-row menu since the 7.0 dashboard refresh: the rare and
 * destructive actions no longer compete with the primary logs action.
 *
 * The menu renders in a portal with fixed positioning so the list's scroll
 * container cannot clip it, and flips above the button near the viewport
 * bottom. Keyboard contract (tested in e2e/dashboard-layout.spec.ts): the
 * menu button opens with Enter/Space/ArrowDown and focuses the first item;
 * ArrowUp/Down move between items; Escape closes and returns focus to the
 * button; Tab closes. Destructive actions keep their confirmation dialog.
 */
export function ContainerActions({ container, host }: ContainerActionsProps) {
  const { user } = useAuth();
  const { toast } = useToast();
  const [pending, setPending] = useState<ContainerAction | null>(null);
  const [open, setOpen] = useState(false);
  const [menuStyle, setMenuStyle] = useState<{ top: number; right: number; flip: boolean }>({
    top: 0,
    right: 0,
    flip: false,
  });
  const buttonRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);

  const mutation = useMutation({
    mutationFn: async (action: ContainerAction) => {
      const res = await apiRequest(
        "POST",
        `/api/hosts/${host!.id}/containers/${encodeURIComponent(container.id)}/actions`,
        { action },
      );
      return (await res.json()) as { state?: string; noop?: boolean };
    },
    onSuccess: (data, action) => {
      toast({
        title: `${container.name} ${PAST_TENSE[action]}`,
        description: data.noop
          ? `Already ${data.state}; nothing to do.`
          : data.state
            ? `State: ${data.state}`
            : undefined,
      });
      queryClient.invalidateQueries({ queryKey: ["/api/hosts", host!.id, "containers"] });
      queryClient.invalidateQueries({ queryKey: ["/api/hosts", host!.id, "stacks"] });
    },
    onError: (error, action) => {
      toast({
        title: `Could not ${action} ${container.name}`,
        description: errorMessage(error),
        variant: "destructive",
      });
    },
    onSettled: () => setPending(null),
  });

  const actions: ContainerAction[] = [...actionsForState(container.state), "remove"];
  const available = Boolean(host && host.provider === "DOCKER" && user?.role === "ADMIN");

  const openMenu = () => {
    if (mutation.isPending) return;
    const rect = buttonRef.current?.getBoundingClientRect();
    if (!rect) return;
    const estimatedHeight = actions.length * 36 + 8;
    const flip = rect.bottom + estimatedHeight > window.innerHeight && rect.top > estimatedHeight;
    setMenuStyle({
      top: flip ? Math.max(8, rect.top - estimatedHeight - 4) : rect.bottom + 4,
      right: Math.max(8, window.innerWidth - rect.right),
      flip,
    });
    setOpen(true);
  };

  // Focus the first item once the menu has committed. Scheduling this with
  // requestAnimationFrame at open time raced React's commit on a busy main
  // thread (page load): the frame could run before the portal mounted,
  // focusItem found no items and focus stayed on the button — the menu was
  // open with nothing focused. An effect runs after the commit, so the items
  // always exist.
  useEffect(() => {
    if (!open) return;
    const items = menuRef.current?.querySelectorAll<HTMLButtonElement>("[role='menuitem']");
    if (items && items.length > 0) items[0].focus();
  }, [open]);

  // Close on outside pointer down, scroll and resize while open.
  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node;
      if (menuRef.current?.contains(target)) return;
      if (buttonRef.current?.contains(target)) return;
      setOpen(false);
    };
    const onScrollOrResize = () => setOpen(false);
    document.addEventListener("pointerdown", onPointerDown);
    window.addEventListener("resize", onScrollOrResize);
    window.addEventListener("scroll", onScrollOrResize, true);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      window.removeEventListener("resize", onScrollOrResize);
      window.removeEventListener("scroll", onScrollOrResize, true);
    };
  }, [open]);

  if (!available) {
    return null;
  }

  const run = (action: ContainerAction) => {
    setOpen(false);
    // The focused menu item is about to unmount: hand the focus back to the
    // button first, so a confirmation dialog can return it there as well.
    buttonRef.current?.focus({ preventScroll: true });
    if (NEEDS_CONFIRM.has(action)) {
      setPending(action);
    } else {
      mutation.mutate(action);
    }
  };

  const focusItem = (index: number) => {
    const items = menuRef.current?.querySelectorAll<HTMLButtonElement>("[role='menuitem']");
    if (!items || items.length === 0) return;
    const clamped = ((index % items.length) + items.length) % items.length;
    items[clamped].focus();
  };

  const onButtonKeyDown = (event: React.KeyboardEvent) => {
    if (event.key === "Enter" || event.key === " " || event.key === "ArrowDown") {
      event.preventDefault();
      event.stopPropagation();
      if (!open) openMenu();
    }
  };

  const onMenuKeyDown = (event: React.KeyboardEvent) => {
    const items = menuRef.current?.querySelectorAll<HTMLButtonElement>("[role='menuitem']");
    if (!items || items.length === 0) return;
    const current = Array.from(items).indexOf(document.activeElement as HTMLButtonElement);
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      setOpen(false);
      buttonRef.current?.focus();
    } else if (event.key === "ArrowDown") {
      event.preventDefault();
      focusItem(current + 1);
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      focusItem(current - 1);
    } else if (event.key === "Tab") {
      setOpen(false);
    }
  };

  return (
    <>
      <Button
        ref={buttonRef}
        size="icon"
        variant="ghost"
        className="h-6 w-6 aria-disabled:opacity-50 sm:h-7 sm:w-7"
        aria-label={`Actions for ${container.name}`}
        aria-haspopup="menu"
        aria-expanded={open}
        data-testid={`button-actions-${container.name}`}
        // Not `disabled`: the browser would drop the focus while an action runs.
        aria-disabled={mutation.isPending}
        onClick={(event) => {
          event.stopPropagation();
          if (open) {
            setOpen(false);
          } else {
            openMenu();
          }
        }}
        onKeyDown={onButtonKeyDown}
      >
        <MoreHorizontal className="h-4 w-4" />
      </Button>
      {open &&
        createPortal(
          <div
            ref={menuRef}
            role="menu"
            aria-label={`Actions for ${container.name}`}
            data-testid={`menu-actions-${container.name}`}
            style={{ position: "fixed", top: menuStyle.top, right: menuStyle.right, zIndex: 60 }}
            className="min-w-[10rem] rounded-md border border-border bg-popover p-1 shadow-md"
            onKeyDown={onMenuKeyDown}
            onClick={(event) => event.stopPropagation()}
          >
            {actions.map((action) => {
              const Icon = ICONS[action];
              return (
                <button
                  key={action}
                  role="menuitem"
                  type="button"
                  data-testid={`button-${action}-${container.name}`}
                  disabled={mutation.isPending}
                  className={`flex w-full items-center gap-2 rounded-sm px-2 py-1.5 text-left text-sm outline-none hover:bg-accent focus-visible:bg-accent ${
                    action === "remove" ? "text-status-danger" : "text-foreground"
                  }`}
                  onClick={() => run(action)}
                >
                  <Icon className="h-3.5 w-3.5" aria-hidden />
                  {LABELS[action]}
                </button>
              );
            })}
          </div>,
          document.body,
        )}
      {pending && (
        <ActionConfirmDialog
          isOpen
          onClose={() => {
            if (!mutation.isPending) setPending(null);
          }}
          onConfirm={() => mutation.mutate(pending)}
          action={pending}
          containerName={container.name}
          isLoading={mutation.isPending}
        />
      )}
    </>
  );
}
