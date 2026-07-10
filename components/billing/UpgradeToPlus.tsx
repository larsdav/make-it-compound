"use client";

/**
 * Compound Plus paywall — shown in place of a Plus-only feature for a base-tier
 * user. The server still ENFORCES every Plus surface (402 `plus_required`);
 * this is the friendly client-side wall + upgrade CTA.
 *
 * The CTA upgrades to Plus. A user who ALREADY has a live subscription is
 * switched IN PLACE via POST /api/billing/change-plan ({ tier: 'plus' }, cycle
 * preserved) — NOT a fresh checkout, which would create a duplicate Paddle
 * subscription and double-bill them. Only when there's no live subscription to
 * upgrade (409 `no_active_subscription`) does it fall back to a Plus checkout
 * via POST /api/billing/checkout. Gold is the brand's "premium" accent (see
 * CLAUDE.md Brand) — used here deliberately to signal the upper tier.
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
      // Already subscribed → switch tier IN PLACE on the existing subscription
      // (cycle preserved). A second checkout would create a DUPLICATE Paddle
      // subscription, so this is the only correct upgrade path for a live sub.
      const changeRes = await fetch("/api/billing/change-plan", {
        method:  "POST",
        headers: { "Content-Type": "application/json" },
        body:    JSON.stringify({ tier: "plus" }),
      });
      const change = (await changeRes.json().catch(() => ({}))) as { ok?: boolean; code?: string; error?: string };
      if (changeRes.ok && change.ok) {
        // The `subscription.updated` webhook flips the tier + busts the gate
        // cache a few seconds later; reload then so the Plus feature unlocks.
        toast.success("You're on Compound Plus — unlocking your features…");
        setTimeout(() => window.location.reload(), 3000);
        return;
      }
      // Fall back to checkout ONLY when there's genuinely no subscription to
      // upgrade; any other error is a real failure, not a reason to double-bill.
      if (!(changeRes.status === 409 && change.code === "no_active_subscription")) {
        toast.error(change.error ?? "Couldn't upgrade. Please try again.");
        return;
      }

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
      toast.error("Couldn't upgrade. Please try again.");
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
        {feature} Is a Plus Feature
      </h2>
      <p className="text-sm text-gray-500 dark:text-ink-50/65 mb-5">
        {description ?? "Upgrade to Compound Plus to unlock advanced planning, investing, bill-tracking, and tax tools."}
      </p>
      <Button type="button" onClick={upgrade} loading={loading} variant="primary" size="md">
        {loading ? "Starting checkout…" : "Upgrade to Plus"}
      </Button>
    </div>
  );
}
