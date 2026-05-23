import type { Metadata } from "next";
import Link from "next/link";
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

  // True if the given YYYY-MM is a charge month for an item with the
  // given anchor + frequency (months between charges). Examples:
  //   anchor=2026-04, frequency=3 → charges in 2026-04, 2026-07, 2026-10…
  //   anchor=2026-02, frequency=12 → only 2027-02 in the 12-week window
  // O(1) — single modulo on month-deltas, no loops.
  function isChargeMonth(anchor: string, frequencyMonths: number, ym: string): boolean {
    if (!anchor || frequencyMonths <= 1) return true;
    const [ay, am] = anchor.split("-").map(Number) as [number, number];
    const [ty, tm] = ym.split("-").map(Number) as [number, number];
    const delta = (ty - ay) * 12 + (tm - am);
    if (delta < 0) return false;
    return delta % frequencyMonths === 0;
  }

  const currentYM = `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, "0")}`;

  for (let w = 0; w < 12; w++) {
    const wStart = new Date(weekStart);
    wStart.setUTCDate(weekStart.getUTCDate() + w * 7);
    const wEnd = new Date(wStart);
    wEnd.setUTCDate(wStart.getUTCDate() + 6);

    // The week spans at most 2 calendar months; iterate at most 7 days.
    const monthsToCheck = new Set<string>();
    {
      const d = new Date(wStart);
      while (d <= wEnd) {
        monthsToCheck.add(`${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`);
        d.setUTCDate(d.getUTCDate() + 1);
      }
    }

    const weekBills: WeekProjection["bills"] = [];
    for (const bill of bills) {
      for (const ym of monthsToCheck) {
        if (!isChargeMonth(bill.anchorMonth, bill.frequencyMonths, ym)) continue;
        const [yr, mo] = ym.split("-").map(Number) as [number, number];
        const lastDay = new Date(Date.UTC(yr, mo, 0)).getUTCDate();
        const day = Math.min(bill.typicalDay, lastDay);
        const billDate = new Date(Date.UTC(yr, mo - 1, day));
        if (billDate < wStart || billDate > wEnd) continue;
        if (ym === currentYM && bill.seenThisMonth) continue;
        weekBills.push({ merchant: bill.merchant, icon: bill.icon, color: bill.color, cents: bill.typicalCents });
      }
    }

    // Dedup (a bill could appear in two months overlapping the same week edge).
    const seenBills = new Set<string>();
    const dedupedBills = weekBills.filter((b) => {
      if (seenBills.has(b.merchant)) return false;
      seenBills.add(b.merchant);
      return true;
    });

    const weekIncome: WeekProjection["income"] = [];
    for (const inc of income) {
      for (const ym of monthsToCheck) {
        if (!isChargeMonth(inc.anchorMonth, inc.frequencyMonths, ym)) continue;
        const [yr, mo] = ym.split("-").map(Number) as [number, number];
        const lastDay = new Date(Date.UTC(yr, mo, 0)).getUTCDate();
        const day = Math.min(inc.typicalDay, lastDay);
        const incDate = new Date(Date.UTC(yr, mo - 1, day));
        if (incDate < wStart || incDate > wEnd) continue;
        if (ym === currentYM && inc.seenThisMonth) continue;
        weekIncome.push({ source: inc.source, icon: inc.icon, color: inc.color, cents: inc.typicalCents });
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

  // Low-balance threshold: warn when projected balance drops below 1
  // "average week's outflow" so users see trouble coming BEFORE they
  // go negative. Average outflow includes household subscriptions +
  // recurring bills only — actual discretionary spend isn't in the
  // forecast yet. Floor at $200 so brand-new accounts with no bills
  // still get a warning when balance approaches zero.
  const avgWeeklyOutflow = totalProjectedOut > 0 ? Math.round(totalProjectedOut / 12) : 0;
  const lowBalanceCents  = Math.max(avgWeeklyOutflow, 20_000); // $200 floor
  // AI narration for the first 2 "Low" weeks (cap calls — KV-cached for 7d).
  // "Low" = projected balance below the warning threshold OR negative.
  const lowWeeks = weeks.filter((w) => w.runningBalance < lowBalanceCents).slice(0, 2);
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
        <div className="bg-white dark:bg-gray-900 rounded-2xl shadow-sm p-8 sm:p-12 text-center">
          <div className="text-4xl sm:text-5xl mb-4" aria-hidden="true">🔮</div>
          <h2 className="text-lg font-bold text-brand-black dark:text-white mb-2">
            Your forecast is just getting started
          </h2>
          <p className="text-sm text-slate-500 dark:text-slate-400 mb-6 max-w-md mx-auto">
            We project bills and income based on patterns in your last 6 months of transactions.
            Once you have a few months of history, this page will show you exactly where your
            balance is headed.
          </p>
          <div className="flex flex-wrap gap-2 justify-center">
            <Link href="/app/accounts" className="px-4 py-2 bg-brand-green text-white rounded-xl text-sm font-semibold hover:bg-brand-green/90 transition-colors">
              Connect a bank
            </Link>
            <Link href="/app/subscriptions" className="px-4 py-2 border border-stone-200 dark:border-gray-700 text-slate-600 dark:text-slate-300 rounded-xl text-sm font-semibold hover:bg-stone-50 dark:hover:bg-gray-800 transition-colors">
              Add a subscription manually
            </Link>
          </div>
        </div>
      ) : (
        <div className="space-y-3">
          {weeks.map((week, i) => {
            const isPast     = week.endDate < now.toISOString().slice(0, 10);
            const isNegative = week.runningBalance < 0;
            // Three states: comfortable (>= threshold), warning (below
            // threshold but positive), negative (below zero). Different
            // colors so the user spots a wall coming weeks ahead.
            const isLow      = !isNegative && week.runningBalance < lowBalanceCents;
            const balColor   = isNegative ? "text-rose-600"
                              : isLow     ? "text-amber-600"
                              :              "text-slate-600 dark:text-slate-300";
            const badge      = isNegative ? {
                                  text: "Negative",
                                  cls:  "text-rose-600 bg-rose-50 dark:bg-rose-950/30",
                                  tip:  `Projected balance is below $0 this week — bills + transfers will overdraw your liquid accounts unless income lands first or you cut spending.`,
                                }
                              : isLow     ? {
                                  text: "Low",
                                  cls:  "text-amber-700 bg-amber-50 dark:bg-amber-950/30",
                                  tip:  `Heads up: projected balance dips below ${fmt(lowBalanceCents)} this week — roughly one average week of bills. You're still positive but the buffer is thin.`,
                                }
                              :              null;
            return (
              <div
                key={week.startDate}
                className={`bg-white dark:bg-gray-900 rounded-2xl shadow-sm overflow-hidden ${isPast ? "opacity-50" : ""}`}
              >
                {/* Week header */}
                <div className="flex items-center justify-between px-4 sm:px-5 py-3 border-b border-stone-100 dark:border-gray-800 flex-wrap gap-2">
                  <div className="flex items-center gap-3 min-w-0">
                    <span className="text-xs font-bold text-slate-400 dark:text-slate-500 w-10 sm:w-14 shrink-0">Wk {i + 1}</span>
                    <span className="text-sm font-medium text-brand-black dark:text-white truncate">{week.weekLabel}</span>
                  </div>
                  <div className="flex items-center gap-2 sm:gap-4 flex-wrap">
                    {week.totalInflow > 0 && (
                      <span className="text-sm text-emerald-600 font-semibold">+{fmt(week.totalInflow)}</span>
                    )}
                    {week.totalOutflow > 0 && (
                      <span className="text-sm text-rose-600 font-semibold">−{fmt(week.totalOutflow)}</span>
                    )}
                    <span className={`text-sm font-bold ${balColor}`}>
                      {fmt(week.runningBalance)}
                    </span>
                    {badge && (
                      <span
                        className={`text-xs font-bold ${badge.cls} px-2 py-0.5 rounded-full cursor-help`}
                        title={badge.tip}
                      >
                        {badge.text}
                      </span>
                    )}
                  </div>
                </div>

                {/* AI narrative for Low/Negative weeks */}
                {(isLow || isNegative) && narratives.has(week.startDate) && (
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
