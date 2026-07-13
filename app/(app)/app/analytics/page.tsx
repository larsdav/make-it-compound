import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { getRequestUser } from "@/lib/auth/request-user";
import { getEnvAsync } from "@/lib/cf-context";
import { ledgerForUser } from "@/lib/db/ledger";
import { getCategoriesForScope } from "@/lib/categories-cache";
import { getHouseholdReadScope, householdScopeSql } from "@/lib/household";
import { getCashflowExcludedCategoryIdsForUsers, transferExclusionClause } from "@/lib/categories/system";
import { loadSplitsInRange } from "@/lib/transactions/splits";
import { normalizeMerchant } from "@/lib/merchants/normalize";
import { resolveGrossSavings } from "@/lib/savings/rate";
import { suggestPretaxAccounts } from "@/lib/savings/detect-pretax";
import RealSavingsRateCard from "@/components/app/RealSavingsRateCard";
import { getRecurringBillsForUser } from "@/lib/recurring";
import SpendingCharts from "./SpendingChartsLazy";
import MonthlyReportButton from "./MonthlyReportButton";
import MerchantRangeToggle from "./MerchantRangeToggle";
import MerchantAvatar from "@/components/app/MerchantAvatar";
import CashflowSankey from "@/components/app/CashflowSankey";
import PageShell from "@/components/app/PageShell";
import PageHeader from "@/components/app/PageHeader";
import { fmtCents as fmtc } from "@/lib/format";
import Card from "@/components/ui/Card";
import MethodLensCard from "@/components/analytics/MethodLensCard";
import { computeMethodLens } from "@/lib/budget-methods/analytics-lens";

export const metadata: Metadata = {
  title: "Analytics",
  robots: { index: false, follow: false },
};

export default async function AnalyticsPage({
  searchParams,
}: {
  searchParams: Promise<{ merchants?: string }>;
}) {
  const user = await getRequestUser();
  if (!user) redirect("/login");
  const userId = user.id;
  const env = await getEnvAsync();

  const { merchants } = await searchParams;
  const merchantRange: "month" | "90d" | "year" =
    merchants === "year" ? "year" : merchants === "90d" ? "90d" : "month";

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

  const scope = await getHouseholdReadScope(userId, env);
  const transferIds = await getCashflowExcludedCategoryIdsForUsers(scope.userIds, env);
  const xSc = transferExclusionClause(transferIds);
  const sc1 = householdScopeSql(scope, "user_id");
  const sc2 = householdScopeSql(scope, "user_id");
  const sc3 = householdScopeSql(scope, "user_id");
  const sc4 = householdScopeSql(scope, "user_id");
  const sc6 = householdScopeSql(scope, "user_id");
  const sc7 = householdScopeSql(scope, "user_id");
  const sc8 = householdScopeSql(scope, "user_id");

  // ── Top-merchant period bounds ─────────────────────────────────
  // Window driven by ?merchants=month|90d|year (default month). Prior
  // window is the immediately preceding span of the same length, used
  // for the MoM/PoP delta indicator.
  function pad(n: number): string { return String(n).padStart(2, "0"); }
  function iso(d: Date): string { return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; }
  let merchantStart: string;
  let merchantEnd:   string;
  let merchantPrevStart: string;
  let merchantPrevEnd:   string;
  let merchantRangeLabel: string;
  if (merchantRange === "year") {
    merchantStart = `${now.getFullYear()}-01-01`;
    merchantEnd   = iso(now);
    merchantPrevStart = `${now.getFullYear() - 1}-01-01`;
    merchantPrevEnd   = `${now.getFullYear() - 1}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
    merchantRangeLabel = "This year";
  } else if (merchantRange === "90d") {
    const start = new Date(now); start.setDate(start.getDate() - 90);
    const prevStart = new Date(start); prevStart.setDate(prevStart.getDate() - 90);
    merchantStart = iso(start);
    merchantEnd   = iso(now);
    merchantPrevStart = iso(prevStart);
    merchantPrevEnd   = iso(new Date(start.getTime() - 86_400_000));
    merchantRangeLabel = "Last 90 days";
  } else {
    merchantStart = currentMonthStart;
    merchantEnd   = currentMonthEnd;
    // Prior month boundaries.
    const prevMonth = new Date(now.getFullYear(), now.getMonth() - 1, 1);
    merchantPrevStart = `${prevMonth.getFullYear()}-${pad(prevMonth.getMonth() + 1)}-01`;
    merchantPrevEnd   = iso(new Date(now.getFullYear(), now.getMonth(), 0));
    merchantRangeLabel = "This Month";
  }

  // Independent of every aggregate below (needs only env + userId) — start it
  // now so it resolves in parallel instead of serially at the tail.
  const methodLensPromise = computeMethodLens(env, userId).catch(() => null);

  // Same-point-last-month bounds for the header comparison: last month's
  // spend through the SAME day-of-month as today (clamped to the shorter
  // month's length) — a raw full-month total is misleading mid-month.
  const samePointPrev = new Date(now.getFullYear(), now.getMonth() - 1, 1);
  const daysInPrevMonth = new Date(now.getFullYear(), now.getMonth(), 0).getDate();
  const samePointPrevEnd = `${samePointPrev.getFullYear()}-${pad(samePointPrev.getMonth() + 1)}-${pad(Math.min(now.getDate(), daysInPrevMonth))}`;
  const samePointPrevStart = `${samePointPrev.getFullYear()}-${pad(samePointPrev.getMonth() + 1)}-01`;
  const prevMonthName = samePointPrev.toLocaleDateString("en-US", { month: "long" });

  const [cashFlowAgg, yoyCashFlowAgg, catSpendRes, trendRes, cachedCategories, merchantRowsRes, merchantPrevRes, samePointPrevRes] = await Promise.all([
    ledgerForUser(userId, env)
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
    ledgerForUser(userId, env)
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
    ledgerForUser(userId, env)
      .prepare(
        `SELECT amount_cents, category_id FROM transactions
         WHERE ${sc3.whereClause} AND date >= ? AND date <= ? AND amount_cents > 0${xSc.sql}`,
      )
      .bind(...sc3.binds, currentMonthStart, currentMonthEnd, ...xSc.binds)
      .all<CatSpendRaw>(),
    ledgerForUser(userId, env)
      .prepare(
        `SELECT date, amount_cents, category_id FROM transactions
         WHERE ${sc4.whereClause} AND date >= ? AND amount_cents > 0${xSc.sql}
         LIMIT 2000`,
      )
      .bind(...sc4.binds, sixMonthsAgo, ...xSc.binds)
      .all<TrendRaw>(),
    getCategoriesForScope(scope.userIds, env),
    // Top-merchant aggregation. Group key prefers the Enrich `entity_id`
    // (stable across description jitter) and falls back to the raw
    // descriptor for merchants Enrich hasn't yet classified. Pairs
    // "AMZN MKTP US*1A2B3" and "AMZN MKTP US*9X8Y7" into a single bar
    // automatically without needing the JS-side normalize pass below.
    // The display string is the cleaned name when we have it, else the
    // raw — same precedence as the transactions page.
    ledgerForUser(userId, env)
      .prepare(
        `SELECT COALESCE(merchant_entity_id, COALESCE(NULLIF(merchant_name, ''), name)) AS group_key,
                COALESCE(MAX(merchant_name_normalized),
                         COALESCE(NULLIF(merchant_name, ''), name))                     AS display,
                SUM(amount_cents) AS cents,
                COUNT(*)          AS count,
                MAX(merchant_logo_url) AS logo_url
         FROM transactions
         WHERE ${sc6.whereClause} AND date >= ? AND date <= ? AND amount_cents > 0${xSc.sql}
         GROUP BY group_key
         ORDER BY cents DESC
         LIMIT 500`,
      )
      .bind(...sc6.binds, merchantStart, merchantEnd, ...xSc.binds)
      .all<{ group_key: string; display: string; cents: number; count: number; logo_url: string | null }>(),
    // Same aggregation for the prior period — feeds the MoM/PoP delta
    // chip on each top-merchant row. Same group_key shape so deltas
    // align correctly across periods.
    ledgerForUser(userId, env)
      .prepare(
        `SELECT COALESCE(merchant_entity_id, COALESCE(NULLIF(merchant_name, ''), name)) AS group_key,
                COALESCE(MAX(merchant_name_normalized),
                         COALESCE(NULLIF(merchant_name, ''), name))                     AS display,
                SUM(amount_cents) AS cents
         FROM transactions
         WHERE ${sc7.whereClause} AND date >= ? AND date <= ? AND amount_cents > 0${xSc.sql}
         GROUP BY group_key
         ORDER BY cents DESC
         LIMIT 500`,
      )
      .bind(...sc7.binds, merchantPrevStart, merchantPrevEnd, ...xSc.binds)
      .all<{ group_key: string; display: string; cents: number }>(),
    // Header comparison: spend through the same day of LAST month.
    ledgerForUser(userId, env)
      .prepare(
        `SELECT COALESCE(SUM(amount_cents), 0) AS cents FROM transactions
         WHERE ${sc8.whereClause} AND date >= ? AND date <= ? AND amount_cents > 0${xSc.sql}`,
      )
      .bind(...sc8.binds, samePointPrevStart, samePointPrevEnd, ...xSc.binds)
      .first<{ cents: number }>(),
  ]);

  const cashFlowRows = cashFlowAgg.results ?? [];
  const yoyCashFlowRows = yoyCashFlowAgg.results ?? [];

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

  // Splits: the parent transaction has category_id=NULL (filtered out
  // below) so without this round-trip the split's dollars vanish from
  // top-categories + the 6-month trend chart. loadSplitsInRange joins
  // the cross-DB transactions↔transaction_splits relationship for us.
  const [catSplitRows, trendSplitRows] = await Promise.all([
    loadSplitsInRange(env, scope.userIds, currentMonthStart, currentMonthEnd),
    loadSplitsInRange(env, scope.userIds, sixMonthsAgo, months[0]!.end),
  ]);
  const transferIdSet = new Set(transferIds);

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
  // Fold split shares into the same buckets.
  for (const s of catSplitRows) {
    if (!s.category_id) continue;
    if (transferIdSet.has(s.category_id)) continue;
    const cat = catById.get(s.category_id);
    if (!cat || cat.is_income) continue;
    if (!spendByCat[s.category_id]) spendByCat[s.category_id] = { name: cat.name, icon: cat.icon, color: cat.color, total: 0 };
    spendByCat[s.category_id]!.total += s.amount_cents;
  }
  const topCategories = Object.values(spendByCat).sort((a, b) => b.total - a.total).slice(0, 10);

  // ── Month-over-month trend for top 5 categories ───────────────
  const top5Cats = topCategories.slice(0, 5);
  const trendTxns = trendRows;
  const trendData = months.map(m => {
    const row: Record<string, number | string> = { month: m.label };
    const monthTxns = trendTxns.filter(t => t.date >= m.start && t.date <= m.end);
    const monthSplits = trendSplitRows.filter(s => s.date >= m.start && s.date <= m.end);
    for (const cat of top5Cats) {
      const txnSum = monthTxns
        .filter(t => {
          const tc = (Array.isArray(t.categories) ? t.categories[0] : t.categories) as { name: string } | null | undefined;
          return tc?.name === cat.name;
        })
        .reduce((s, t) => s + t.amount_cents, 0);
      const splitSum = monthSplits
        .filter(s => {
          if (!s.category_id || transferIdSet.has(s.category_id)) return false;
          const c = catById.get(s.category_id);
          return c?.name === cat.name && !c?.is_income;
        })
        .reduce((s, r) => s + r.amount_cents, 0);
      row[cat.name] = txnSum + splitSum;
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
  for (const s of trendSplitRows) {
    if (!s.category_id) continue;
    if (transferIdSet.has(s.category_id)) continue;
    const cat = catById.get(s.category_id);
    if (!cat || cat.is_income) continue;
    if (!avgByCat[s.category_id]) avgByCat[s.category_id] = { name: cat.name, icon: cat.icon, color: cat.color, avg: 0 };
    avgByCat[s.category_id]!.avg += s.amount_cents;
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

  // True (gross) savings rate via the shared resolver — the single source of
  // truth that folds in the blended trailing window, pre-paycheck saving
  // (401k/match/HSA), earmarked saving/investing transfers, and declared
  // gross/take-home. Reports' FI card calls the same helper so the two can't
  // drift. We deliberately let the resolver run its OWN cash-flow query rather
  // than passing our `cashFlowRows`: the resolver's query filters
  // `excluded_from_rate = 0` (user-marked one-offs, migration 0067) while the
  // chart above intentionally shows ALL spending — so the rate ignores a
  // flagged emergency expense even though the chart still plots it.
  const {
    breakdown: grossBreakdown,
    netRate: trailingRate,
    months: trailingMonths,
    pretaxHasData,
  } = await resolveGrossSavings(userId, env);
  // Only need the linked-account nudge when there's nothing declared yet.
  const pretaxNudge = pretaxHasData ? null : await suggestPretaxAccounts(userId, env);

  // ── Top Merchants (selected range) ──────────────────────────────
  // SQL already grouped by the raw merchant descriptor; this pass
  // collapses Plaid jitter (`AMZN MKTP US*1A2B3` vs `*9X8Y7`) via the
  // shared normalizer. Recurring badges flag rows the detector also
  // surfaces as bills/subscriptions.
  type MerchantAgg = {
    key:        string;
    display:    string;
    cents:      number;
    count:      number;
    logoUrl:    string | null;
    prevCents:  number;
    recurring:  boolean;
  };
  // Group_key is the canonical id (entity_id when known, else raw
  // descriptor). SQL already collapsed jitter where Enrich has run —
  // this JS pass handles the rump pre-Enrich rows by collapsing on
  // normalized name.
  function collapseRows(
    rows: Array<{ group_key: string; display: string; cents: number; count?: number; logo_url?: string | null }>,
  ): Map<string, MerchantAgg> {
    const out = new Map<string, MerchantAgg>();
    for (const r of rows) {
      // Entity-keyed rows use group_key as-is (already canonical). String-
      // keyed rows go through normalize so jitter still collapses.
      const key = r.group_key.startsWith("ent_") || r.group_key.length === 37
        ? r.group_key
        : normalizeMerchant(r.display);
      if (!key) continue;
      const existing = out.get(key);
      if (existing) {
        existing.cents += r.cents;
        existing.count += r.count ?? 0;
        if (!existing.logoUrl && r.logo_url) existing.logoUrl = r.logo_url;
      } else {
        out.set(key, {
          key,
          display:   r.display,
          cents:     r.cents,
          count:     r.count ?? 0,
          logoUrl:   r.logo_url ?? null,
          prevCents: 0,
          recurring: false,
        });
      }
    }
    return out;
  }
  const merchantBucket = collapseRows(merchantRowsRes.results ?? []);
  const prevBucket     = collapseRows(merchantPrevRes.results ?? []);
  for (const [k, agg] of merchantBucket) {
    const prev = prevBucket.get(k);
    if (prev) agg.prevCents = prev.cents;
  }

  // Recurring lookup — bucket flag by normalized merchant key. Uses the
  // KV-cached read-through (shared with bills/subscriptions/forecast) so the
  // analytics render doesn't re-run the full 6-month scan + Plaid-stream
  // enrichment; a miss here just means no badge.
  try {
    const bills = await getRecurringBillsForUser(userId, env);
    for (const bill of bills) {
      const k = normalizeMerchant(bill.merchant);
      const m = merchantBucket.get(k);
      if (m) m.recurring = true;
    }
  } catch {
    // Recurring detection failure is non-blocking — no badges, page loads.
  }

  const topMerchants = Array.from(merchantBucket.values())
    .sort((a, b) => b.cents - a.cents)
    .slice(0, 10);
  const topMerchantsTotal = topMerchants.reduce((s, m) => s + m.cents, 0);

  const currentCashFlow = cashFlow[cashFlow.length - 1];

  // Method lens — best-effort; a method-resolution failure never breaks
  // analytics.
  const methodLens = await methodLensPromise;

  // ── Same-point-last-month header line — the honest mid-month comparison
  //    (this month so far vs. last month THROUGH THE SAME DAY). Informational
  //    only; hidden when last month has no comparable spend. ──
  const mtdSpendCents = cashFlowRows.find((r) => r.month === months[months.length - 1]!.value)?.expense ?? 0;
  const samePointPrevCents = samePointPrevRes?.cents ?? 0;
  const samePointDeltaPct = samePointPrevCents > 0
    ? Math.round(((mtdSpendCents - samePointPrevCents) / samePointPrevCents) * 100)
    : null;
  const currentMonthName = now.toLocaleDateString("en-US", { month: "long" });

  return (
    <PageShell width="standard" className="space-y-6">
      <PageHeader
        eyebrow="Planning"
        title="Spending Insights"
        action={<MonthlyReportButton />}
      />

      {samePointDeltaPct !== null && (
        <Card bordered className="px-5 py-3">
          <p className="text-sm text-gray-600 dark:text-ink-50/80 tabular-nums">
            <span className="font-semibold text-brand-black dark:text-ink-50">
              {currentMonthName} so far: {fmtc(mtdSpendCents)} spent
            </span>{" "}
            ·{" "}
            <span className={`font-semibold ${samePointDeltaPct > 0 ? "text-rose-600 dark:text-rose-400" : "text-brand-green dark:text-emerald-400"}`}>
              {samePointDeltaPct > 0 ? "▲" : "▼"} {Math.abs(samePointDeltaPct)}%
            </span>{" "}
            vs {fmtc(samePointPrevCents)} by day {now.getDate()} of {prevMonthName}
          </p>
        </Card>
      )}

      {/* ── Overview ───────────────────────────────────────────────────
          Labeled sections (2026-07-10 UI audit): 8+ undifferentiated cards
          grouped under small headings so the page scans as Overview →
          Cash flow → Trends → Merchants. */}
      <section aria-labelledby="analytics-overview-heading" className="space-y-4">
        <h2
          id="analytics-overview-heading"
          className="text-xs font-bold uppercase tracking-widest text-gray-500 dark:text-ink-50/65"
        >
          Overview
        </h2>

        {/* Your real savings rate — the reveal: net cash-flow rate animated up
            to the true gross rate including pre-paycheck saving. */}
        <RealSavingsRateCard
          breakdown={grossBreakdown}
          monthsLabel={trailingMonths > 0 ? `${trailingMonths}-mo avg` : undefined}
          detectedAccountLabels={pretaxNudge?.accountLabels}
        />

        {/* Method lens — current-month spending in the user's budget method's
            own terms (50/30/20 adherence / plan-ahead buckets / PYF available-
            to-spend). Null for zero-based/custom (their dashboards already
            itemize per bucket) and for users without a completed setup. */}
        <MethodLensCard lens={methodLens} />
      </section>

      {/* ── Cash flow ─────────────────────────────────────────────────── */}
      <section aria-labelledby="analytics-cashflow-heading" className="space-y-4">
        <h2
          id="analytics-cashflow-heading"
          className="text-xs font-bold uppercase tracking-widest text-gray-500 dark:text-ink-50/65"
        >
          Cash Flow
        </h2>

        {/* Money-flow Sankey — income → categories → saved, for the current
            month. Pure SVG (no Recharts chunk). Uses the same current-month
            income/expense + top-category aggregation computed above. */}
        <CashflowSankey
          incomeCents={currentCashFlow?.income ?? 0}
          expenseCents={currentCashFlow?.expense ?? 0}
          categories={topCategories.map((c) => ({ name: c.name, color: c.color, cents: c.total }))}
        />
      </section>

      {/* ── Trends ────────────────────────────────────────────────────── */}
      <section aria-labelledby="analytics-trends-heading" className="space-y-4">
        <h2
          id="analytics-trends-heading"
          className="text-xs font-bold uppercase tracking-widest text-gray-500 dark:text-ink-50/65"
        >
          Trends
        </h2>

        <SpendingCharts
          cashFlow={cashFlow}
          yoyCashFlow={yoyCashFlow}
          topCategories={topCategories}
          trendData={trendData}
          top5Cats={top5Cats}
          avgCategories={avgCategories}
          savingsRate={savingsRate}
          trailingRate={trailingRate}
          trailingMonths={trailingMonths}
        />
      </section>

      {/* ── Merchants ─────────────────────────────────────────────────── */}
      <section aria-labelledby="analytics-merchants-heading" className="space-y-4">
      <h2
        id="analytics-merchants-heading"
        className="text-xs font-bold uppercase tracking-widest text-gray-500 dark:text-ink-50/65"
      >
        Merchants
      </h2>

      {/* ── Top Merchants ──
          Aggregated by normalized merchant key so "AMZN MKTP US*1A2B3"
          and "*9X8Y7" collapse into one Amazon row. Each row links into
          /app/transactions with a merchant search pre-applied. Delta vs
          the prior window of the same length, 🔄 badge for recurring. */}
      <Card bordered className="p-5 sm:p-6">
        <div className="flex items-start justify-between gap-3 flex-wrap mb-4">
          <div>
            <p className="text-xs font-bold uppercase tracking-widest text-brand-gold mb-1">Top Merchants</p>
            <h2 className="text-base font-bold text-brand-black dark:text-ink-50">{merchantRangeLabel}</h2>
          </div>
          <MerchantRangeToggle value={merchantRange} />
        </div>
        {topMerchants.length === 0 ? (
          <p className="text-sm text-gray-500 dark:text-ink-50/65 py-6 text-center">
            No spending in {merchantRangeLabel.toLowerCase()} yet.
          </p>
        ) : (
          <>
            <p className="text-xs text-gray-500 dark:text-ink-50/65 mb-3">
              {(new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" })).format(topMerchantsTotal / 100)} across top {topMerchants.length}
            </p>
            <ul className="space-y-1">
              {topMerchants.map((m) => {
                const pct = topMerchantsTotal > 0 ? (m.cents / topMerchantsTotal) * 100 : 0;
                const deltaPct = m.prevCents > 0
                  ? Math.round(((m.cents - m.prevCents) / m.prevCents) * 100)
                  : null;
                return (
                  <li key={m.key}>
                    <Link
                      href={`/app/transactions?q=${encodeURIComponent(m.display)}`}
                      className="flex items-center gap-3 -mx-2 px-2 py-2 rounded-lg hover:bg-stone-50 dark:hover:bg-ink-750 transition-colors"
                    >
                      <MerchantAvatar logoUrl={m.logoUrl} icon="🏷️" color={null} size="sm" />
                      <div className="flex-1 min-w-0">
                        <div className="flex items-baseline justify-between gap-2 mb-1">
                          <p className="text-sm font-medium text-brand-black dark:text-ink-50 truncate flex items-center gap-1.5">
                            <span className="truncate">{m.display}</span>
                            {m.recurring && (
                              <span
                                className="shrink-0 text-[10px] font-semibold text-brand-green bg-brand-green/10 px-1.5 py-0.5 rounded-full"
                                title="Detected as recurring"
                                aria-label="Recurring merchant"
                              >
                                🔄 Recurring
                              </span>
                            )}
                          </p>
                          <p className="text-sm font-semibold text-brand-black dark:text-ink-50 tabular-nums shrink-0">
                            {(new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" })).format(m.cents / 100)}
                          </p>
                        </div>
                        <div className="flex items-center gap-2">
                          <div className="flex-1 h-1 rounded-full bg-stone-100 dark:bg-ink-750">
                            <div className="h-1 rounded-full bg-brand-green" style={{ width: `${Math.min(pct, 100)}%` }} />
                          </div>
                          <span className="text-xs text-gray-500 dark:text-ink-50/65 tabular-nums w-16 text-right shrink-0">
                            {m.count} {m.count === 1 ? "txn" : "txns"}
                          </span>
                          {deltaPct !== null && deltaPct !== 0 && (
                            <span
                              className={`text-[11px] font-semibold tabular-nums shrink-0 w-12 text-right ${
                                deltaPct > 0
                                  ? "text-rose-600 dark:text-rose-400"
                                  : "text-brand-green"
                              }`}
                              title={`Prior window: ${(new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" })).format(m.prevCents / 100)}`}
                            >
                              {deltaPct > 0 ? "▲" : "▼"} {Math.abs(deltaPct)}%
                            </span>
                          )}
                          {deltaPct === null && m.prevCents === 0 && (
                            <span className="text-[11px] font-semibold text-brand-gold tabular-nums shrink-0 w-12 text-right" title="New this window">
                              ★ new
                            </span>
                          )}
                        </div>
                      </div>
                    </Link>
                  </li>
                );
              })}
            </ul>
          </>
        )}
      </Card>
      </section>
    </PageShell>
  );
}
