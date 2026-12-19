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
 * to the overlay's content component. When the trigger still has the focus at
 * that moment, spread focusReturn.contentProps on the content instead: it
 * captures from onOpenAutoFocus, before the overlay moves the focus.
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
    const main = document.getElementById("main-content");
    if (el && el.isConnected) {
      el.focus();
      // The trigger can be detached right after the close (the confirmed
      // action removed its row): the focus then falls to <body>, so re-check
      // once the close has settled and land in the main region instead.
      const recheck = () => {
        if ((document.activeElement === document.body || !document.activeElement) && main) main.focus();
      };
      setTimeout(recheck, 0);
      setTimeout(recheck, 150);
      return;
    }
    // The trigger is gone (e.g. its row re-rendered while the dialog was
    // open): land the focus in the main region instead of on <body>.
    main?.focus();
  }, []);

  return useMemo(
    () => ({ capture, onCloseAutoFocus, contentProps: { onOpenAutoFocus: capture, onCloseAutoFocus } }),
    [capture, onCloseAutoFocus],
  );
}
