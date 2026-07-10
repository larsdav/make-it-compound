"use client";

import { createPortal } from "react-dom";
import { usePortalMenu } from "@/lib/hooks/usePortalMenu";

interface Props {
  categoryName: string;
  onDelete: () => void;
  /** Omit both rollover props for income rows (rollover doesn't apply). */
  rollover?: boolean;
  onToggleRollover?: () => void;
}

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
 *
 * Positioning/open-state is shared with BillFeedbackButton via `usePortalMenu`.
 */
export default function BudgetRowMenu({ categoryName, onDelete, rollover, onToggleRollover }: Props) {
  const { open, toggle, close, coords, btnRef, menuRef } = usePortalMenu({ estimatedHeight: 96 });

  return (
    <>
      <button
        ref={btnRef}
        type="button"
        onClick={toggle}
        aria-haspopup="true"
        aria-expanded={open}
        aria-label={`Actions for ${categoryName}`}
        className="min-w-[44px] min-h-[44px] inline-flex items-center justify-center text-gray-300 dark:text-ink-50/40 hover:text-gray-500 dark:hover:text-ink-50/80 rounded-md transition-colors"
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
          className="w-52 bg-white dark:bg-ink-800 border border-stone-200 dark:border-white/5 rounded-xl shadow-lg z-50 py-1.5"
        >
          {onToggleRollover && (
            <button
              role="menuitem"
              type="button"
              onClick={() => { onToggleRollover(); close(); }}
              className="flex items-center gap-2.5 w-full px-3 py-2 text-sm text-gray-600 dark:text-ink-50/80 hover:bg-stone-50 dark:hover:bg-ink-750 transition-colors"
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
