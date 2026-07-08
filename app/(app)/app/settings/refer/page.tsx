import type { Metadata } from "next";
import { requireRequestUser } from "@/lib/auth/request-user";
import { getEnvAsync } from "@/lib/cf-context";
import { getReferralStats, REFERRAL_ANNUAL_CAP } from "@/lib/referrals";
import { SITE_URL } from "@/lib/constants";
import { PRICE_MONTHLY_USD } from "@/app/(main)/_home/pricing-constants";
import Heading from "@/components/ui/Heading";
import Card from "@/components/ui/Card";
import CopyLinkButton from "./CopyLinkButton";

export const metadata: Metadata = {
  title: "Refer a Friend",
  robots: { index: false, follow: false },
};

/**
 * /app/settings/refer — the referral share surface (growth WS-9, D2 decided
 * 2026-07-07). Give-a-month-get-a-month: both sides earn a free billing cycle
 * when the referred friend makes their first PAID charge (annual subscribers
 * get the prorated 1/12 off their next renewal), capped at
 * REFERRAL_ANNUAL_CAP rewards per rolling year.
 */
export default async function ReferPage() {
  const user = await requireRequestUser();
  const env  = await getEnvAsync();
  const stats = await getReferralStats(env, user.id);
  const url = `${SITE_URL}/r/${stats.code}`;

  return (
    <div className="space-y-6">
      <div>
        <Heading level={2}>Refer a Friend</Heading>
        <p className="mt-1 text-sm text-gray-500 dark:text-ink-50/65 leading-relaxed">
          Give a month, get a month. When someone joins with your link and becomes a
          paying member, you <strong>both</strong> get a free billing cycle — refer{" "}
          {REFERRAL_ANNUAL_CAP} friends in a year and Compound is on us.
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
              aria-label="Your referral link"
            />
            <CopyLinkButton url={url} />
          </div>
        </div>
        <p className="text-xs text-gray-500 dark:text-ink-50/60 leading-relaxed">
          How it works: your friend gets the normal {""}free trial (no card needed).
          The moment their first payment goes through, their next billing cycle is
          free — and so is yours (annual plans get 1/12 off the next renewal). No
          self-referrals; rewards land automatically on upcoming invoices.
        </p>
      </Card>

      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
        <Card bordered className="p-5">
          <p className="text-xs text-gray-500 dark:text-ink-50/60 uppercase tracking-wide mb-1">Signed up</p>
          <p className="text-2xl font-bold text-brand-black dark:text-ink-50">{stats.pendingCount}</p>
          <p className="text-xs text-gray-500 dark:text-ink-50/60 mt-0.5">on trial via your link</p>
        </Card>
        <Card bordered className="p-5">
          <p className="text-xs text-gray-500 dark:text-ink-50/60 uppercase tracking-wide mb-1">Months earned</p>
          <p className="text-2xl font-bold text-brand-green">{stats.rewardedCount}</p>
          <p className="text-xs text-gray-500 dark:text-ink-50/60 mt-0.5">
            ≈ ${(stats.rewardedCount * PRICE_MONTHLY_USD).toFixed(2)} saved
          </p>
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
        Rewards require the referred member&apos;s first successful paid charge — trials
        alone don&apos;t qualify. No self-referrals; rewards have no cash value and the
        program may change. See our <a href="/terms" className="underline">Terms</a>.
      </p>
    </div>
  );
}
