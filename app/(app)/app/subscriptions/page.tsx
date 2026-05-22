import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/auth/server";
import { getEnvAsync } from "@/lib/cf-context";
import { getHouseholdReadScope, householdScopeSql } from "@/lib/household";

export const metadata: Metadata = { title: "Subscriptions", robots: { index: false, follow: false } };

function fmt(cents: number) {
  return new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(cents / 100);
}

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
  };

  const subscriptions: Subscription[] = Object.entries(merchants)
    .filter(([, data]) => {
      const seenMonths = priorMonthKeys.filter(m => data.monthAmounts[m]);
      return seenMonths.length >= 3;
    })
    .map(([merchant, data]) => {
      const allAmounts = Object.values(data.monthAmounts).flat();
      const avgCents = Math.round(allAmounts.reduce((s, a) => s + a, 0) / allAmounts.length);
      const seenMonths = priorMonthKeys.filter(m => data.monthAmounts[m]).length;
      const seenThisMonth = !!(data.monthAmounts[currentMonthStart.slice(0, 7)]);
      return {
        merchant, icon: data.icon, color: data.color, category: data.category,
        avgCents, monthlyFrequency: seenMonths / 6, lastDate: data.lastDate, seenThisMonth,
      };
    })
    .sort((a, b) => b.avgCents - a.avgCents);

  const totalMonthly = subscriptions.reduce((s, sub) => s + sub.avgCents, 0);

  return (
    <div className="max-w-3xl mx-auto px-4 sm:px-6 lg:px-8 py-8 space-y-6">
      <div>
        <p className="text-xs font-bold text-brand-gold uppercase tracking-widest mb-1">Subscriptions</p>
        <h1 className="text-2xl font-bold text-brand-black dark:text-white">Recurring expenses</h1>
        <p className="text-sm text-slate-500 dark:text-slate-400 mt-1">
          Merchants that appear in 3+ of the last 6 months are tracked here.
        </p>
      </div>

      {subscriptions.length === 0 ? (
        <div className="bg-white dark:bg-gray-900 rounded-2xl shadow-sm p-8 text-center">
          <p className="text-slate-400 text-sm">No recurring expenses detected yet — needs at least 3 months of transaction history.</p>
          <Link href="/app/transactions" className="text-sm text-brand-green font-medium mt-3 inline-block hover:text-brand-gold transition-colors">
            Add transactions →
          </Link>
        </div>
      ) : (
        <>
          {/* Summary */}
          <div className="grid grid-cols-2 sm:grid-cols-3 gap-4">
            {[
              { label: "Subscriptions found", value: subscriptions.length.toString(), unit: "" },
              { label: "Est. monthly total", value: fmt(totalMonthly), unit: "/mo" },
              { label: "Est. annual total", value: fmt(totalMonthly * 12), unit: "/yr" },
            ].map(({ label, value }) => (
              <div key={label} className="bg-white dark:bg-gray-900 rounded-2xl shadow-sm px-5 py-4">
                <p className="text-xs text-slate-500 dark:text-slate-400 mb-1">{label}</p>
                <p className="text-xl font-bold text-brand-black dark:text-white">{value}</p>
              </div>
            ))}
          </div>

          {/* Subscription list */}
          <div className="bg-white dark:bg-gray-900 rounded-2xl shadow-sm overflow-hidden">
            <div className="divide-y divide-stone-100 dark:divide-gray-800">
              {subscriptions.map(sub => (
                <div key={sub.merchant} className="flex items-center gap-4 px-6 py-4">
                  <div
                    className="w-10 h-10 rounded-xl flex items-center justify-center text-lg shrink-0"
                    style={{ backgroundColor: `${sub.color}18` }}
                  >
                    {sub.icon}
                  </div>
                  <div className="flex-1 min-w-0">
                    <div className="flex items-center gap-2 flex-wrap">
                      <p className="text-sm font-semibold text-brand-black dark:text-white">{sub.merchant}</p>
                      {!sub.seenThisMonth && (
                        <span className="text-xs font-medium text-amber-600 bg-amber-50 dark:bg-amber-900/30 px-2 py-0.5 rounded-full">Due this month</span>
                      )}
                    </div>
                    <p className="text-xs text-slate-400 mt-0.5">
                      {sub.category} · Last charged {new Date(sub.lastDate + "T12:00:00").toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" })}
                    </p>
                  </div>
                  <div className="text-right shrink-0">
                    <p className="text-sm font-bold text-brand-black dark:text-white">{fmt(sub.avgCents)}<span className="text-xs font-normal text-slate-400">/mo</span></p>
                    <p className="text-xs text-slate-400">{fmt(sub.avgCents * 12)}/yr</p>
                  </div>
                </div>
              ))}
            </div>
          </div>

          <p className="text-xs text-slate-400 text-center">
            Based on average transaction amount over detected occurrences. Link your accounts via Plaid for automatic sync.
          </p>
        </>
      )}
    </div>
  );
}
