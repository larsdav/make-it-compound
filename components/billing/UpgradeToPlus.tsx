"use client";

/**
 * Compound Plus paywall — shown in place of a Plus-only feature for a base-tier
 * user. The server still ENFORCES every Plus surface (402 `plus_required`);
 * this is the friendly client-side wall + upgrade CTA.
 *
 * The CTA starts a Plus checkout via POST /api/billing/checkout
 * ({ plan, tier: 'plus' }) and redirects to the provider-hosted checkout.
 * Gold is the brand's "premium" accent (see CLAUDE.md Brand) — used here
 * deliberately to signal the upper tier.
 */

import { useState } from "react";
import { toast } from "sonner";
import Button from "@/components/ui/Button";

export default function UpgradeToPlus({
  feature,
  description,
  billing = "annual",
}: {
  /** Short feature name for the headline, e.g. "Ask Compound". */
  feature: string;
  /** One line on what they unlock. */
  description?: string;
  /** Which cycle the upgrade button starts. */
  billing?: "monthly" | "annual";
}) {
  const [loading, setLoading] = useState(false);

  async function upgrade() {
    setLoading(true);
    try {
      const res = await fetch("/api/billing/checkout", {
        method:  "POST",
        headers: { "Content-Type": "application/json" },
        body:    JSON.stringify({ plan: billing, tier: "plus" }),
      });
      const json = (await res.json().catch(() => ({}))) as { url?: string; error?: string };
      if (!res.ok || !json.url) {
        toast.error(json.error ?? "Couldn't start checkout. Please try again.");
        return;
      }
      window.location.href = json.url;
    } catch {
      toast.error("Couldn't start checkout. Please try again.");
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="rounded-2xl border border-gold/30 dark:border-gold-light/20 bg-gold/5 dark:bg-gold-light/5 p-6 sm:p-8 text-center max-w-md mx-auto">
      <span className="inline-flex items-center rounded-full bg-gradient-gold px-3 py-1 text-xs font-semibold text-white mb-4">
        Compound Plus
      </span>
      <h2 className="text-lg font-bold text-brand-black dark:text-ink-50 mb-1">
        {feature} is a Plus feature
      </h2>
      <p className="text-sm text-gray-500 dark:text-ink-50/65 mb-5">
        {description ?? "Upgrade to Compound Plus to unlock advanced planning, investing, and tax tools."}
      </p>
      <Button type="button" onClick={upgrade} loading={loading} variant="primary" size="md">
        {loading ? "Starting checkout…" : "Upgrade to Plus"}
      </Button>
    </div>
  );
}
