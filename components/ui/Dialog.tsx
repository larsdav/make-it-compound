"use client";

import { useEffect, useId, useRef } from "react";
import { createPortal } from "react-dom";
import type { ReactNode } from "react";

type Size = "sm" | "md" | "lg" | "xl";

const SIZE: Record<Size, string> = {
  sm: "max-w-sm",
  md: "max-w-md",
  lg: "max-w-lg",
  // xl — wide enough to host an embedded third-party scheduler widget
  // (Calendly/Cal.com inline embeds want ~min 620px to render their month grid).
  xl: "max-w-2xl",
};

interface DialogProps {
  open: boolean;
  onClose: () => void;
  /** Title rendered in the header + used as the accessible name. */
  title?: ReactNode;
  children: ReactNode;
  /** Optional footer (e.g. action buttons), pinned below the body. */
  footer?: ReactNode;
  size?: Size;
  /** Hide the header close button (e.g. forced-choice dialogs). */
  hideClose?: boolean;
}

/**
 * Centered modal dialog — the standard overlay (replaces ad-hoc
 * `fixed inset-0` + backdrop blocks). Portals to `document.body`, closes on
 * Escape / backdrop click, locks body scroll, and is labelled by its title
 * (`role="dialog"` + `aria-modal`). For a bottom action menu use a future
 * `ActionSheet`; for hover hints use `Tooltip`.
 *
 * @category Overlays
 */
export default function Dialog({
  open,
  onClose,
  title,
  children,
  footer,
  size = "md",
  hideClose = false,
}: DialogProps) {
  const titleId = useId();
  const panelRef = useRef<HTMLDivElement>(null);
  const mounted = typeof document !== "undefined";

  useEffect(() => {
    if (!open) return;
    function onKey(e: KeyboardEvent) {
      if (e.key === "Escape") onClose();
    }
    document.addEventListener("keydown", onKey);
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    // Move focus into the dialog.
    panelRef.current?.focus();
    return () => {
      document.removeEventListener("keydown", onKey);
      document.body.style.overflow = prevOverflow;
    };
  }, [open, onClose]);

  if (!open || !mounted) return null;

  return createPortal(
    <div
      className="fixed inset-0 z-[100] flex items-center justify-center p-4 bg-ink/50 dark:bg-black/70"
      onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}
    >
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={title ? titleId : undefined}
        tabIndex={-1}
        className={`w-full ${SIZE[size]} max-h-[85vh] overflow-y-auto rounded-2xl bg-white dark:bg-ink-800 shadow-xl outline-none`}
      >
        {(title || !hideClose) && (
          <div className="flex items-start justify-between gap-4 px-5 pt-5 pb-3">
            {title && (
              <h2 id={titleId} className="text-lg font-bold text-brand-black dark:text-ink-50 leading-snug">
                {title}
              </h2>
            )}
            {!hideClose && (
              <button
                type="button"
                onClick={onClose}
                aria-label="Close"
                className="shrink-0 -mr-1 rounded-full p-1.5 text-sage transition-colors hover:bg-stone-100 dark:hover:bg-ink-750 hover:text-brand-black dark:hover:text-ink-50"
              >
                <svg className="h-5 w-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
                </svg>
              </button>
            )}
          </div>
        )}
        <div className="px-5 pb-5 text-sm text-brand-black dark:text-ink-50">{children}</div>
        {footer && (
          <div className="flex flex-wrap justify-end gap-2 border-t border-stone-200 dark:border-white/10 px-5 py-4">
            {footer}
          </div>
        )}
      </div>
    </div>,
    document.body,
  );
}
