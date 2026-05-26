import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { getRequestUser } from "@/lib/auth/request-user";
import { getEnvAsync } from "@/lib/cf-context";
import { getRecurringBillsForUser } from "@/lib/recurring";
import { fmtCents } from "@/lib/format";
import BillFeedbackButton from "./BillFeedbackButton";

export const metadata: Metadata = {
  title: "Bill Calendar",
  robots: { index: false, follow: false },
};

function monthLabel(ym: string) {
  const [yr, mo] = ym.split("-").map(Number) as [number, number];
  return new Date(Date.UTC(yr, mo - 1, 1)).toLocaleDateString("en-US", { month: "long", year: "numeric", timeZone: "UTC" });
}

interface BillEntry {
  day:      number;
  merchant: string;
  icon:     string;
  color:    string;
  category: string;
  cents:    number;
  paid:     boolean;
}

export default async function BillsPage() {
  const user = await getRequestUser();
  if (!user) redirect("/auth/sign-in");

  const env = await getEnvAsync();
  const bills = await getRecurringBillsForUser(user.id, env);

  const now    = new Date();
  const thisYM = `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, "0")}`;
  const today  = now.getUTCDate();

  // Render the next 3 months. The first one is the visual hero — a real
  // 7-column calendar grid — and the next two are compact list strips so
  // users still see "what's coming" without overwhelming the page.
  const months = Array.from({ length: 3 }, (_, i) => {
    const d   = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + i, 1));
    const yr  = d.getUTCFullYear();
    const mo  = d.getUTCMonth() + 1;
    return {
      ym:        `${yr}-${String(mo).padStart(2, "0")}`,
      days:      new Date(Date.UTC(yr, mo, 0)).getUTCDate(),
      firstDow:  new Date(Date.UTC(yr, mo - 1, 1)).getUTCDay(),
    };
  });

  const byMonth = months.map(({ ym, days, firstDow }) => {
    const entries: BillEntry[] = bills.map((b) => {
      const day = Math.min(b.typicalDay, days);
      const paid = ym === thisYM && b.seenThisMonth;
      return {
        day,
        merchant: b.merchant,
        icon:     b.icon,
        color:    b.color,
        category: b.category,
        cents:    b.typicalCents,
        paid,
      };
    }).sort((a, b) => a.day - b.day);

    const byDay: Record<number, BillEntry[]> = {};
    for (const e of entries) {
      if (!byDay[e.day]) byDay[e.day] = [];
      byDay[e.day]!.push(e);
    }

    const totalCents = entries.reduce((s, e) => s + e.cents, 0);
    const paidCents  = entries.filter((e) => e.paid).reduce((s, e) => s + e.cents, 0);
    return { ym, days, firstDow, entries, byDay, totalCents, paidCents };
  });

  const hasData = bills.length > 0;

  // "$X due in next 7 days" callout — surfaces the most actionable info.
  const todayUtc = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), today);
  const sevenDaysOut = todayUtc + 7 * 86400000;
  const next7DueCents = bills.reduce((sum, b) => {
    if (b.seenThisMonth) return sum;
    const billUtc = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), Math.min(b.typicalDay, months[0]!.days));
    return billUtc >= todayUtc && billUtc <= sevenDaysOut ? sum + b.typicalCents : sum;
  }, 0);

  const weekdayLabels = ["S", "M", "T", "W", "T", "F", "S"];

  return (
    <div className="max-w-3xl mx-auto px-4 sm:px-6 lg:px-8 py-8 space-y-6">
      <div>
        <p className="text-xs font-bold text-brand-gold uppercase tracking-widest mb-1">Planning</p>
        <h1 className="text-2xl font-bold text-brand-black dark:text-white">Bill Calendar</h1>
        <p className="text-sm text-slate-500 dark:text-slate-400 mt-1">
          Expected billing dates for your recurring expenses.
        </p>
      </div>

      {!hasData ? (
        <div className="bg-white dark:bg-gray-900 rounded-2xl shadow-sm p-10 text-center">
          <div className="w-14 h-14 rounded-2xl bg-stone-100 dark:bg-gray-800 flex items-center justify-center mx-auto mb-4 text-2xl">📅</div>
          <p className="text-sm font-semibold text-brand-black dark:text-white mb-1">No recurring bills yet</p>
          <p className="text-xs text-slate-400 dark:text-slate-500 max-w-xs mx-auto">
            We auto-detect bills from 3+ months of transaction history. Once a few subscriptions or utilities show a pattern, they&apos;ll appear here.
          </p>
        </div>
      ) : (
        <>
          {/* Next-7-days callout */}
          {next7DueCents > 0 && (
            <div className="bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-900/40 rounded-2xl px-5 py-4 flex items-center justify-between gap-4">
              <div>
                <p className="text-xs font-bold text-amber-700 dark:text-amber-400 uppercase tracking-widest">Coming up</p>
                <p className="text-sm text-amber-900 dark:text-amber-200 mt-0.5">
                  <span className="font-bold tabular-nums">{fmtCents(next7DueCents)}</span> in bills expected in the next 7 days.
                </p>
              </div>
              <span className="text-2xl" aria-hidden="true">⏰</span>
            </div>
          )}

          {/* Current-month calendar grid (the hero) */}
          {(() => {
            const { ym, days, firstDow, byDay, totalCents, paidCents } = byMonth[0]!;
            const remaining = totalCents - paidCents;
            // Build a 6×7 grid of day numbers (or null for leading/trailing pad).
            const cells: (number | null)[] = [];
            for (let i = 0; i < firstDow; i++) cells.push(null);
            for (let d = 1; d <= days; d++) cells.push(d);
            while (cells.length % 7 !== 0) cells.push(null);

            return (
              <section>
                <div className="flex items-baseline justify-between mb-3">
                  <h2 className="text-lg font-bold text-brand-black dark:text-white">{monthLabel(ym)}</h2>
                  <div className="text-right">
                    <p className="text-sm font-semibold text-brand-black dark:text-white tabular-nums">
                      {fmtCents(totalCents)}<span className="text-xs font-normal text-slate-400 dark:text-slate-500"> total</span>
                    </p>
                    {paidCents > 0 && (
                      <p className="text-xs text-slate-400 dark:text-slate-500 tabular-nums">{fmtCents(remaining)} remaining</p>
                    )}
                  </div>
                </div>

                <div className="bg-white dark:bg-gray-900 rounded-2xl shadow-sm dark:shadow-none p-3 sm:p-4">
                  {/* Weekday header */}
                  <div className="grid grid-cols-7 gap-1 mb-1">
                    {weekdayLabels.map((w, i) => (
                      <div key={i} className="text-center text-[10px] font-semibold text-slate-400 dark:text-slate-500 uppercase tracking-wider py-1">
                        {w}
                      </div>
                    ))}
                  </div>

                  {/* Day cells */}
                  <div className="grid grid-cols-7 gap-1">
                    {cells.map((d, i) => {
                      if (d === null) return <div key={`pad-${i}`} className="aspect-square" />;
                      const dayBills = byDay[d] ?? [];
                      const isToday  = d === today;
                      const isPast   = d < today;
                      const dayTotal = dayBills.reduce((s, e) => s + e.cents, 0);
                      const allPaid  = dayBills.length > 0 && dayBills.every((e) => e.paid);

                      return (
                        <div
                          key={d}
                          className={`aspect-square rounded-lg p-1 sm:p-1.5 flex flex-col text-left relative ${
                            isToday
                              ? "ring-2 ring-brand-green bg-brand-green/5"
                              : dayBills.length > 0
                                ? "bg-stone-50 dark:bg-gray-800"
                                : "bg-transparent"
                          }`}
                        >
                          <span className={`text-[10px] sm:text-xs font-semibold tabular-nums ${
                            isToday
                              ? "text-brand-green"
                              : isPast && dayBills.length > 0 && !allPaid
                                ? "text-rose-500"
                                : "text-slate-500 dark:text-slate-400"
                          }`}>
                            {d}
                          </span>
                          {dayBills.length > 0 && (
                            <div className="flex-1 flex flex-col justify-end gap-0.5 min-h-0">
                              <div className="flex gap-0.5 flex-wrap">
                                {dayBills.slice(0, 3).map((e) => (
                                  <span
                                    key={e.merchant}
                                    className={`text-[10px] sm:text-xs leading-none ${e.paid ? "opacity-40" : ""}`}
                                    title={`${e.merchant} · ${fmtCents(e.cents)}${e.paid ? " (paid)" : ""}`}
                                  >
                                    {e.icon}
                                  </span>
                                ))}
                                {dayBills.length > 3 && (
                                  <span className="text-[9px] text-slate-400 dark:text-slate-500 font-semibold">+{dayBills.length - 3}</span>
                                )}
                              </div>
                              <span className={`hidden sm:block text-[9px] font-semibold tabular-nums ${allPaid ? "text-slate-400 dark:text-slate-500 line-through" : "text-slate-600 dark:text-slate-300"}`}>
                                {fmtCents(dayTotal)}
                              </span>
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>

                  {/* Legend / breakdown — full list under the grid */}
                  <details className="mt-4 group">
                    <summary className="cursor-pointer text-xs font-semibold text-slate-500 dark:text-slate-400 hover:text-brand-black dark:hover:text-white inline-flex items-center gap-1">
                      <span>Show all {byMonth[0]!.entries.length} bill{byMonth[0]!.entries.length === 1 ? "" : "s"}</span>
                      <svg className="w-3 h-3 transition-transform group-open:rotate-180" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 9l-7 7-7-7" />
                      </svg>
                    </summary>
                    <div className="mt-3 divide-y divide-stone-100 dark:divide-gray-800">
                      {byMonth[0]!.entries.map((e) => {
                        const bill = bills.find(b => b.merchant === e.merchant);
                        return (
                          <div key={e.merchant} className={`flex items-center gap-3 py-2 ${e.paid ? "opacity-50" : ""}`}>
                            <div className={`w-9 h-9 rounded-xl flex flex-col items-center justify-center shrink-0 ${
                              e.paid
                                ? "bg-brand-green/10"
                                : e.day < today
                                  ? "bg-rose-50 dark:bg-rose-950/20"
                                  : "bg-stone-50 dark:bg-gray-800"
                            }`}>
                              <span className={`text-sm font-bold leading-none tabular-nums ${
                                e.paid ? "text-brand-green" : e.day < today ? "text-rose-500" : "text-brand-black dark:text-white"
                              }`}>{e.day}</span>
                            </div>
                            <span className="text-base shrink-0" aria-hidden="true">{e.icon}</span>
                            <div className="flex-1 min-w-0">
                              <p className={`text-sm font-medium truncate ${e.paid ? "line-through text-slate-400" : "text-brand-black dark:text-white"}`}>
                                {e.merchant}
                              </p>
                              <p className="text-xs text-slate-400 dark:text-slate-500 truncate">{e.category}</p>
                            </div>
                            <div className="text-right shrink-0">
                              <p className="text-sm font-semibold text-brand-black dark:text-white tabular-nums">{fmtCents(e.cents)}</p>
                              {e.paid && <p className="text-xs text-brand-green font-medium">Paid ✓</p>}
                              {!e.paid && e.day < today && <p className="text-xs text-rose-500 font-medium">Overdue?</p>}
                            </div>
                            {bill && (
                              <BillFeedbackButton
                                merchantKey={bill.merchant}
                                frequencyMonths={bill.frequencyMonths}
                                frequencyDays={bill.frequencyDays}
                              />
                            )}
                          </div>
                        );
                      })}
                    </div>
                  </details>
                </div>
              </section>
            );
          })()}

          {/* Future months — compact strips */}
          {byMonth.slice(1).map(({ ym, entries, totalCents }) => (
            <section key={ym}>
              <div className="flex items-baseline justify-between mb-2">
                <h2 className="text-base font-bold text-brand-black dark:text-white">{monthLabel(ym)}</h2>
                <p className="text-xs font-semibold text-slate-500 dark:text-slate-400 tabular-nums">
                  {fmtCents(totalCents)} <span className="font-normal">total</span>
                </p>
              </div>
              <div className="bg-white dark:bg-gray-900 rounded-2xl shadow-sm dark:shadow-none divide-y divide-stone-50 dark:divide-gray-800 overflow-hidden">
                {entries.map((e) => {
                  const bill = bills.find(b => b.merchant === e.merchant);
                  return (
                    <div key={e.merchant} className="flex items-center gap-3 px-4 py-2.5">
                      <div className="w-9 h-9 rounded-xl bg-stone-50 dark:bg-gray-800 flex items-center justify-center shrink-0">
                        <span className="text-xs font-bold text-slate-500 dark:text-slate-400 tabular-nums">{e.day}</span>
                      </div>
                      <span className="text-base shrink-0" aria-hidden="true">{e.icon}</span>
                      <div className="flex-1 min-w-0">
                        <p className="text-sm font-medium text-brand-black dark:text-white truncate">{e.merchant}</p>
                        <p className="text-xs text-slate-400 dark:text-slate-500 truncate">{e.category}</p>
                      </div>
                      <p className="text-sm font-semibold text-brand-black dark:text-white shrink-0 tabular-nums">{fmtCents(e.cents)}</p>
                      {bill && (
                        <BillFeedbackButton
                          merchantKey={bill.merchant}
                          frequencyMonths={bill.frequencyMonths}
                          frequencyDays={bill.frequencyDays}
                        />
                      )}
                    </div>
                  );
                })}
              </div>
            </section>
          ))}

          <p className="text-xs text-slate-400 dark:text-slate-500 text-center">
            Dates are estimated from your transaction history. Actual charge dates may vary by 1–2 days.
          </p>
        </>
      )}
    </div>
  );
}
