"use client";

/**
 * One-shot banner for monthly subscribers on /app/settings/billing.
 * Renders if `plan === 'monthly'` and the dismissed flag isn't set in KV.
 * Both clicking through to the portal AND clicking ✕ permanently dismiss
 * — nothing's more annoying than a recurring upsell.
 */

import { useState } from "react";

interface Props {
  /** Stripe Customer Portal URL pre-built server-side with the annual
   *  price selected. Generated via /api/stripe/portal?upgrade=annual. */
  portalUrl:        string;
  initialDismissed: boolean;
}

export function AnnualUpsellBanner({ portalUrl, initialDismissed }: Props) {
  const [dismissed, setDismissed] = useState(initialDismissed);
  if (dismissed) return null;

  async function dismiss() {
    setDismissed(true);
    await fetch("/api/billing/annual-upsell/dismiss", { method: "POST" }).catch(() => undefined);
  }

  return (
    <div className="relative bg-brand-green dark:bg-pine-deep text-white rounded-2xl p-5 shadow-sm">
      <button
        onClick={dismiss}
        aria-label="Dismiss annual upgrade suggestion"
        className="absolute top-1 right-1 w-11 h-11 grid place-items-center text-base text-white/70 hover:text-white focus:outline-none focus:text-white focus:ring-2 focus:ring-white/40 rounded-lg transition-colors"
      >
        ✕
      </button>
      <div className="flex items-start gap-4 pr-6">
        <span className="text-3xl shrink-0" aria-hidden="true">💰</span>
        <div className="flex-1 min-w-0">
          <h3 className="text-base font-bold mb-1">Switch to Annual and Save $24 This Year</h3>
          <p className="text-sm text-white/90 leading-relaxed mb-3">
            Same Compound, billed once a year at $120 instead of $144. Locks in today&apos;s price.
          </p>
          <a
            href={portalUrl}
            onClick={() => dismiss()}
            className="inline-block px-4 py-2 bg-white text-brand-green rounded-xl text-sm font-semibold hover:bg-white/90 transition-colors"
          >
            Upgrade now →
          </a>
        </div>
      </div>
    </div>
  );
}
