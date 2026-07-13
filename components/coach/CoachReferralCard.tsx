"use client";

/**
 * Coach-side referral card on /coach/settings?tab=refer — the share surface
 * for the coach-refers-coach loop (2026-07-09; B2B twin of
 * /app/settings/refer). Shows the /r/coach/<code> link, the reward terms
 * (one free month EACH when the referred coach's subscription turns paid),
 * and the coach's referral counts. Data comes from
 * `lib/coach/referrals.getCoachReferralStats` server-side; the REST mirror
 * is GET /api/coach/referrals.
 */

import { useState } from "react";
import Button from "@/components/ui/Button";
import Card from "@/components/ui/Card";
import type { CoachReferralStats } from "@/lib/coach/referrals";

interface Props {
  url:   string;
  stats: Pick<CoachReferralStats, "totalCount" | "pendingCount" | "rewardedCount" | "rewardedThisYear" | "cap">;
}

export default function CoachReferralCard({ url, stats }: Props) {
  const [copied, setCopied] = useState(false);

  async function copy() {
    try {
      await navigator.clipboard.writeText(url);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      // Clipboard blocked — the visible input stays selectable.
    }
  }

  return (
    <div className="space-y-6">
      <div>
        <h2 className="text-sm font-bold text-brand-black dark:text-ink-50 mb-1">Refer a Coach</h2>
        <p className="text-sm text-gray-500 dark:text-ink-50/65 leading-relaxed">
          Give a month, get a month. When a coach joins Compound for Coaches with your
          link and starts a paid plan, you <strong>both</strong> get a free month —
          up to {stats.cap} free months a year.
        </p>
      </div>

      <Card bordered className="p-6 space-y-4">
        <div>
          <p className="text-xs font-semibold text-gray-500 dark:text-ink-50/60 uppercase tracking-wide mb-2">
            Your link
          </p>
          <div className="flex flex-col sm:flex-row gap-3">
            <input
              readOnly
              value={url}
              onFocus={(e) => e.currentTarget.select()}
              className="w-full px-3.5 py-2.5 rounded-xl border border-stone-200 dark:border-white/10 bg-offwhite dark:bg-ink-700 text-sm text-brand-black dark:text-ink-50 font-mono"
              aria-label="Your coach referral link"
            />
            <Button type="button" variant="primary" size="sm" onClick={copy}>
              {copied ? "Copied ✓" : "Copy link"}
            </Button>
          </div>
        </div>
        <p className="text-xs text-gray-500 dark:text-ink-50/60 leading-relaxed">
          How it works: the coach you refer applies through your link, gets approved,
          and picks a plan (with the normal trial). The moment their first payment
          goes through, their next month is free — and so is yours. No self-referrals;
          rewards land automatically on upcoming invoices.
        </p>
      </Card>

      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
        <Card bordered className="p-5">
          <p className="text-xs text-gray-500 dark:text-ink-50/60 uppercase tracking-wide mb-1">Coaches referred</p>
          <p className="text-2xl font-bold text-brand-black dark:text-ink-50">{stats.totalCount}</p>
          <p className="text-xs text-gray-500 dark:text-ink-50/60 mt-0.5">
            {stats.pendingCount > 0 ? `${stats.pendingCount} not yet on a paid plan` : "via your link"}
          </p>
        </Card>
        <Card bordered className="p-5">
          <p className="text-xs text-gray-500 dark:text-ink-50/60 uppercase tracking-wide mb-1">Months earned</p>
          <p className="text-2xl font-bold text-brand-green dark:text-emerald-400">{stats.rewardedCount}</p>
          <p className="text-xs text-gray-500 dark:text-ink-50/60 mt-0.5">free months on your plan</p>
        </Card>
        <Card bordered className="p-5">
          <p className="text-xs text-gray-500 dark:text-ink-50/60 uppercase tracking-wide mb-1">This year</p>
          <p className="text-2xl font-bold text-brand-black dark:text-ink-50">
            {stats.rewardedThisYear}<span className="text-sm font-semibold text-gray-400 dark:text-ink-50/50">/{stats.cap}</span>
          </p>
          <p className="text-xs text-gray-500 dark:text-ink-50/60 mt-0.5">of the yearly reward cap</p>
        </Card>
      </div>

      <p className="text-xs text-gray-400 dark:text-ink-50/40 leading-relaxed">
        Rewards require the referred coach&apos;s first successful paid charge — trials
        alone don&apos;t qualify, and coaches already on Compound can&apos;t be referred.
        Rewards have no cash value and the program may change. See our{" "}
        <a href="/terms" className="underline">Terms</a>.
      </p>
    </div>
  );
}
