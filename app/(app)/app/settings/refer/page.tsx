import type { Metadata } from "next";
import { requireRequestUser } from "@/lib/auth/request-user";
import { getEnvAsync } from "@/lib/cf-context";
import { getReferralStats, REFERRAL_ANNUAL_CAP } from "@/lib/referrals";
import { SITE_URL } from "@/lib/constants";
import { PRICE_MONTHLY_USD } from "@/app/(main)/_home/pricing-constants";
import SettingsSubpageHeader from "@/components/app/SettingsSubpageHeader";
import Card from "@/components/ui/Card";
import ReferralLinkRow from "./ReferralLinkRow";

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
    <div className="max-w-2xl mx-auto px-4 sm:px-6 lg:px-0 space-y-6">
      <SettingsSubpageHeader
        title="Refer a Friend"
        description={
          <>
            Give a month, get a month. When someone joins with your link and becomes a
            paying member, you <strong>both</strong> get a free billing cycle — refer{" "}
            {REFERRAL_ANNUAL_CAP} friends in a year and Compound is on us.
          </>
        }
      />

      <Card bordered className="p-6 space-y-4">
        <div>
          <p className="text-xs font-semibold text-gray-500 dark:text-ink-50/60 uppercase tracking-wide mb-2">
            Your link
          </p>
          <ReferralLinkRow url={url} />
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
          <p className="text-xs text-gray-500 dark:text-ink-50/60 uppercase tracking-wide mb-1">Friends joined</p>
          <p className="text-2xl font-bold text-brand-black dark:text-ink-50">{stats.totalCount}</p>
          <p className="text-xs text-gray-500 dark:text-ink-50/60 mt-0.5">
            {stats.pendingCount > 0 ? `${stats.pendingCount} still on trial` : "via your link"}
          </p>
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
