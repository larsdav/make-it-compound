"use client";

import { useState } from "react";
import Link from "next/link";

/**
 * Compact, dismissible-style cross-sell shown at the bottom of Account
 * settings to customers who might be coaches. Presentation only — dismissal
 * is local/session state (not persisted), so this never touches a Server
 * Action or a stored preference; it just keeps the upsell out of the way
 * once someone has seen and dismissed it.
 */
export default function BecomeCoachCard() {
  const [dismissed, setDismissed] = useState(false);
  if (dismissed) return null;

  return (
    <div className="flex items-center justify-between gap-3 rounded-xl border border-stone-200/70 dark:border-white/8 bg-stone-50 dark:bg-ink-750/40 px-4 py-3">
      <div className="min-w-0">
        <p className="text-xs font-semibold text-brand-black dark:text-ink-50">Are you a financial coach?</p>
        <p className="text-xs text-gray-500 dark:text-ink-50/65 mt-0.5">
          Get a read-only dashboard for every client.{" "}
          <Link href="/coaches/apply" className="text-brand-green font-medium hover:underline">
            Apply for Compound for Coaches →
          </Link>
        </p>
      </div>
      <button
        type="button"
        onClick={() => setDismissed(true)}
        aria-label="Dismiss"
        className="shrink-0 rounded-md p-1 text-gray-400 dark:text-ink-50/40 hover:text-gray-600 dark:hover:text-ink-50/70 transition-colors"
      >
        ×
      </button>
    </div>
  );
}
