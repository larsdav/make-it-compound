import type { Metadata } from "next";
import { redirect } from "next/navigation";
import Link from "next/link";
import { createClient } from "@/lib/auth/server";
import { getRequestProfile } from "@/lib/auth/request-profile";
import { getEnvAsync } from "@/lib/cf-context";
import { ledgerForUser } from "@/lib/db/ledger";
import { getHouseholdReadScope, householdScopeSql } from "@/lib/household";
import { getRecurringOverridesForUser } from "@/lib/recurring-overrides";
import { getRecurringBillsForUser } from "@/lib/recurring";
import { normalizeMerchant } from "@/lib/merchants/normalize";
import SubscriptionsClient from "./SubscriptionsClient";
import HelpHint from "@/components/ui/HelpHint";
import ProactiveHint from "@/components/app/ProactiveHint";
import { getDismissedHints, HINT_KEYS } from "@/lib/hints";
import PageShell from "@/components/app/PageShell";
import PageHeader from "@/components/app/PageHeader";

/** Days in a calendar month (averaged) — used for days→monthly conversion. */
const DAYS_PER_MONTH = 30.4375;

/**
 * Monthly-equivalent cost for a subscription. Days-based cadence (weekly,
 * biweekly) scales by 30.4375/days; months-based scales by 1/months.
 * Kept here so the totals math is identical to what the client renders.
 */
function monthlyEquivalentCents(sub: { avgCents: number; expectedCents: number | null; frequencyMonths: number; frequencyDays: number | null }): number {
  // User-pinned expected amount wins over computed average. Lets the user
  // assert "this is $X/charge" so the rollup totals match their mental model.
  const baseCents = sub.expectedCents ?? sub.avgCents;
  if (sub.frequencyDays && sub.frequencyDays > 0) {
    return Math.round(baseCents * (DAYS_PER_MONTH / sub.frequencyDays));
  }
  const months = sub.frequencyMonths > 0 ? sub.frequencyMonths : 1;
  return Math.round(baseCents / months);
}

export const metadata: Metadata = { title: "Subscriptions", robots: { index: false, follow: false } };

export default async function SubscriptionsPage() {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) redirect("/login");
  const env = await getEnvAsync();

  // Pull tz from the middleware-stamped profile header when available so
  // we can kick off `bills` immediately. Falls back to D1 if the header
  // isn't there.
  const cachedProfile = await getRequestProfile();
  const tzPromise: Promise<string | null> = cachedProfile
    ? Promise.resolve(cachedProfile.preferredTimezone)
    : env.DB_CORE
        .prepare("SELECT preferred_timezone FROM profiles WHERE id = ? LIMIT 1")
        .bind(user.id)
        .first<{ preferred_timezone: string | null }>()
        .then((r) => r?.preferred_timezone ?? null);

  // Kick off every independent fetch up front. `bills` depends on tz, and
  // the candidates query depends on `scope`; everything else
  // (overrides, dismissedHints) is independent and can race the chain.
  const scopePromise         = getHouseholdReadScope(user.id, env);
  const overridesPromise     = getRecurringOverridesForUser(user.id, env);
  const dismissedHintsPromise = getDismissedHints(user.id, env);

  const tz = await tzPromise;
  // Source of truth for the recurring list. Same KV-cached lib that
  // backs /app/bills + /app/forecast — guarantees the two views can't
  // drift on grouping, variable-spend filtering, or category-aware
  // threshold rules.
  const billsPromise = getRecurringBillsForUser(user.id, env, tz);
  const bills = await billsPromise;

  // Map the RecurringBill shape onto the Subscription shape the client
  // component already expects. Adds avgCents (== per-charge typical) and
  // keeps the priceChange/stale fields the lib now computes.
  const subscriptions = bills
    .map((b) => ({
      merchant:         b.merchant,
      icon:             b.icon,
      color:            b.color,
      category:         b.category,
      avgCents:         b.typicalCents,
      monthlyFrequency: b.monthlyFrequency,
      lastDate:         b.lastDate,
      seenThisMonth:    b.seenThisMonth,
      frequencyMonths:  b.frequencyMonths,
      frequencyDays:    b.frequencyDays,
      stale:            b.stale,
      priceChange:      b.priceChange,
      expectedCents:    b.expectedCents,
      tolerancePct:     b.tolerancePct,
      amountOutOfBand:  b.amountOutOfBand,
      plaidStatus:      b.plaidStatus,
    }))
    .sort((a, b) => b.avgCents - a.avgCents);

  // Monthly-equivalent total. Stale subs (likely cancelled) are excluded
  // from the rollup — they still appear in the list with a "Possibly
  // cancelled" badge.
  const totalMonthly = subscriptions
    .filter((sub) => !sub.stale)
    .reduce((s, sub) => s + monthlyEquivalentCents(sub), 0);

  // Candidates: merchants the user has spent on at least once but that
  // aren't currently on the subscription list. We only need merchant
  // name + a representative icon/color + the last charge amount, so a
  // single small query is enough — no need to re-do recurring detection
  // here.
  const sixMonthsAgo = (() => {
    const d = new Date();
    d.setUTCMonth(d.getUTCMonth() - 6, 1);
    return d.toISOString().slice(0, 10);
  })();

  const scope = await scopePromise;
  const txnSc = householdScopeSql(scope, "user_id");

  interface CandTxn { date: string; amount_cents: number; merchant_name: string | null; name: string; category_id: string | null }
  const txnsRes = await ledgerForUser(user.id, env)
    .prepare(
      `SELECT date, amount_cents, merchant_name, name, category_id
       FROM transactions
       WHERE ${txnSc.whereClause} AND date >= ? AND amount_cents > 0
       ORDER BY date DESC LIMIT 3000`,
    )
    .bind(...txnSc.binds, sixMonthsAgo)
    .all<CandTxn>();
  const txnRows = txnsRes.results ?? [];

  // Hydrate categories for icon/color on candidate rows.
  const catIds = Array.from(new Set(txnRows.map((t) => t.category_id).filter((x): x is string => !!x)));
  const catMap = new Map<string, { icon: string; color: string }>();
  if (catIds.length > 0) {
    const ph = catIds.map(() => "?").join(",");
    const catRes = await env.DB_CORE
      .prepare(`SELECT id, icon, color FROM categories WHERE id IN (${ph})`)
      .bind(...catIds)
      .all<{ id: string; icon: string; color: string }>();
    for (const c of catRes.results ?? []) catMap.set(c.id, { icon: c.icon, color: c.color });
  }

  // Group by normalized merchant key so what the candidate picker offers
  // matches what overrides write (overrides are pre-normalized). The
  // subscriptions list (bills.merchant) holds the display string, so to
  // exclude already-listed merchants we have to normalize the bill
  // merchant too.
  const subscribedKeys = new Set(subscriptions.map((s) => normalizeMerchant(s.merchant)));
  type Cand = { merchant: string; icon: string; color: string; lastCents: number; lastDate: string };
  const candMap = new Map<string, Cand>();
  for (const t of txnRows) {
    const raw = t.merchant_name || t.name || "";
    const key = normalizeMerchant(raw);
    if (!key || subscribedKeys.has(key)) continue;
    const existing = candMap.get(key);
    if (!existing || t.date > existing.lastDate) {
      const cat = t.category_id ? catMap.get(t.category_id) : undefined;
      candMap.set(key, {
        merchant:  key,
        icon:      cat?.icon  ?? "💳",
        color:     cat?.color ?? "#94a3b8",
        lastCents: t.amount_cents,
        lastDate:  t.date,
      });
    }
  }
  const candidates = Array.from(candMap.values())
    .map(({ merchant, icon, color, lastCents }) => ({ merchant, icon, color, lastCents }))
    .sort((a, b) => a.merchant.localeCompare(b.merchant));

  const overrides = await overridesPromise;
  const excludedMerchants = Array.from(overrides.excludeSet).sort();

  // Proactive hint gating — fetch dismissed set + count actionable findings.
  // Stale wins over price-hike when both are present so the user sees the
  // more time-sensitive (= cancel-or-restore) finding first.
  const dismissedHints = await dismissedHintsPromise;
  const priceHikeCount = subscriptions.filter((s) => s.priceChange && !s.stale).length;
  const staleCount     = subscriptions.filter((s) => s.stale).length;
  const showStaleHint    = staleCount > 0 && !dismissedHints.has(HINT_KEYS.staleSubscription);
  const showPriceHikeHint = !showStaleHint && priceHikeCount > 0 && !dismissedHints.has(HINT_KEYS.priceHikeDetected);

  return (
    <PageShell width="standard" className="space-y-6">
      <PageHeader
        eyebrow="Planning"
        title={
          <>
            Recurring Expenses
            <HelpHint label="How recurring detection works" learnMoreHref="/help/recurring-detection">
              Compound watches your transaction history for charges that repeat on a rhythm
              — monthly streaming, quarterly insurance, annual domains — and groups them so
              you can see your true fixed costs. We flag price hikes and merchants that
              stopped charging (likely cancelled) too.
            </HelpHint>
          </>
        }
        description={
          <>
            Merchants that appear in 3+ of the last 6 months are tracked here — or just 2 for
            obvious subscription categories like streaming and utilities.{" "}
            <Link href="/app/bills" className="text-brand-green hover:text-brand-gold underline-offset-2 hover:underline">
              See these on a calendar →
            </Link>
          </>
        }
      />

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
    </PageShell>
  );
}
