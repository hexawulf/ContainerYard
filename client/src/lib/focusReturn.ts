import { useCallback, useMemo, useRef } from "react";

/**
 * Deterministic focus return for overlays (B8 keyboard walk).
 *
 * Radix restores focus itself, but its capture of the previously focused
 * element races the overlay's own auto-focus and can end up targeting a node
 * inside the overlay — detached on close — so focus falls to <body>. This
 * hook captures the trigger explicitly when the overlay is opened and
 * restores it from onCloseAutoFocus, which Radix dispatches when the overlay
 * has left the DOM (after the exit animation).
 *
 * Usage: const focusReturn = useFocusReturn(); call focusReturn.capture() in
 * the handler that opens the overlay, and pass focusReturn.onCloseAutoFocus
 * to the overlay's content component.
 */
export function useFocusReturn() {
  const returnTo = useRef<HTMLElement | null>(null);

  const capture = useCallback(() => {
    const el = document.activeElement;
    returnTo.current = el instanceof HTMLElement && el !== document.body ? el : null;
  }, []);

  const onCloseAutoFocus = useCallback((event: Event) => {
    event.preventDefault();
    const el = returnTo.current;
    returnTo.current = null;
    if (el && el.isConnected) el.focus();
  }, []);

  return useMemo(() => ({ capture, onCloseAutoFocus }), [capture, onCloseAutoFocus]);
}
