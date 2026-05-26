import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { getRequestUser } from "@/lib/auth/request-user";
import { getEnvAsync } from "@/lib/cf-context";
import { getCategoriesForScope } from "@/lib/categories-cache";
import { getHouseholdReadScope, householdScopeSql } from "@/lib/household";
import { getTransferCategoryIds, transferExclusionClause } from "@/lib/categories/system";
import SpendingCharts from "./SpendingChartsLazy";
import MonthlyReportButton from "./MonthlyReportButton";
import MerchantAvatar from "@/components/app/MerchantAvatar";

export const metadata: Metadata = {
  title: "Analytics",
  robots: { index: false, follow: false },
};

export default async function AnalyticsPage() {
  const user = await getRequestUser();
  if (!user) redirect("/auth/sign-in");
  const userId = user.id;
  const env = await getEnvAsync();

  const now = new Date();

  type MonthRange = { value: string; label: string; start: string; end: string };
  // Build last 6 months of date ranges (for labels + trend aggregation)
  const months: MonthRange[] = Array.from({ length: 6 }, (_, i) => {
    const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
    const year = d.getFullYear();
    const mon  = d.getMonth() + 1;
    return {
      value: `${year}-${String(mon).padStart(2, "0")}`,
      label: d.toLocaleDateString("en-US", { month: "short", year: "numeric" }),
      start: `${year}-${String(mon).padStart(2, "0")}-01`,
      end:   new Date(year, mon, 0).toISOString().split("T")[0] ?? "",
    };
  }).reverse();

  const yoyMonths: { label: string; start: string; end: string }[] = months.map(m => {
    const d = new Date(m.start);
    const year = d.getFullYear() - 1;
    const mon  = d.getMonth() + 1;
    return {
      label: m.label,
      start: `${year}-${String(mon).padStart(2, "0")}-01`,
      end:   new Date(year, mon, 0).toISOString().split("T")[0] ?? "",
    };
  });

  const sixMonthsAgo    = months[0]!.start;
  const yoySixMonthsAgo = yoyMonths[0]!.start;
  const yoySixMonthsEnd = yoyMonths[yoyMonths.length - 1]!.end;
  const currentMonthStart = months[months.length - 1]!.start;
  const currentMonthEnd   = months[months.length - 1]!.end;

  // Aggregate cash flow per month directly in SQLite — replaces the Supabase
  // RPC `cash_flow_by_month` that we used to call.
  type CashFlowRow = { month: string; income: number; expense: number };
  type CatSpendRaw = { amount_cents: number; category_id: string | null };
  type TrendRaw = { date: string; amount_cents: number; category_id: string | null };
  type RawCategory = { id: string; name: string; icon: string; color: string; is_income: number };

  const scope = await getHouseholdReadScope(userId, env);
  const transferIds = await getTransferCategoryIds(userId, env);
  const xSc = transferExclusionClause(transferIds);
  const sc1 = householdScopeSql(scope, "user_id");
  const sc2 = householdScopeSql(scope, "user_id");
  const sc3 = householdScopeSql(scope, "user_id");
  const sc4 = householdScopeSql(scope, "user_id");
  const sc5 = householdScopeSql(scope, "user_id");
  const sc5b = householdScopeSql(scope, "user_id");

  const [cashFlowAgg, yoyCashFlowAgg, catSpendRes, trendRes, accountsRes, cachedCategories, merchantRowsRes] = await Promise.all([
    env.DB_LEDGER
      .prepare(
        `SELECT substr(date,1,7) AS month,
                COALESCE(SUM(CASE WHEN amount_cents < 0 THEN -amount_cents ELSE 0 END), 0) AS income,
                COALESCE(SUM(CASE WHEN amount_cents > 0 THEN  amount_cents ELSE 0 END), 0) AS expense
         FROM transactions
         WHERE ${sc1.whereClause} AND date >= ? AND date <= ?${xSc.sql}
         GROUP BY substr(date,1,7)`,
      )
      .bind(...sc1.binds, sixMonthsAgo, months[months.length - 1]!.end, ...xSc.binds)
      .all<CashFlowRow>(),
    env.DB_LEDGER
      .prepare(
        `SELECT substr(date,1,7) AS month,
                COALESCE(SUM(CASE WHEN amount_cents < 0 THEN -amount_cents ELSE 0 END), 0) AS income,
                COALESCE(SUM(CASE WHEN amount_cents > 0 THEN  amount_cents ELSE 0 END), 0) AS expense
         FROM transactions
         WHERE ${sc2.whereClause} AND date >= ? AND date <= ?${xSc.sql}
         GROUP BY substr(date,1,7)`,
      )
      .bind(...sc2.binds, yoySixMonthsAgo, yoySixMonthsEnd, ...xSc.binds)
      .all<CashFlowRow>(),
    env.DB_LEDGER
      .prepare(
        `SELECT amount_cents, category_id FROM transactions
         WHERE ${sc3.whereClause} AND date >= ? AND date <= ? AND amount_cents > 0${xSc.sql}`,
      )
      .bind(...sc3.binds, currentMonthStart, currentMonthEnd, ...xSc.binds)
      .all<CatSpendRaw>(),
    env.DB_LEDGER
      .prepare(
        `SELECT date, amount_cents, category_id FROM transactions
         WHERE ${sc4.whereClause} AND date >= ? AND amount_cents > 0${xSc.sql}
         LIMIT 2000`,
      )
      .bind(...sc4.binds, sixMonthsAgo, ...xSc.binds)
      .all<TrendRaw>(),
    env.DB_CORE
      .prepare(
        // Exclude accounts whose Plaid Item is disconnected so trend
        // lines don't carry a removed bank's last-known balance forward.
        `SELECT type, current_balance_cents FROM accounts
         WHERE ${sc5.whereClause}
           AND (plaid_item_id IS NULL
                OR plaid_item_id NOT IN (
                  SELECT id FROM plaid_items WHERE ${sc5b.whereClause} AND status = 'disconnected'
                ))`,
      )
      .bind(...sc5.binds, ...sc5b.binds)
      .all<{ type: string; current_balance_cents: number }>(),
    getCategoriesForScope(scope.userIds, env),
    // Last 30 days of spend rows for top-merchant aggregation. Pulled
    // raw so we can group by normalized merchant name on the server.
    env.DB_LEDGER
      .prepare(
        `SELECT name, merchant_name, amount_cents, merchant_logo_url
         FROM transactions
         WHERE ${sc1.whereClause} AND date >= ? AND amount_cents > 0${xSc.sql}
         LIMIT 5000`,
      )
      .bind(...sc1.binds, currentMonthStart, ...xSc.binds)
      .all<{ name: string; merchant_name: string | null; amount_cents: number; merchant_logo_url: string | null }>(),
  ]);

  const cashFlowRows = cashFlowAgg.results ?? [];
  const yoyCashFlowRows = yoyCashFlowAgg.results ?? [];
  const accounts = accountsRes.results ?? [];

  // Hydrate categories onto the spend + trend rows. Categories already
  // come pre-shaped from getCategoriesForUser (KV-cached).
  const catById = new Map(
    cachedCategories.map((c) => [c.id, {
      name: c.name, icon: c.icon, color: c.color, is_income: c.is_income,
    }]),
  );
  const attachCat = <T extends { category_id: string | null }>(r: T) => ({
    ...r,
    categories: r.category_id ? catById.get(r.category_id) ?? null : null,
  });
  const catSpendRows = (catSpendRes.results ?? []).map(attachCat);
  const trendRows = (trendRes.results ?? []).map(attachCat);

  // ── Cash flow by month ────────────────────────────────────────
  // Falls back to client-side if RPC not yet deployed
  const cashFlow = months.map((m) => {
    const row = cashFlowRows.find((r) => r.month === m.value) ?? { income: 0, expense: 0 };
    return { month: m.label, income: row.income, expense: row.expense, net: row.income - row.expense };
  });

  const yoyCashFlow = yoyMonths.map((m) => {
    const row = yoyCashFlowRows.find((r) => r.month === m.start.slice(0, 7)) ?? { income: 0, expense: 0 };
    return { month: m.label, income: row.income, expense: row.expense, net: row.income - row.expense };
  });

  // ── Spending by category (current month) ─────────────────────
  const spendByCat: Record<string, { name: string; icon: string; color: string; total: number }> = {};
  for (const t of catSpendRows) {
    const cat = t.categories;
    if (!cat || cat.is_income || !t.category_id) continue;
    if (!spendByCat[t.category_id]) spendByCat[t.category_id] = { name: cat.name, icon: cat.icon, color: cat.color, total: 0 };
    spendByCat[t.category_id]!.total += t.amount_cents;
  }
  const topCategories = Object.values(spendByCat).sort((a, b) => b.total - a.total).slice(0, 10);

  // ── Month-over-month trend for top 5 categories ───────────────
  const top5Cats = topCategories.slice(0, 5);
  const trendTxns = trendRows;
  const trendData = months.map(m => {
    const row: Record<string, number | string> = { month: m.label };
    const monthTxns = trendTxns.filter(t => t.date >= m.start && t.date <= m.end);
    for (const cat of top5Cats) {
      row[cat.name] = monthTxns
        .filter(t => {
          const tc = (Array.isArray(t.categories) ? t.categories[0] : t.categories) as { name: string } | null | undefined;
          return tc?.name === cat.name;
        })
        .reduce((s, t) => s + t.amount_cents, 0);
    }
    return row;
  });

  // ── Average monthly spend per category (last 6 months) ───────
  const avgByCat: Record<string, { name: string; icon: string; color: string; avg: number }> = {};
  for (const t of trendTxns) {
    const cat = t.categories;
    if (!cat || cat.is_income || !t.category_id) continue;
    if (!avgByCat[t.category_id]) avgByCat[t.category_id] = { name: cat.name, icon: cat.icon, color: cat.color, avg: 0 };
    avgByCat[t.category_id]!.avg += t.amount_cents;
  }
  const avgCategories = Object.values(avgByCat)
    .map(c => ({ ...c, avg: Math.round(c.avg / 6) }))
    .sort((a, b) => b.avg - a.avg)
    .slice(0, 10);

  // ── Savings rate by month ─────────────────────────────────────
  const savingsRate = cashFlow.map(m => ({
    month: m.month,
    income: m.income,
    expense: m.expense,
    savings: m.income - m.expense,
    rate: m.income > 0 ? Math.round(((m.income - m.expense) / m.income) * 100) : null,
  }));

  // ── Top merchants this month (normalized merchant key) ──────────
  // Groups jittered merchant names together via lib/merchants/normalize.
  // Picks the best logo + display name from the most recent occurrence.
  const { normalizeMerchant } = await import("@/lib/merchants/normalize");
  type MerchantAgg = { display: string; cents: number; count: number; logoUrl: string | null };
  const merchantBucket: Record<string, MerchantAgg> = {};
  for (const r of merchantRowsRes.results ?? []) {
    const raw = r.merchant_name || r.name;
    const key = normalizeMerchant(raw);
    if (!key) continue;
    if (!merchantBucket[key]) merchantBucket[key] = { display: raw, cents: 0, count: 0, logoUrl: r.merchant_logo_url ?? null };
    merchantBucket[key]!.cents += r.amount_cents;
    merchantBucket[key]!.count += 1;
    if (!merchantBucket[key]!.logoUrl && r.merchant_logo_url) {
      merchantBucket[key]!.logoUrl = r.merchant_logo_url;
    }
  }
  const topMerchants = Object.values(merchantBucket)
    .sort((a, b) => b.cents - a.cents)
    .slice(0, 10);
  const topMerchantsTotal = topMerchants.reduce((s, m) => s + m.cents, 0);

  // ── Net worth for PDF report ──────────────────────────────────
  const totalAssets = (accounts ?? []).filter(a => a.type === "depository" || a.type === "investment").reduce((s, a) => s + a.current_balance_cents, 0);
  const totalDebt   = (accounts ?? []).filter(a => a.type === "credit" || a.type === "loan").reduce((s, a) => s + Math.abs(a.current_balance_cents), 0);
  const currentMonth = months[months.length - 1]!;
  const currentCashFlow = cashFlow[cashFlow.length - 1];

  const reportData = {
    month: currentMonth.label,
    netWorth: totalAssets - totalDebt,
    totalAssets,
    totalDebt,
    totalIncome: currentCashFlow?.income ?? 0,
    totalSpent: currentCashFlow?.expense ?? 0,
    totalBudgeted: 0,
    savingsRate: savingsRate[savingsRate.length - 1]?.rate ?? null,
    topCategories: topCategories.slice(0, 5),
    cashFlow,
  };

  return (
    <div className="max-w-4xl mx-auto px-4 sm:px-6 lg:px-8 py-8 space-y-8">
      <div className="flex items-start justify-between flex-wrap gap-4">
        <div>
          <p className="text-xs font-bold text-brand-gold uppercase tracking-widest mb-1">Analytics</p>
          <h1 className="text-2xl font-bold text-brand-black dark:text-white">Spending insights</h1>
        </div>
        <MonthlyReportButton data={reportData} />
      </div>

      <SpendingCharts
        cashFlow={cashFlow}
        yoyCashFlow={yoyCashFlow}
        topCategories={topCategories}
        trendData={trendData}
        top5Cats={top5Cats}
        avgCategories={avgCategories}
        savingsRate={savingsRate}
      />

      {/* ── Top merchants this month ──
          Aggregated by normalized merchant key so "AMZN MKTP US*1A2B3"
          and "*9X8Y7" collapse into one Amazon row. Shows the logo when
          we have one (Plaid or Clearbit fallback). */}
      {topMerchants.length > 0 && (
        <div className="bg-white dark:bg-gray-900 rounded-2xl shadow-sm dark:shadow-none p-5 sm:p-6">
          <div className="flex items-baseline justify-between mb-4">
            <div>
              <p className="text-xs font-bold uppercase tracking-widest text-brand-gold mb-1">Top merchants</p>
              <h2 className="text-base font-bold text-brand-black dark:text-white">This month</h2>
            </div>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              {(new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" })).format(topMerchantsTotal / 100)} total
            </p>
          </div>
          <ul className="space-y-2">
            {topMerchants.map((m) => {
              const pct = topMerchantsTotal > 0 ? (m.cents / topMerchantsTotal) * 100 : 0;
              return (
                <li key={m.display} className="flex items-center gap-3">
                  <MerchantAvatar logoUrl={m.logoUrl} icon="🏷️" color={null} size="sm" />
                  <div className="flex-1 min-w-0">
                    <div className="flex items-baseline justify-between gap-2 mb-1">
                      <p className="text-sm font-medium text-brand-black dark:text-white truncate">{m.display}</p>
                      <p className="text-sm font-semibold text-brand-black dark:text-white tabular-nums shrink-0">
                        {(new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" })).format(m.cents / 100)}
                      </p>
                    </div>
                    <div className="flex items-center gap-2">
                      <div className="flex-1 h-1 rounded-full bg-stone-100 dark:bg-gray-800">
                        <div className="h-1 rounded-full bg-brand-green" style={{ width: `${Math.min(pct, 100)}%` }} />
                      </div>
                      <span className="text-xs text-slate-400 dark:text-slate-500 tabular-nums w-16 text-right">
                        {m.count} {m.count === 1 ? "txn" : "txns"}
                      </span>
                    </div>
                  </div>
                </li>
              );
            })}
          </ul>
        </div>
      )}
    </div>
  );
}
