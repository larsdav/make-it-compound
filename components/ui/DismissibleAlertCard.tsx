"use client";

import { useSyncExternalStore } from "react";
import type { ReactNode } from "react";

type Tone = "warning" | "danger" | "info" | "success";

interface ToneStyle {
  container: string;
  accent: string;
}

const TONE: Record<Tone, ToneStyle> = {
  warning: {
    container: "bg-warning-soft dark:bg-warning/10 border-warning/25",
    accent: "text-warning dark:text-gold-light",
  },
  danger: {
    container: "bg-danger-soft dark:bg-danger/15 border-danger/25",
    accent: "text-danger dark:text-danger-on-ink",
  },
  info: {
    container: "bg-stone-100 dark:bg-ink-750 border-stone-200 dark:border-white/10",
    accent: "text-sage dark:text-ink-50",
  },
  success: {
    container: "bg-success-soft dark:bg-success/10 border-success/20",
    accent: "text-success dark:text-mint",
  },
};

interface DismissibleAlertCardProps {
  /** Full localStorage key — include any per-period suffix (e.g. a month
   *  key) so dismissal resets on its own schedule, same as the callers this
   *  replaces. */
  storageKey: string;
  title: ReactNode;
  /** Icon rendered before the title (already sized/colored by the caller, or
   *  left to inherit the tone's accent color via `currentColor`). */
  icon?: ReactNode;
  tone?: Tone;
  /** List rows / body content. */
  children: ReactNode;
  /** Rendered below the list (e.g. a "View budget →" link). */
  footer?: ReactNode;
  /** Called after the dismissal is persisted to localStorage. */
  onDismiss?: () => void;
  className?: string;
}

/**
 * Dismissible list-style alert card — header (icon + title + ✕) over a list
 * of rows, with dismissal persisted to localStorage via
 * `useSyncExternalStore` and broadcast with a manual `StorageEvent` so every
 * mounted instance for the same key stays in sync. Generalizes the identical
 * pattern hand-rolled by `BudgetAlertsCard` and `SpendingAnomaliesCard`.
 *
 * The caller still owns the "is there anything to show" decision (e.g.
 * `if (alerts.length === 0) return null`) — this component only owns the
 * dismiss/persist mechanics and the shared shell.
 *
 * @category Feedback
 */
export default function DismissibleAlertCard({
  storageKey,
  title,
  icon,
  tone = "warning",
  children,
  footer,
  onDismiss,
  className = "",
}: DismissibleAlertCardProps) {
  const dismissed = useSyncExternalStore(
    (cb) => { window.addEventListener("storage", cb); return () => window.removeEventListener("storage", cb); },
    () => localStorage.getItem(storageKey) === "1",
    () => false,
  );

  if (dismissed) return null;

  function dismiss() {
    localStorage.setItem(storageKey, "1");
    window.dispatchEvent(new StorageEvent("storage", { key: storageKey }));
    onDismiss?.();
  }

  const t = TONE[tone];

  return (
    <div className={`rounded-2xl border px-5 py-4 ${t.container} ${className}`}>
      <div className="flex items-center justify-between mb-3">
        <div className="flex items-center gap-2 min-w-0">
          {icon && (
            <span className={`shrink-0 ${t.accent}`} aria-hidden="true">
              {icon}
            </span>
          )}
          <p className={`text-sm font-semibold truncate ${t.accent}`}>{title}</p>
        </div>
        <button
          type="button"
          onClick={dismiss}
          aria-label={typeof title === "string" ? `Dismiss ${title.toLowerCase()}` : "Dismiss"}
          className={`shrink-0 -mr-1 -mt-0.5 rounded-full p-1 transition-colors hover:bg-black/5 dark:hover:bg-white/10 ${t.accent}`}
        >
          <svg className="h-4 w-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
          </svg>
        </button>
      </div>
      <div className="space-y-2">{children}</div>
      {footer && <div className="mt-3">{footer}</div>}
    </div>
  );
}
