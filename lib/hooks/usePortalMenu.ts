"use client";

import { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";

export interface UsePortalMenuOptions {
  /** Rendered menu width in px — used to right-align + clamp into the viewport. Default 208 (w-52). */
  width?: number;
  /** Gap between the trigger and the menu, and between the menu and the viewport edge. Default 6. */
  gap?: number;
  /** Fallback menu height used for the very first (pre-measurement) reposition. Default 260. */
  estimatedHeight?: number;
}

export interface UsePortalMenuResult {
  open: boolean;
  setOpen: (open: boolean) => void;
  /** Toggle the open state — wire directly to the trigger button's onClick. */
  toggle: () => void;
  close: () => void;
  /** Fixed-position `{top, left}` for the portaled menu, or null before the first measurement (render hidden off-screen). */
  coords: { top: number; left: number } | null;
  /** Attach to the trigger button. */
  btnRef: RefObject<HTMLButtonElement | null>;
  /** Attach to the portaled menu panel — its measured height drives the viewport flip. */
  menuRef: RefObject<HTMLDivElement | null>;
}

/**
 * Shared portal + viewport-flip positioning for small overflow (⋯) menus —
 * extracted from BudgetRowMenu and BillFeedbackButton, which had implemented
 * the identical ~55 lines independently. Handles: fixed-position coordinates
 * anchored to the trigger, flipping the menu upward when there isn't room
 * below (never cut off at the viewport edge), right-alignment clamped into
 * both edges, pre-paint positioning (no flash at the wrong spot), and
 * close-on-Escape / close-on-click-outside / reposition-on-scroll-or-resize
 * while open.
 *
 * The caller still owns the trigger + menu markup and the `createPortal(...,
 * document.body)` call — this hook only owns the open/coords state machine so
 * two menus with different content and item counts can share it.
 */
export function usePortalMenu(options?: UsePortalMenuOptions): UsePortalMenuResult {
  const { width = 208, gap = 6, estimatedHeight = 260 } = options ?? {};
  const [open, setOpen] = useState(false);
  const [coords, setCoords] = useState<{ top: number; left: number } | null>(null);
  const btnRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const close = useCallback(() => setOpen(false), []);
  const toggle = useCallback(() => setOpen((v) => !v), []);

  const reposition = useCallback(() => {
    const btn = btnRef.current;
    if (!btn) return;
    const rect = btn.getBoundingClientRect();
    const menuH = menuRef.current?.offsetHeight ?? estimatedHeight;
    const spaceBelow = window.innerHeight - rect.bottom;
    const openUp = spaceBelow < menuH + gap && rect.top > menuH + gap;
    const top = openUp ? rect.top - menuH - gap : rect.bottom + gap;
    // Right-align with the trigger, clamped into the viewport on both edges.
    const left = Math.min(
      Math.max(8, rect.right - width),
      window.innerWidth - width - 8,
    );
    setCoords({ top, left });
  }, [width, gap, estimatedHeight]);

  // Position before the browser paints so there's no flash at the wrong spot.
  useLayoutEffect(() => {
    if (open) reposition();
  }, [open, reposition]);

  useEffect(() => {
    if (!open) return;
    function onDown(e: MouseEvent) {
      const t = e.target as Node;
      if (menuRef.current?.contains(t) || btnRef.current?.contains(t)) return;
      close();
    }
    function onKey(e: KeyboardEvent) { if (e.key === "Escape") close(); }
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    // Keep the fixed-position menu glued to the trigger as the page scrolls.
    window.addEventListener("scroll", reposition, true);
    window.addEventListener("resize", reposition);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
      window.removeEventListener("scroll", reposition, true);
      window.removeEventListener("resize", reposition);
    };
  }, [open, close, reposition]);

  return { open, setOpen, toggle, close, coords, btnRef, menuRef };
}
