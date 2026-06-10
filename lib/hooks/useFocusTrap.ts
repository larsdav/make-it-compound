"use client";

import { useEffect, useRef, type RefObject } from "react";

const FOCUSABLE_SELECTOR = [
  "a[href]",
  "button:not([disabled])",
  "input:not([disabled])",
  "select:not([disabled])",
  "textarea:not([disabled])",
  '[tabindex]:not([tabindex="-1"])',
].join(", ");

/**
 * Modal-dialog focus management (WCAG 2.1 — 2.1.2 No Keyboard Trap done
 * right: focus cycles INSIDE the dialog while it's open, never behind it).
 *
 * Attach the returned ref to the dialog panel. While `active`:
 *   - focus moves into the dialog on open (unless it's already inside,
 *     so dialogs that set their own initial focus aren't overridden),
 *   - Tab / Shift+Tab wrap within the dialog,
 *   - Escape calls `onClose` (when provided),
 *   - focus returns to the previously-focused element on close/unmount.
 */
export function useFocusTrap(
  active: boolean,
  onClose?: () => void,
): RefObject<HTMLDivElement | null> {
  const ref = useRef<HTMLDivElement>(null);
  const onCloseRef = useRef(onClose);
  useEffect(() => {
    onCloseRef.current = onClose;
  });

  useEffect(() => {
    if (!active) return;
    const container = ref.current;
    if (!container) return;

    const previouslyFocused = document.activeElement as HTMLElement | null;

    const getFocusable = () =>
      Array.from(container.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter(
        // offsetParent is null for display:none subtrees (e.g. responsive
        // duplicates) — skip them so Tab never lands on an invisible control.
        (el) => el.offsetParent !== null,
      );

    if (!container.contains(document.activeElement)) {
      const first = getFocusable()[0];
      if (first) {
        first.focus();
      } else {
        container.tabIndex = -1;
        container.focus();
      }
    }

    function handleKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape") {
        onCloseRef.current?.();
        return;
      }
      if (e.key !== "Tab" || !container) return;
      const els = getFocusable();
      if (els.length === 0) {
        e.preventDefault();
        return;
      }
      const first = els[0]!;
      const last = els[els.length - 1]!;
      const current = document.activeElement;
      if (e.shiftKey) {
        if (current === first || !container.contains(current)) {
          e.preventDefault();
          last.focus();
        }
      } else if (current === last || !container.contains(current)) {
        e.preventDefault();
        first.focus();
      }
    }

    document.addEventListener("keydown", handleKeyDown, true);
    return () => {
      document.removeEventListener("keydown", handleKeyDown, true);
      previouslyFocused?.focus?.();
    };
  }, [active]);

  return ref;
}
