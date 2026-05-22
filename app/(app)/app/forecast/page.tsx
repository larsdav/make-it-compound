import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { getRequestUser } from "@/lib/auth/request-user";
import { getEnvAsync } from "@/lib/cf-context";
import { getRecurringBillsForUser, getRecurringIncomeForUser } from "@/lib/recurring";
import { narrateForecastWeek } from "@/lib/ai/forecast-narrative";
import { getHouseholdReadScope, householdScopeSql } from "@/lib/household";

export const metadata: Metadata = {
  title: "Cash-Flow Forecast",
  robots: { index: false, follow: false },
};

function fmt(cents: number) {
  return new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(cents / 100);
}

function fmtDate(d: Date) {
  return d.toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
}

interface WeekProjection {
  weekLabel:     string;     // e.g. "May 26 – Jun 1"
  startDate:     string;     // YYYY-MM-DD (Monday)
  endDate:       string;     // YYYY-MM-DD (Sunday)
  bills:         { merchant: string; icon: string; color: string; cents: number }[];
  income:        { source: string; icon: string; color: string; cents: number }[];
  totalOutflow:  number;     // cents
  totalInflow:   number;     // cents
  runningBalance: number;   // cents after this week's bills + income
}

export default async function ForecastPage() {
  const user = await getRequestUser();
  if (!user) redirect("/auth/sign-in");

  const env = await getEnvAsync();
  const scope = await getHouseholdReadScope(user.id, env);
  const acctSc = householdScopeSql(scope, "user_id");
  const piSc   = householdScopeSql(scope, "user_id");

  // Parallel: liquid balance + recurring bills are independent of each
  // other. Recurring-bills stays per-user (it's a behavioural signal
  // about the caller's own spending pattern); liquid balance aggregates
  // across the whole household for the projection.
  const [balancesRes, bills, income] = await Promise.all([
    env.DB_CORE
      .prepare(
        `SELECT SUM(current_balance_cents) AS total
         FROM accounts
         WHERE ${acctSc.whereClause}
           AND subtype IN ('checking','savings','money market','cd')
           AND (plaid_item_id IS NULL
                OR plaid_item_id NOT IN (
                  SELECT id FROM plaid_items WHERE ${piSc.whereClause} AND status = 'disconnected'
                ))`,
      )
      .bind(...acctSc.binds, ...piSc.binds)
      .first<{ total: number | null }>(),
    getRecurringBillsForUser(user.id, env),
    getRecurringIncomeForUser(user.id, env),
  ]);

  const liquidCents = balancesRes?.total ?? 0;

  // Build 12-week projection starting from today (UTC)
  const now = new Date();
  const todayUTC = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));

  // Align to the start of this week (Monday)
  const dayOfWeek = todayUTC.getUTCDay(); // 0=Sun, 1=Mon…
  const daysToMonday = dayOfWeek === 0 ? -6 : 1 - dayOfWeek;
  const weekStart = new Date(todayUTC);
  weekStart.setUTCDate(todayUTC.getUTCDate() + daysToMonday);

  const weeks: WeekProjection[] = [];
  let runningBalance = liquidCents;

  for (let w = 0; w < 12; w++) {
    const wStart = new Date(weekStart);
    wStart.setUTCDate(weekStart.getUTCDate() + w * 7);
    const wEnd = new Date(wStart);
    wEnd.setUTCDate(wStart.getUTCDate() + 6);

    // Find bills whose typical day falls within this week's date range
    const weekBills: WeekProjection["bills"] = [];
    for (const bill of bills) {
      // Check each month that overlaps this week
      const monthsToCheck = new Set<string>();
      const d = new Date(wStart);
      while (d <= wEnd) {
        monthsToCheck.add(`${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`);
        d.setUTCDate(d.getUTCDate() + 1);
      }

      for (const ym of monthsToCheck) {
        const [yr, mo] = ym.split("-").map(Number) as [number, number];
        // Clamp day to last day of that month
        const lastDay = new Date(Date.UTC(yr, mo, 0)).getUTCDate();
        const day = Math.min(bill.typicalDay, lastDay);
        const billDate = new Date(Date.UTC(yr, mo - 1, day));
        if (billDate >= wStart && billDate <= wEnd) {
          // Don't double-count a bill that's already been paid in the current month
          // (only skip if this is the current week AND the bill is already seen)
          const isCurrentMonth = ym === `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, "0")}`;
          if (isCurrentMonth && bill.seenThisMonth) continue;
          weekBills.push({ merchant: bill.merchant, icon: bill.icon, color: bill.color, cents: bill.typicalCents });
        }
      }
    }

    // Deduplicate (a bill could appear in two months that overlap the same week edge — rare)
    const seen = new Set<string>();
    const dedupedBills = weekBills.filter((b) => {
      if (seen.has(b.merchant)) return false;
      seen.add(b.merchant);
      return true;
    });

    // Same placement logic for income inflows.
    const weekIncome: WeekProjection["income"] = [];
    for (const inc of income) {
      const monthsToCheck = new Set<string>();
      const d = new Date(wStart);
      while (d <= wEnd) {
        monthsToCheck.add(`${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`);
        d.setUTCDate(d.getUTCDate() + 1);
      }
      for (const ym of monthsToCheck) {
        const [yr, mo] = ym.split("-").map(Number) as [number, number];
        const lastDay = new Date(Date.UTC(yr, mo, 0)).getUTCDate();
        const day = Math.min(inc.typicalDay, lastDay);
        const incDate = new Date(Date.UTC(yr, mo - 1, day));
        if (incDate >= wStart && incDate <= wEnd) {
          const isCurrentMonth = ym === `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, "0")}`;
          if (isCurrentMonth && inc.seenThisMonth) continue;
          weekIncome.push({ source: inc.source, icon: inc.icon, color: inc.color, cents: inc.typicalCents });
        }
      }
    }
    const seenInc = new Set<string>();
    const dedupedIncome = weekIncome.filter((i) => {
      if (seenInc.has(i.source)) return false;
      seenInc.add(i.source);
      return true;
    });

    const totalOutflow = dedupedBills.reduce((s, b) => s + b.cents, 0);
    const totalInflow  = dedupedIncome.reduce((s, i) => s + i.cents, 0);
    runningBalance = runningBalance + totalInflow - totalOutflow;

    weeks.push({
      weekLabel: `${fmtDate(wStart)} – ${fmtDate(wEnd)}`,
      startDate: wStart.toISOString().slice(0, 10),
      endDate:   wEnd.toISOString().slice(0, 10),
      bills:     dedupedBills,
      income:    dedupedIncome,
      totalOutflow,
      totalInflow,
      runningBalance,
    });
  }

  const totalProjectedOut = weeks.reduce((s, w) => s + w.totalOutflow, 0);
  const totalProjectedIn  = weeks.reduce((s, w) => s + w.totalInflow, 0);
  const hasData = bills.length > 0 || income.length > 0;

  // AI narration for the first 2 "Low" weeks (cap calls — KV-cached for 7d).
  const lowWeeks = weeks.filter((w) => w.runningBalance < 0).slice(0, 2);
  const narratives = new Map<string, string>();
  await Promise.all(
    lowWeeks.map(async (w) => {
      const text = await narrateForecastWeek(user.id, {
        weekStartDate:     w.startDate,
        startBalanceCents: w.runningBalance + w.totalOutflow,
        endBalanceCents:   w.runningBalance,
        bills:             w.bills.map((b) => ({ merchant: b.merchant, cents: b.cents })),
      }, env);
      narratives.set(w.startDate, text);
    }),
  );

  return (
    <div className="max-w-3xl mx-auto px-4 sm:px-6 lg:px-8 py-8 space-y-6">
      <div>
        <p className="text-xs font-bold text-brand-gold uppercase tracking-widest mb-1">Planning</p>
        <h1 className="text-2xl font-bold text-brand-black dark:text-white">Cash-Flow Forecast</h1>
        <p className="text-sm text-slate-500 dark:text-slate-400 mt-1">
          12-week projection based on your recurring bills and current checking + savings balance.
        </p>
      </div>

      {/* Summary strip */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-4">
        <div className="bg-white dark:bg-gray-900 rounded-2xl shadow-sm px-5 py-4">
          <p className="text-xs text-slate-500 dark:text-slate-400 mb-1">Current liquid balance</p>
          <p className={`text-xl font-bold ${liquidCents >= 0 ? "text-brand-black dark:text-white" : "text-rose-600"}`}>
            {fmt(liquidCents)}
          </p>
        </div>
        <div className="bg-white dark:bg-gray-900 rounded-2xl shadow-sm px-5 py-4">
          <p className="text-xs text-slate-500 dark:text-slate-400 mb-1">Projected income (12 wk)</p>
          <p className="text-xl font-bold text-emerald-600">{fmt(totalProjectedIn)}</p>
        </div>
        <div className="bg-white dark:bg-gray-900 rounded-2xl shadow-sm px-5 py-4">
          <p className="text-xs text-slate-500 dark:text-slate-400 mb-1">Projected bills (12 wk)</p>
          <p className="text-xl font-bold text-brand-black dark:text-white">{fmt(totalProjectedOut)}</p>
        </div>
        <div className="bg-white dark:bg-gray-900 rounded-2xl shadow-sm px-5 py-4 col-span-2 sm:col-span-1">
          <p className="text-xs text-slate-500 dark:text-slate-400 mb-1">Balance in 12 weeks</p>
          <p className={`text-xl font-bold ${weeks[11]?.runningBalance !== undefined && weeks[11].runningBalance < 0 ? "text-rose-600" : "text-brand-black dark:text-white"}`}>
            {weeks[11] ? fmt(weeks[11].runningBalance) : "—"}
          </p>
        </div>
      </div>

      {!hasData ? (
        <div className="bg-white dark:bg-gray-900 rounded-2xl shadow-sm p-8 text-center">
          <p className="text-slate-400 text-sm">No recurring bills or income detected yet — needs at least 3 months of transaction history.</p>
        </div>
      ) : (
        <div className="space-y-3">
          {weeks.map((week, i) => {
            const isPast = week.endDate < now.toISOString().slice(0, 10);
            const isLow = week.runningBalance < 0;
            return (
              <div
                key={week.startDate}
                className={`bg-white dark:bg-gray-900 rounded-2xl shadow-sm overflow-hidden ${isPast ? "opacity-50" : ""}`}
              >
                {/* Week header */}
                <div className="flex items-center justify-between px-5 py-3 border-b border-stone-100 dark:border-gray-800">
                  <div className="flex items-center gap-3">
                    <span className="text-xs font-bold text-slate-400 dark:text-slate-500 w-14">Wk {i + 1}</span>
                    <span className="text-sm font-medium text-brand-black dark:text-white">{week.weekLabel}</span>
                  </div>
                  <div className="flex items-center gap-4">
                    {week.totalInflow > 0 && (
                      <span className="text-sm text-emerald-600 font-semibold">+{fmt(week.totalInflow)}</span>
                    )}
                    {week.totalOutflow > 0 && (
                      <span className="text-sm text-rose-600 font-semibold">−{fmt(week.totalOutflow)}</span>
                    )}
                    <span className={`text-sm font-bold ${isLow ? "text-rose-600" : "text-slate-600 dark:text-slate-300"}`}>
                      {fmt(week.runningBalance)}
                    </span>
                    {isLow && (
                      <span className="text-xs font-bold text-rose-600 bg-rose-50 dark:bg-rose-950/30 px-2 py-0.5 rounded-full">Low</span>
                    )}
                  </div>
                </div>

                {/* AI narrative for Low weeks */}
                {isLow && narratives.has(week.startDate) && (
                  <div className="px-5 py-3 bg-rose-50/50 dark:bg-rose-950/20 border-b border-rose-100 dark:border-rose-900/30">
                    <div className="flex items-start gap-2">
                      <p className="text-xs text-rose-900 dark:text-rose-200 leading-relaxed flex-1">{narratives.get(week.startDate)}</p>
                      <span className="shrink-0 text-[9px] font-semibold uppercase tracking-wider text-rose-400 dark:text-rose-600 mt-0.5 select-none" title="Generated by AI">AI</span>
                    </div>
                  </div>
                )}

                {/* Income + bills in this week */}
                {week.income.length > 0 || week.bills.length > 0 ? (
                  <div className="divide-y divide-stone-50 dark:divide-gray-800">
                    {week.income.map((inc) => (
                      <div key={`in-${inc.source}`} className="flex items-center gap-3 px-5 py-2.5">
                        <div
                          className="w-7 h-7 rounded-lg flex items-center justify-center text-sm shrink-0"
                          style={{ backgroundColor: `${inc.color}18` }}
                        >
                          {inc.icon}
                        </div>
                        <span className="text-sm text-brand-black dark:text-white flex-1 truncate">{inc.source}</span>
                        <span className="text-sm font-semibold text-emerald-600 shrink-0">+{fmt(inc.cents)}</span>
                      </div>
                    ))}
                    {week.bills.map((bill) => (
                      <div key={`out-${bill.merchant}`} className="flex items-center gap-3 px-5 py-2.5">
                        <div
                          className="w-7 h-7 rounded-lg flex items-center justify-center text-sm shrink-0"
                          style={{ backgroundColor: `${bill.color}18` }}
                        >
                          {bill.icon}
                        </div>
                        <span className="text-sm text-brand-black dark:text-white flex-1 truncate">{bill.merchant}</span>
                        <span className="text-sm font-medium text-slate-600 dark:text-slate-300 shrink-0">{fmt(bill.cents)}</span>
                      </div>
                    ))}
                  </div>
                ) : (
                  <p className="px-5 py-2.5 text-xs text-slate-300 dark:text-slate-600 italic">No bills or income expected</p>
                )}
              </div>
            );
          })}
        </div>
      )}

      <p className="text-xs text-slate-400 text-center">
        Forecast is based on detected recurring bills and income (seen in 3+ of the last 6 months).
        Balance excludes investment and credit accounts.
      </p>
    </div>
  );
}
