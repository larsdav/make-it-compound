"use client";

/**
 * Dashboard nudge card for users without a connected coach. Permanently
 * dismissable — once the user hits ✕, we set a no-TTL flag in KV (via
 * /api/coach-nudge/dismiss) so they don't see it again on this account.
 */

import { useState } from "react";
import Link from "next/link";
import Card from "@/components/ui/Card";

interface Props {
  initialDismissed:    boolean;
  hasConnectedCoach:   boolean;
}

export function FindACoachNudge({ initialDismissed, hasConnectedCoach }: Props) {
  const [dismissed, setDismissed] = useState(initialDismissed);

  // `hasConnectedCoach` is server-derived — short-circuit in render rather
  // than mirroring it into state via an effect.
  if (dismissed || hasConnectedCoach) return null;

  async function dismiss() {
    setDismissed(true);
    await fetch("/api/coach-nudge/dismiss", { method: "POST" }).catch(() => undefined);
  }

  return (
    <Card shadow={false} className="relative border border-stone-200 dark:border-white/5 p-5">
      <button
        onClick={dismiss}
        aria-label="Dismiss coach suggestion"
        className="absolute top-1 right-1 w-11 h-11 grid place-items-center text-base text-gray-400 hover:text-gray-600 focus:outline-none focus:text-gray-600 focus:ring-2 focus:ring-brand-green rounded-lg transition-colors"
      >
        ✕
      </button>
      <div className="flex items-start gap-4 pr-6">
        <span className="text-3xl shrink-0" aria-hidden="true">👋</span>
        <div className="flex-1 min-w-0">
          <h3 className="text-sm font-bold text-brand-black dark:text-ink-50 mb-1">
            Want a real person in your corner?
          </h3>
          <p className="text-sm text-gray-500 dark:text-ink-50/65 leading-relaxed mb-3">
            Connect with a Make It Compound coach — they can see your budget,
            help you set goals, and meet with you monthly.
          </p>
          <Link
            href="/app/find-a-coach"
            className="inline-block px-4 py-2 bg-brand-green dark:bg-pine-deep text-white rounded-xl text-sm font-semibold hover:bg-brand-green/90 transition-colors"
          >
            Meet our coaches →
          </Link>
        </div>
      </div>
    </Card>
  );
}
