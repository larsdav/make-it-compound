import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/auth/server";
import { getEnvAsync } from "@/lib/cf-context";
import { getHouseholdReadScope, householdScopeSql } from "@/lib/household";
import { getRecurringOverridesForUser } from "@/lib/recurring-overrides";
import SubscriptionsClient from "./SubscriptionsClient";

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

  for (const t of txns) {
    const key = t.merchant_name || t.name || "";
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
     *  the "monthly" equivalent. */
    frequencyMonths: number;
  };

  const overrides = await getRecurringOverridesForUser(user.id, env);

  function toSub([merchant, data]: [string, MerchantData]): Subscription {
    const allAmounts = Object.values(data.monthAmounts).flat();
    const avgCents = Math.round(allAmounts.reduce((s, a) => s + a, 0) / allAmounts.length);
    const seenMonths = priorMonthKeys.filter(m => data.monthAmounts[m]).length;
    const seenThisMonth = !!(data.monthAmounts[currentMonthStart.slice(0, 7)]);
    const frequencyMonths = overrides.frequencyByMerchant.get(merchant) ?? 1;
    return {
      merchant, icon: data.icon, color: data.color, category: data.category,
      avgCents, monthlyFrequency: seenMonths / 6, lastDate: data.lastDate, seenThisMonth,
      frequencyMonths,
    };
  }

  // Auto-detected (3+ of 6 months) minus user-excluded.
  const autoDetected: Subscription[] = Object.entries(merchants)
    .filter(([merchant, data]) => {
      const seenMonths = priorMonthKeys.filter(m => data.monthAmounts[m]);
      return seenMonths.length >= 3 && !overrides.excludeSet.has(merchant);
    })
    .map(toSub);

  // User-marked-as-subscription, even if heuristic missed them. Require
  // at least one transaction to map them to a row.
  const autoSet = new Set(autoDetected.map((s) => s.merchant));
  const forceIncluded: Subscription[] = Object.entries(merchants)
    .filter(([merchant]) => overrides.forceIncludeSet.has(merchant) && !autoSet.has(merchant))
    .map(toSub);

  const subscriptions: Subscription[] = [...autoDetected, ...forceIncluded]
    .sort((a, b) => b.avgCents - a.avgCents);

  // Monthly-equivalent total: avgCents/frequencyMonths so a quarterly
  // $90 sub adds $30/mo, not $90/mo, to the household subscription bill.
  const totalMonthly = subscriptions.reduce(
    (s, sub) => s + Math.round(sub.avgCents / sub.frequencyMonths),
    0,
  );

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

  return (
    <div className="max-w-3xl mx-auto px-4 sm:px-6 lg:px-8 py-8 space-y-6">
      <div>
        <p className="text-xs font-bold text-brand-gold uppercase tracking-widest mb-1">Subscriptions</p>
        <h1 className="text-2xl font-bold text-brand-black dark:text-white">Recurring expenses</h1>
        <p className="text-sm text-slate-500 dark:text-slate-400 mt-1">
          Merchants that appear in 3+ of the last 6 months are tracked here.
        </p>
      </div>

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
