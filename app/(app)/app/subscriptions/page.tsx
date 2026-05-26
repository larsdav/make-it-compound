import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/auth/server";
import { getEnvAsync } from "@/lib/cf-context";
import { getHouseholdReadScope, householdScopeSql } from "@/lib/household";
import { getRecurringOverridesForUser } from "@/lib/recurring-overrides";
import { normalizeMerchant } from "@/lib/merchants/normalize";
import SubscriptionsClient from "./SubscriptionsClient";
import HelpHint from "@/components/ui/HelpHint";
import ProactiveHint from "@/components/app/ProactiveHint";
import { getDismissedHints, HINT_KEYS } from "@/lib/hints";

/** Days in a calendar month (averaged) — used for days→monthly conversion. */
const DAYS_PER_MONTH = 30.4375;

/**
 * Monthly-equivalent cost for a subscription. Days-based cadence (weekly,
 * biweekly) scales by 30.4375/days; months-based scales by 1/months.
 * Exported in case the dashboard or forecast wants to reuse this math.
 */
function monthlyEquivalentCents(sub: { avgCents: number; frequencyMonths: number; frequencyDays: number | null }): number {
  if (sub.frequencyDays && sub.frequencyDays > 0) {
    return Math.round(sub.avgCents * (DAYS_PER_MONTH / sub.frequencyDays));
  }
  const months = sub.frequencyMonths > 0 ? sub.frequencyMonths : 1;
  return Math.round(sub.avgCents / months);
}

export const metadata: Metadata = { title: "Subscriptions", robots: { index: false, follow: false } };

export default async function SubscriptionsPage() {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) redirect("/auth/sign-in");
  const env = await getEnvAsync();

  const now = new Date();
  const sixMonthsAgo = new Date(now.getFullYear(), now.getMonth() - 5, 1).toISOString().split("T")[0]!;
  const currentMonthStart = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-01`;

  type RawTxn = {
    id: string;
    date: string;
    amount_cents: number;
    merchant_name: string | null;
    name: string;
    category_id: string | null;
  };

  const scope = await getHouseholdReadScope(user.id, env);
  const txnSc = householdScopeSql(scope, "user_id");
  const txnsRes = await env.DB_LEDGER
    .prepare(
      `SELECT id, date, amount_cents, merchant_name, name, category_id
       FROM transactions
       WHERE ${txnSc.whereClause} AND date >= ? AND amount_cents > 0
       ORDER BY date DESC`,
    )
    .bind(...txnSc.binds, sixMonthsAgo)
    .all<RawTxn>();
  const txnRows = txnsRes.results ?? [];

  // Cross-DB hydrate categories
  const catIds = Array.from(new Set(txnRows.map((t) => t.category_id).filter((x): x is string => !!x)));
  const catMap = new Map<string, { name: string; icon: string; color: string }>();
  if (catIds.length > 0) {
    const ph = catIds.map(() => "?").join(",");
    const catRes = await env.DB_CORE
      .prepare(`SELECT id, name, icon, color FROM categories WHERE id IN (${ph})`)
      .bind(...catIds)
      .all<{ id: string; name: string; icon: string; color: string }>();
    for (const c of catRes.results ?? []) catMap.set(c.id, { name: c.name, icon: c.icon, color: c.color });
  }
  const txns = txnRows.map((t) => ({
    ...t,
    categories: t.category_id ? catMap.get(t.category_id) ?? null : null,
  }));

  // Build per-merchant history
  type MerchantData = {
    icon: string; color: string; category: string;
    monthAmounts: Record<string, number[]>;
    lastDate: string;
  };

  const merchants: Record<string, MerchantData> = {};

  // Group by NORMALIZED merchant so overrides (which are stored
  // normalized) match against the displayed rows. Without this, the
  // raw txn name "Spotify Usa" stores an override as "SPOTIFY USA"
  // but the page filter looks up "Spotify Usa" — and the exclude /
  // restore buttons appear to do nothing.
  for (const t of txns) {
    const raw = t.merchant_name || t.name || "";
    const key = normalizeMerchant(raw);
    if (!key) continue;
    const cat = t.categories;
    const monthKey = t.date.slice(0, 7);

    if (!merchants[key]) merchants[key] = { icon: cat?.icon ?? "💳", color: cat?.color ?? "#94a3b8", category: cat?.name ?? "Uncategorized", monthAmounts: {}, lastDate: t.date };
    if (!merchants[key].monthAmounts[monthKey]) merchants[key].monthAmounts[monthKey] = [];
    merchants[key].monthAmounts[monthKey].push(t.amount_cents);
    if (t.date > merchants[key].lastDate) {
      merchants[key].lastDate = t.date;
      if (cat?.icon) merchants[key].icon = cat.icon;
      if (cat?.color) merchants[key].color = cat.color;
      if (cat?.name) merchants[key].category = cat.name;
    }
  }

  // Recurring = appears in 3+ of the last 6 months
  const priorMonthKeys = Array.from({ length: 6 }, (_, i) => {
    const d = new Date(now.getFullYear(), now.getMonth() - i - 1, 1);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
  });

  type Subscription = {
    merchant: string; icon: string; color: string; category: string;
    avgCents: number; monthlyFrequency: number; lastDate: string;
    seenThisMonth: boolean;
    /** Charge cadence in months. 1 = monthly (default). Higher = the
     *  per-charge total spans multiple months — display total/freq for
     *  the "monthly" equivalent. 0 when `frequencyDays` is set. */
    frequencyMonths: number;
    /** Sub-monthly cadence in days (7 = weekly, 14 = biweekly). Mutually
     *  exclusive with frequencyMonths. When set, monthly-equivalent =
     *  avgCents × (30.4375 / frequencyDays). */
    frequencyDays:   number | null;
    /** No charge observed within (frequencyMonths × 1.5) — likely
     *  cancelled or paused. UI shows a "Possibly cancelled" badge so
     *  user can confirm or restore. */
    stale: boolean;
    /** Price-hike detection. When the most recent month's average charge
     *  is >= 10% AND >= $1 above the median of the prior 5 months, surface
     *  the delta so the user can decide to cancel/downgrade. Null when
     *  not enough history (need at least 3 months) or no change. */
    priceChange: { prevCents: number; newCents: number; deltaCents: number; pctUp: number } | null;
  };

  const overrides = await getRecurringOverridesForUser(user.id, env);

  function toSub([merchant, data]: [string, MerchantData]): Subscription {
    const allAmounts = Object.values(data.monthAmounts).flat();
    const avgCents = Math.round(allAmounts.reduce((s, a) => s + a, 0) / allAmounts.length);
    const seenMonths = priorMonthKeys.filter(m => data.monthAmounts[m]).length;
    const seenThisMonth = !!(data.monthAmounts[currentMonthStart.slice(0, 7)]);
    const frequencyDays   = overrides.frequencyDaysByMerchant.get(merchant) ?? null;
    const frequencyMonths = frequencyDays ? 0 : (overrides.frequencyByMerchant.get(merchant) ?? 1);
    // Stale if no charge within ~1.5x the expected cadence — generous
    // enough to absorb a slipped bill date but tight enough to flag a
    // cancellation. Days-based cadences (weekly) need a tighter window
    // since one missed week shouldn't trip the flag, but four should.
    const daysSinceLast = data.lastDate
      ? Math.floor((now.getTime() - new Date(data.lastDate + "T00:00:00Z").getTime()) / 86_400_000)
      : Number.POSITIVE_INFINITY;
    const expectedGapDays = frequencyDays ?? frequencyMonths * 30;
    const stale = daysSinceLast > expectedGapDays * 1.5;

    // Price-hike detection: compare the most-recent observed month's
    // average to the median of the prior 5 months. We use median (not
    // mean) for the baseline so a single weird-month charge doesn't
    // inflate the baseline and hide a real hike.
    const sortedMonthKeys = Object.keys(data.monthAmounts).sort();   // ascending YYYY-MM
    let priceChange: Subscription["priceChange"] = null;
    if (sortedMonthKeys.length >= 3) {
      const latestKey = sortedMonthKeys[sortedMonthKeys.length - 1]!;
      const latestAmts = data.monthAmounts[latestKey] ?? [];
      const latestAvg = latestAmts.length > 0
        ? Math.round(latestAmts.reduce((s, a) => s + a, 0) / latestAmts.length)
        : 0;
      const priorAvgs = sortedMonthKeys
        .slice(0, -1)
        .slice(-5)
        .map((k) => {
          const amts = data.monthAmounts[k] ?? [];
          if (amts.length === 0) return null;
          return Math.round(amts.reduce((s, a) => s + a, 0) / amts.length);
        })
        .filter((x): x is number => x !== null)
        .sort((a, b) => a - b);
      if (priorAvgs.length >= 2 && latestAvg > 0) {
        const median = priorAvgs.length % 2 === 1
          ? priorAvgs[Math.floor(priorAvgs.length / 2)]!
          : Math.round((priorAvgs[priorAvgs.length / 2 - 1]! + priorAvgs[priorAvgs.length / 2]!) / 2);
        const deltaCents = latestAvg - median;
        const pctUp = median > 0 ? deltaCents / median : 0;
        // Threshold: 10% AND $1 — keeps tiny rounding bumps from firing.
        if (deltaCents >= 100 && pctUp >= 0.1) {
          priceChange = { prevCents: median, newCents: latestAvg, deltaCents, pctUp };
        }
      }
    }

    return {
      merchant, icon: data.icon, color: data.color, category: data.category,
      avgCents, monthlyFrequency: seenMonths / 6, lastDate: data.lastDate, seenThisMonth,
      frequencyMonths, frequencyDays, stale, priceChange,
    };
  }

  // Auto-detection happens in two passes:
  //   (1) Monthly: same merchant in 3+ of the last 6 months. Amount can
  //       drift (Netflix bumping $14.99 → $15.49 still counts).
  //   (2) Quarterly: same merchant, same dollar amount, in exactly two
  //       months that are 2-4 months apart. This catches Costco / domain
  //       renewals / quarterly insurance that the 3-of-6 rule misses.
  //
  // The quarterly pass also stamps an inferred frequencyMonths=3 onto
  // the row when the user hasn't set an override — so /app/forecast
  // correctly skips intermediate months.
  function looksQuarterly(monthAmounts: Record<string, number[]>): boolean {
    // Group amounts by dollar bucket per month.
    const monthsForAmount: Record<number, string[]> = {};
    for (const [mk, amts] of Object.entries(monthAmounts)) {
      for (const cents of amts) {
        const dollars = Math.floor(cents / 100);
        if (!monthsForAmount[dollars]) monthsForAmount[dollars] = [];
        monthsForAmount[dollars].push(mk);
      }
    }
    for (const months of Object.values(monthsForAmount)) {
      const unique = Array.from(new Set(months)).sort();
      if (unique.length < 2) continue;
      // Check that at least one PAIR of months is 2-4 months apart.
      for (let i = 0; i < unique.length - 1; i++) {
        for (let j = i + 1; j < unique.length; j++) {
          const a = unique[i]!, b = unique[j]!;
          const [ay, am] = a.split("-").map(Number) as [number, number];
          const [by, bm] = b.split("-").map(Number) as [number, number];
          const delta = Math.abs((by - ay) * 12 + (bm - am));
          if (delta >= 2 && delta <= 4) return true;
        }
      }
    }
    return false;
  }

  const autoDetected: Subscription[] = Object.entries(merchants)
    .filter(([merchant, data]) => {
      if (overrides.excludeSet.has(merchant)) return false;
      const seenMonths = priorMonthKeys.filter(m => data.monthAmounts[m]).length;
      if (seenMonths >= 3) return true;
      // Quarterly fallback — requires same-amount + 2-4 month gap.
      return looksQuarterly(data.monthAmounts);
    })
    .map((entry) => {
      const sub = toSub(entry);
      // If the user hasn't touched this merchant at all and it smells
      // quarterly, default the row to frequencyMonths=3 so the /mo
      // display + forecast treat it correctly.
      //
      // CRITICAL: only fire when the merchant has NO override of any
      // kind. The previous version checked only `frequencyByMerchant` —
      // but a user who explicitly picked "Monthly" persists as a
      // force_include row with frequency_months=null + frequency_days=null,
      // which isn't in frequencyByMerchant. That meant the inference
      // would silently re-stamp Quarterly over a deliberate Monthly
      // choice on every render — "save doesn't stick" for SoFi /
      // Protective Life / anything else billed quarterly in reality.
      const userHasExplicitOverride =
        overrides.forceIncludeSet.has(sub.merchant)
        || overrides.frequencyByMerchant.has(sub.merchant)
        || overrides.frequencyDaysByMerchant.has(sub.merchant)
        || overrides.excludeSet.has(sub.merchant);
      if (
        !userHasExplicitOverride
        && priorMonthKeys.filter(m => entry[1].monthAmounts[m]).length < 3
        && looksQuarterly(entry[1].monthAmounts)
      ) {
        sub.frequencyMonths = 3;
      }
      return sub;
    });

  // User-marked-as-subscription, even if heuristic missed them. Require
  // at least one transaction to map them to a row.
  const autoSet = new Set(autoDetected.map((s) => s.merchant));
  const forceIncluded: Subscription[] = Object.entries(merchants)
    .filter(([merchant]) => overrides.forceIncludeSet.has(merchant) && !autoSet.has(merchant))
    .map(toSub);

  const subscriptions: Subscription[] = [...autoDetected, ...forceIncluded]
    .sort((a, b) => b.avgCents - a.avgCents);

  // Monthly-equivalent total. Days-based cadences (weekly, biweekly) use
  // avgCents × (30.4375 / days). Months-based use avgCents / months. Stale
  // subs (likely cancelled) are excluded from the rollup — they still
  // appear in the list with a "Possibly cancelled" badge.
  const totalMonthly = subscriptions
    .filter((sub) => !sub.stale)
    .reduce((s, sub) => s + monthlyEquivalentCents(sub), 0);

  // Candidates the user might want to mark as subscriptions: any merchant
  // they've spent on at least once that isn't already on the list.
  const subscriptionMerchants = new Set(subscriptions.map((s) => s.merchant));
  const candidates = Object.entries(merchants)
    .filter(([m]) => !subscriptionMerchants.has(m))
    .map(([merchant, data]) => {
      const allAmounts = Object.values(data.monthAmounts).flat();
      const lastCents = allAmounts[allAmounts.length - 1] ?? 0;
      return { merchant, icon: data.icon, color: data.color, lastCents };
    })
    .sort((a, b) => a.merchant.localeCompare(b.merchant));

  // Excluded list — for the "currently hidden" surface so users can re-include.
  const excludedMerchants = Array.from(overrides.excludeSet).sort();

  // Proactive hint gating — fetch dismissed set + count actionable findings.
  // Stale wins over price-hike when both are present so the user sees the
  // more time-sensitive (= cancel-or-restore) finding first.
  const dismissedHints = await getDismissedHints(user.id, env);
  const priceHikeCount = subscriptions.filter((s) => s.priceChange && !s.stale).length;
  const staleCount     = subscriptions.filter((s) => s.stale).length;
  const showStaleHint    = staleCount > 0 && !dismissedHints.has(HINT_KEYS.staleSubscription);
  const showPriceHikeHint = !showStaleHint && priceHikeCount > 0 && !dismissedHints.has(HINT_KEYS.priceHikeDetected);

  return (
    <div className="max-w-3xl mx-auto px-4 sm:px-6 lg:px-8 py-8 space-y-6">
      <div>
        <p className="text-xs font-bold text-brand-gold uppercase tracking-widest mb-1">Subscriptions</p>
        <h1 className="text-2xl font-bold text-brand-black dark:text-white">
          Recurring Expenses
          <HelpHint label="How recurring detection works" learnMoreHref="/help/recurring-detection">
            Compound watches your transaction history for charges that repeat on a rhythm
            — monthly streaming, quarterly insurance, annual domains — and groups them so
            you can see your true fixed costs. We flag price hikes and merchants that
            stopped charging (likely cancelled) too.
          </HelpHint>
        </h1>
        <p className="text-sm text-slate-500 dark:text-slate-400 mt-1">
          Merchants that appear in 3+ of the last 6 months are tracked here.
        </p>
      </div>

      {/* First-time stale-subscription hint (preferred over price-hike when
          both are present — stale is more time-sensitive). */}
      {showStaleHint && (
        <ProactiveHint
          hintKey={HINT_KEYS.staleSubscription}
          tone="warning"
          title={`${staleCount} subscription${staleCount === 1 ? "" : "s"} stopped charging`}
          learnMoreHref="/help/recurring-detection"
        >
          {staleCount === 1 ? "A subscription hasn't" : "These subscriptions haven't"} charged within
          the expected cadence — likely cancelled or paused. Stale subs are excluded from your
          monthly total but stay on the list with a <strong>Possibly cancelled</strong> badge so you
          can confirm or restore.
        </ProactiveHint>
      )}

      {/* First-time price-hike hint. */}
      {showPriceHikeHint && (
        <ProactiveHint
          hintKey={HINT_KEYS.priceHikeDetected}
          tone="warning"
          title={`${priceHikeCount} subscription${priceHikeCount === 1 ? "" : "s"} just went up`}
          learnMoreHref="/help/recurring-detection"
        >
          {priceHikeCount === 1 ? "A subscription's" : "Some subscriptions'"} most recent charge is
          at least 10% AND $1 above the median of the last few months. Each affected row carries a
          price-change badge with the dollar delta, so you can decide whether to downgrade, cancel,
          or accept it.
        </ProactiveHint>
      )}

      <SubscriptionsClient
        subscriptions={subscriptions}
        totalMonthly={totalMonthly}
        candidates={candidates}
        excludedMerchants={excludedMerchants}
        forceIncludedMerchants={Array.from(overrides.forceIncludeSet)}
      />
    </div>
  );
}
