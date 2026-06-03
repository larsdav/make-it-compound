"use client";

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";

interface Props {
  categoryName: string;
  onDelete: () => void;
  /** Omit both rollover props for income rows (rollover doesn't apply). */
  rollover?: boolean;
  onToggleRollover?: () => void;
}

const MENU_WIDTH = 208; // w-52
const GAP = 6;

/**
 * Per-row overflow menu (⋯) holding the low-frequency budget-row actions —
 * rollover toggle + remove. Keeps these off the row itself (no accidental
 * mobile taps) while staying discoverable, now that the global edit mode that
 * used to host them is gone. Click-outside / Escape close, matching ActionsMenu.
 *
 * The dropdown renders in a portal with fixed positioning anchored to the
 * trigger. The budget rows live inside cards with `overflow-hidden` (for the
 * rounded corners), which previously clipped a plain `absolute` dropdown on the
 * lower rows. Portaling to <body> escapes that clip, and we flip the menu
 * upward when there isn't room below so it's never cut off at the viewport edge.
 */
export default function BudgetRowMenu({ categoryName, onDelete, rollover, onToggleRollover }: Props) {
  const [open, setOpen] = useState(false);
  const [coords, setCoords] = useState<{ top: number; left: number } | null>(null);
  const btnRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const close = useCallback(() => setOpen(false), []);

  const reposition = useCallback(() => {
    const btn = btnRef.current;
    if (!btn) return;
    const rect = btn.getBoundingClientRect();
    const menuH = menuRef.current?.offsetHeight ?? 96;
    const spaceBelow = window.innerHeight - rect.bottom;
    const openUp = spaceBelow < menuH + GAP && rect.top > menuH + GAP;
    const top = openUp ? rect.top - menuH - GAP : rect.bottom + GAP;
    // Right-align with the trigger, clamped into the viewport on both edges.
    const left = Math.min(
      Math.max(8, rect.right - MENU_WIDTH),
      window.innerWidth - MENU_WIDTH - 8,
    );
    setCoords({ top, left });
  }, []);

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

  return (
    <>
      <button
        ref={btnRef}
        type="button"
        onClick={() => setOpen(v => !v)}
        aria-haspopup="true"
        aria-expanded={open}
        aria-label={`Actions for ${categoryName}`}
        className="p-1.5 text-slate-300 dark:text-slate-600 hover:text-slate-500 dark:hover:text-slate-300 rounded-md transition-colors min-w-[32px] min-h-[32px] flex items-center justify-center"
      >
        <svg className="w-4 h-4" fill="currentColor" viewBox="0 0 24 24" aria-hidden="true">
          <path d="M12 6a2 2 0 110-4 2 2 0 010 4zm0 8a2 2 0 110-4 2 2 0 010 4zm0 8a2 2 0 110-4 2 2 0 010 4z" />
        </svg>
      </button>

      {open && createPortal(
        <div
          ref={menuRef}
          role="menu"
          aria-label={`Actions for ${categoryName}`}
          style={{
            position: "fixed",
            top: coords?.top ?? -9999,
            left: coords?.left ?? -9999,
            visibility: coords ? "visible" : "hidden",
          }}
          className="w-52 bg-white dark:bg-gray-900 border border-stone-200 dark:border-gray-700 rounded-xl shadow-lg z-50 py-1.5"
        >
          {onToggleRollover && (
            <button
              role="menuitem"
              type="button"
              onClick={() => { onToggleRollover(); close(); }}
              className="flex items-center gap-2.5 w-full px-3 py-2 text-sm text-slate-600 dark:text-slate-300 hover:bg-stone-50 dark:hover:bg-gray-800 transition-colors"
            >
              <svg className="w-4 h-4 shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15" />
              </svg>
              {rollover ? "Turn off rollover" : "Turn on rollover"}
            </button>
          )}
          <button
            role="menuitem"
            type="button"
            onClick={() => { onDelete(); close(); }}
            className="flex items-center gap-2.5 w-full px-3 py-2 text-sm text-rose-600 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/30 transition-colors"
          >
            <svg className="w-4 h-4 shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16" />
            </svg>
            Remove from budget
          </button>
        </div>,
        document.body,
      )}
    </>
  );
}
