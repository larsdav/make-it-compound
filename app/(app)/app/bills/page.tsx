import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { getRequestUser } from "@/lib/auth/request-user";
import { getRequestProfile } from "@/lib/auth/request-profile";
import { getEnvAsync } from "@/lib/cf-context";
import { getRecurringBillsForUser, getRecurringIncomeForUser, type RecurringBill } from "@/lib/recurring";
import { getHouseholdReadScope, householdScopeSql } from "@/lib/household";
import { buildCashflowCalendar } from "@/lib/cashflow-calendar";
import { fmtCents } from "@/lib/format";
import BillFeedbackButton from "./BillFeedbackButton";
import PageShell from "@/components/app/PageShell";
import PageHeader from "@/components/app/PageHeader";
import { computePlanAheadBillsCoverage } from "@/lib/budget-methods/plan-ahead/bills-coverage";

export const metadata: Metadata = {
  title: "Bill Calendar",
  robots: { index: false, follow: false },
};

function monthLabel(ym: string) {
  const [yr, mo] = ym.split("-").map(Number) as [number, number];
  return new Date(Date.UTC(yr, mo - 1, 1)).toLocaleDateString("en-US", { month: "long", year: "numeric", timeZone: "UTC" });
}

interface BillEntry {
  day:             number;
  merchant:        string;
  icon:            string;
  color:           string;
  category:        string;
  cents:           number;
  paid:            boolean;
  /** True when the user has pinned an expected amount for this merchant
   *  (migration 0034). UI surfaces a subtle "set" indicator so the user
   *  knows the displayed value is their assertion, not the auto average. */
  amountPinned:    boolean;
  /** True when the most recent actual charge fell outside the user's
   *  expected ± tolerance band. Surfaced as a ⚠ in the row + tooltip. */
  amountOutOfBand: boolean;
  /** Unique key within the month — merchant + occurrence index for sub-monthly bills. */
  entryKey:        string;
}

/**
 * For sub-monthly bills (frequencyDays set), project every occurrence that
 * falls within the given month. Uses lastDate as the anchor and steps forward
 * or backward by frequencyDays to find all hits in [1, daysInMonth].
 *
 * Returns an array of day-of-month numbers (1-based), deduplicated and sorted.
 */
function projectSubMonthlyDays(lastDate: string, frequencyDays: number, yr: number, mo: number, daysInMonth: number): number[] {
  // Parse anchor as UTC to avoid local-timezone drift.
  const anchor = new Date(lastDate + "T00:00:00Z");
  const anchorMs = anchor.getTime();

  // First day of the target month in ms.
  const monthStartMs = Date.UTC(yr, mo - 1, 1);
  const monthEndMs   = Date.UTC(yr, mo - 1, daysInMonth);

  const freqMs = frequencyDays * 86_400_000;

  // How many steps from anchor to reach the target month window?
  // We find the nearest occurrence at or before monthStartMs, then walk forward.
  const stepsToStart = Math.floor((monthStartMs - anchorMs) / freqMs);
  // Start one step before to avoid off-by-one when anchor is inside the month.
  const startMs = anchorMs + (stepsToStart - 1) * freqMs;

  const days = new Set<number>();
  let cur = startMs;
  // Walk forward collecting all occurrences within the month (cap at 60 steps for safety).
  for (let i = 0; i < 60; i++) {
    if (cur > monthEndMs) break;
    if (cur >= monthStartMs) {
      const d = new Date(cur).getUTCDate();
      days.add(d);
    }
    cur += freqMs;
  }

  return Array.from(days).sort((a, b) => a - b);
}

/** Months between two YYYY-MM strings. Returns b - a (signed). */
function monthDiff(a: string, b: string): number {
  const [ay, am] = a.split("-").map(Number) as [number, number];
  const [by, bm] = b.split("-").map(Number) as [number, number];
  return (by - ay) * 12 + (bm - am);
}

/**
 * Does this bill produce a charge in the given month (YYYY-MM)?
 *
 * Monthly cadence (freqMonths=1) → always yes.
 * Quarterly/annual (>1)         → only when (monthDiff from anchor) % freq === 0.
 * Sub-monthly (days set)        → always yes (one representative entry per
 *                                 month; multiple weekly/biweekly occurrences
 *                                 are summarized by the days-cadence badge).
 *
 * Bills without an anchorMonth (shouldn't happen — membership requires ≥1
 * observation) fall back to "yes" so they aren't silently dropped.
 */
function billHitsMonth(bill: RecurringBill, ym: string): boolean {
  if (bill.frequencyDays && bill.frequencyDays > 0) return true;
  const freq = bill.frequencyMonths > 0 ? bill.frequencyMonths : 1;
  if (freq === 1) return true;
  if (!bill.anchorMonth) return true;
  const diff = monthDiff(bill.anchorMonth, ym);
  if (diff < 0) return false;
  return diff % freq === 0;
}

export default async function BillsPage() {
  const user = await getRequestUser();
  if (!user) redirect("/login");

  const env = await getEnvAsync();
  // Timezone comes from the middleware-stamped profile header — saves a
  // D1 round-trip. Falls back to a direct read if the header isn't set
  // (e.g. an internal redirect that bypassed middleware).
  const cachedProfile = await getRequestProfile();
  const tz = cachedProfile
    ? cachedProfile.preferredTimezone
    : (await env.DB_CORE
        .prepare("SELECT preferred_timezone FROM profiles WHERE id = ? LIMIT 1")
        .bind(user.id)
        .first<{ preferred_timezone: string | null }>())?.preferred_timezone ?? null;
  // Bills (for the calendar) plus the two extra inputs that turn a bills-only
  // calendar into a cash calendar: recurring income (paydays) and the current
  // liquid balance (the projection's starting point). Parallel — independent.
  const scope = await getHouseholdReadScope(user.id, env);
  const acctSc = householdScopeSql(scope, "user_id");
  const piSc   = householdScopeSql(scope, "user_id");
  const [allBills, income, balanceRow] = await Promise.all([
    getRecurringBillsForUser(user.id, env, tz),
    getRecurringIncomeForUser(user.id, env),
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
  ]);

  // Calendar surface = active bills only. Stale (likely cancelled) bills
  // would otherwise litter the calendar with charges that never come.
  // They still get a banner up top with a link to manage them.
  const bills      = allBills.filter((b) => !b.stale);
  const staleBills = allBills.filter((b) =>  b.stale);

  // Plan-ahead tie-in: which detected bills the fixed-bills bucket covers.
  // Null for every other method / no completed setup. Best-effort.
  const planCoverage = await computePlanAheadBillsCoverage(env, user.id, bills).catch(() => null);

  const now    = new Date();
  const thisYM = `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, "0")}`;
  const today  = now.getUTCDate();

  // ── Cash projection ────────────────────────────────────────────────────
  // Project the running liquid balance forward from today across the bills +
  // paychecks, so the calendar can shade days where the balance dips below
  // zero (overdraft risk) — the thing a bills-only calendar can't show. Pure +
  // tested helper (lib/cashflow-calendar). lowBalanceCents=0 → flag only days
  // projected to go negative, so we never cry wolf at users with a cushion.
  const liquidCents = balanceRow?.total ?? 0;
  const projectionDays = buildCashflowCalendar({
    today: now,
    horizonDays: 45,
    startBalanceCents: liquidCents,
    bills: bills.map((b) => ({
      merchant: b.merchant, icon: b.icon, color: b.color,
      typicalDay: b.typicalDay, frequencyMonths: b.frequencyMonths,
      anchorMonth: b.anchorMonth, typicalCents: b.typicalCents,
      expectedCents: b.expectedCents, seenThisMonth: b.seenThisMonth,
    })),
    income: income.map((i) => ({
      source: i.source, icon: i.icon, color: i.color,
      typicalDay: i.typicalDay, frequencyMonths: i.frequencyMonths,
      anchorMonth: i.anchorMonth, typicalCents: i.typicalCents,
      seenThisMonth: i.seenThisMonth, frequencyDays: i.frequencyDays, lastDate: i.lastDate,
    })),
    planned: [],
    dailyDiscretionaryCents: 0,
    lowBalanceCents: 0,
  });
  // Index this-month projections by day-of-month for the hero grid overlay.
  const projByDom = new Map<number, { balanceCents: number; low: boolean; payday: boolean }>();
  for (const d of projectionDays) {
    if (d.iso.slice(0, 7) !== thisYM) continue;
    projByDom.set(d.dayOfMonth, {
      balanceCents: d.balanceCents,
      low: d.low,
      payday: d.events.some((e) => e.type === "income" || e.type === "planned_income"),
    });
  }
  const troughDay = projectionDays
    .filter((d) => d.iso >= now.toISOString().slice(0, 10))
    .reduce<typeof projectionDays[number] | null>((m, d) => (!m || d.balanceCents < m.balanceCents ? d : m), null);
  const hasNegativeDay = projectionDays.some((d) => d.low);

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
    const [ymYr, ymMo] = ym.split("-").map(Number) as [number, number];

    // Only project bills onto months where their cadence actually lands —
    // otherwise a quarterly Costco charge appears in all 3 months.
    const entries: BillEntry[] = bills
      .filter((b) => billHitsMonth(b, ym))
      .flatMap((b) => {
        const cents = b.expectedCents ?? b.typicalCents;
        const paid  = ym === thisYM && b.seenThisMonth;
        const base  = {
          merchant:        b.merchant,
          icon:            b.icon,
          color:           b.color,
          category:        b.category,
          cents,
          paid,
          amountPinned:    b.expectedCents !== null,
          amountOutOfBand: b.amountOutOfBand,
        };

        if (b.frequencyDays && b.frequencyDays > 0 && b.lastDate) {
          // Expand into every occurrence within this month.
          const occurrenceDays = projectSubMonthlyDays(b.lastDate, b.frequencyDays, ymYr, ymMo, days);
          // If projection returns nothing (shouldn't happen), fall back to typicalDay.
          const fallback = occurrenceDays.length === 0 ? [Math.min(b.typicalDay, days)] : occurrenceDays;
          return fallback.map((day, idx) => ({
            ...base,
            day,
            entryKey: `${b.merchant}__${idx}`,
          }));
        }

        // Monthly+ cadence — single entry.
        return [{
          ...base,
          day:      Math.min(b.typicalDay, days),
          entryKey: b.merchant,
        }];
      })
      .sort((a, b) => a.day - b.day);

    const byDay: Record<number, BillEntry[]> = {};
    for (const e of entries) {
      (byDay[e.day] ??= []).push(e);
    }

    const totalCents = entries.reduce((s, e) => s + e.cents, 0);
    const paidCents  = entries.filter((e) => e.paid).reduce((s, e) => s + e.cents, 0);
    return { ym, days, firstDow, entries, byDay, totalCents, paidCents };
  });

  // Empty state covers the truly-no-data case. When every detected bill
  // is stale the calendar will be empty too, but the banner above gives
  // the user a clear next step instead of the "no bills yet" message.
  const hasData = allBills.length > 0;

  // "$X due in next 7 days" callout — surfaces the most actionable info.
  // Checks both the current month and the next month so bills that fall in
  // the first few days of next month are included when today is near month-end.
  const todayUtc = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), today);
  const sevenDaysOut = todayUtc + 7 * 86400000;
  const nextMonthYM = (() => {
    const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1));
    return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
  })();
  const nextMonthDays = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 2, 0)).getUTCDate();
  const next7DueCents = bills.reduce((sum, b) => {
    const cents = b.expectedCents ?? b.typicalCents;

    if (b.frequencyDays && b.frequencyDays > 0 && b.lastDate) {
      // Sub-monthly bills (weekly, bi-weekly): project actual occurrence dates
      // and count each one that falls in the window. typicalDay is unreliable
      // for these — use the same projection the calendar uses.
      const curMonthOccurrences = projectSubMonthlyDays(b.lastDate, b.frequencyDays, now.getUTCFullYear(), now.getUTCMonth() + 1, months[0]!.days);
      for (const dom of curMonthOccurrences) {
        const occUtc = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), dom);
        if (occUtc >= todayUtc && occUtc <= sevenDaysOut) sum += cents;
      }
      const nextYr = now.getUTCMonth() === 11 ? now.getUTCFullYear() + 1 : now.getUTCFullYear();
      const nextMo = (now.getUTCMonth() + 1) % 12 + 1;
      const nextOccurrences = projectSubMonthlyDays(b.lastDate, b.frequencyDays, nextYr, nextMo, nextMonthDays);
      for (const dom of nextOccurrences) {
        const occUtc = Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, dom);
        if (occUtc >= todayUtc && occUtc <= sevenDaysOut) sum += cents;
      }
      return sum;
    }

    // Monthly+ cadence — single occurrence per charge month.
    // Current month
    if (!b.seenThisMonth && billHitsMonth(b, thisYM)) {
      const billUtc = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), Math.min(b.typicalDay, months[0]!.days));
      if (billUtc >= todayUtc && billUtc <= sevenDaysOut) return sum + cents;
    }
    // Next month (catches bills due in the first few days of the next month)
    if (billHitsMonth(b, nextMonthYM)) {
      const billUtc = Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, Math.min(b.typicalDay, nextMonthDays));
      if (billUtc >= todayUtc && billUtc <= sevenDaysOut) return sum + cents;
    }
    return sum;
  }, 0);

  const weekdayLabels = ["S", "M", "T", "W", "T", "F", "S"];

  return (
    <PageShell width="standard" className="space-y-6">
      <PageHeader
        eyebrow="Money"
        title="Bill Calendar"
        description={
          <>
            Expected billing dates for your recurring expenses.{" "}
            <Link href="/app/subscriptions" className="text-brand-green hover:text-brand-gold underline-offset-2 hover:underline">
              Manage subscriptions →
            </Link>
          </>
        }
      />

      {/* Stale-bills banner — bills that haven't charged in 1.5x their
          expected cadence are likely cancelled. Hidden from the calendar
          to avoid clutter, but surfaced here so the user can confirm or
          restore them on the subscriptions page. */}
      {staleBills.length > 0 && (
        <Link
          href="/app/subscriptions"
          className="block bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-900/40 rounded-2xl px-5 py-4 hover:bg-amber-100 dark:hover:bg-amber-950/40 transition-colors"
        >
          <div className="flex items-center justify-between gap-4">
            <div>
              <p className="text-xs font-bold text-amber-700 dark:text-amber-400 uppercase tracking-widest">Possibly Cancelled</p>
              <p className="text-sm text-amber-900 dark:text-amber-200 mt-0.5">
                <span className="font-bold">{staleBills.length}</span> recurring charge{staleBills.length === 1 ? " hasn't" : "s haven't"} hit the expected window — hidden from the calendar. Review →
              </p>
            </div>
            <span className="text-2xl" aria-hidden="true">ðŸ’¸</span>
          </div>
        </Link>
      )}

      {/* Plan-ahead coverage band — detected bills not yet in the user's
          fixed-bills bucket quietly eat the day-to-day budget. Plan-ahead
          users with a completed setup only. */}
      {planCoverage && planCoverage.uncovered.length > 0 && (
        <Link
          href="/app/onboarding/plan-ahead"
          className="block bg-teal-50 dark:bg-ink-750 border border-teal-200 dark:border-white/8 rounded-2xl px-5 py-4 hover:bg-teal-100 dark:hover:bg-ink-700 transition-colors"
        >
          <div className="flex items-center justify-between gap-4">
            <div>
              <p className="text-xs font-bold text-teal-700 dark:text-teal-400 uppercase tracking-widest">Not in your plan</p>
              <p className="text-sm text-brand-black dark:text-ink-50 mt-0.5">
                <span className="font-bold">{planCoverage.uncovered.length}</span> recurring
                bill{planCoverage.uncovered.length === 1 ? "" : "s"} (~{fmtCents(planCoverage.uncoveredMonthlyCents)}/mo
                — {planCoverage.uncovered.slice(0, 3).map((u) => u.merchant).join(", ")}
                {planCoverage.uncovered.length > 3 ? ", …" : ""}) aren&apos;t in your fixed-bills
                bucket, so they come out of day-to-day spending. Add them to your plan →
              </p>
            </div>
            <span className="text-2xl" aria-hidden="true">🧺</span>
          </div>
        </Link>
      )}

      {!hasData ? (
        <div className="bg-white dark:bg-ink-800 rounded-2xl border border-stone-200/70 dark:border-white/8 shadow-sm p-10 text-center">
          <div className="w-14 h-14 rounded-2xl bg-stone-100 dark:bg-ink-750 flex items-center justify-center mx-auto mb-4 text-2xl">ðŸ“…</div>
          <p className="text-sm font-semibold text-brand-black dark:text-ink-50 mb-1">No recurring bills yet</p>
          <p className="text-xs text-gray-500 dark:text-ink-50/65 max-w-xs mx-auto">
            We auto-detect bills from 3+ months of transaction history. Once a few subscriptions or utilities show a pattern, they&apos;ll appear here.
          </p>
        </div>
      ) : (
        <>
          {/* Next-7-days callout */}
          {next7DueCents > 0 && (
            <div className="bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-900/40 rounded-2xl px-5 py-4 flex items-center justify-between gap-4">
              <div>
                <p className="text-xs font-bold text-amber-700 dark:text-amber-400 uppercase tracking-widest">Coming Up</p>
                <p className="text-sm text-amber-900 dark:text-amber-200 mt-0.5">
                  <span className="font-bold tabular-nums">{fmtCents(next7DueCents)}</span> in bills expected in the next 7 days.
                </p>
              </div>
              <span className="text-2xl" aria-hidden="true">⏰</span>
            </div>
          )}

          {/* Cash projection band — the running-balance intelligence the
              bills-only calendar lacked. Green when the projected balance
              stays positive through the window; rose when a day goes negative
              (overdraft risk before the next paycheck). */}
          {troughDay && (
            <div
              className={`rounded-2xl border px-5 py-4 flex items-center justify-between gap-4 ${
                hasNegativeDay
                  ? "border-rose-200 bg-rose-50 dark:border-rose-900/50 dark:bg-rose-950/30"
                  : "border-brand-green/30 bg-brand-green/5 dark:bg-pine/10"
              }`}
            >
              <div>
                <p className={`text-xs font-bold uppercase tracking-widest ${hasNegativeDay ? "text-rose-700 dark:text-rose-400" : "text-brand-green"}`}>
                  Cash projection
                </p>
                <p className="text-sm mt-0.5 text-brand-black dark:text-ink-50">
                  {hasNegativeDay ? (
                    <>Heads up — your balance is projected to dip to{" "}
                      <span className="font-bold tabular-nums">{fmtCents(troughDay.balanceCents)}</span> on{" "}
                      {new Date(troughDay.iso + "T00:00:00Z").toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" })}.
                      Move a bill or cover the gap before then.</>
                  ) : (
                    <>You&apos;re clear — projected to stay above{" "}
                      <span className="font-bold tabular-nums">{fmtCents(troughDay.balanceCents)}</span> through the next 6 weeks.</>
                  )}
                </p>
              </div>
              <span className="text-2xl" aria-hidden="true">{hasNegativeDay ? "⚠️" : "✅"}</span>
            </div>
          )}

          {/* Current-month calendar grid (the hero) */}
          {(() => {
            const { ym, days, firstDow, byDay, totalCents, paidCents } = byMonth[0]!;
            const remaining = totalCents - paidCents;
            // Build a 6Ã—7 grid of day numbers (or null for leading/trailing pad).
            const cells: (number | null)[] = [];
            for (let i = 0; i < firstDow; i++) cells.push(null);
            for (let d = 1; d <= days; d++) cells.push(d);
            while (cells.length % 7 !== 0) cells.push(null);

            return (
              <section>
                <div className="flex items-baseline justify-between mb-3">
                  <h2 className="text-lg font-bold text-brand-black dark:text-ink-50">{monthLabel(ym)}</h2>
                  <div className="text-right">
                    <p className="text-sm font-semibold text-brand-black dark:text-ink-50 tabular-nums">
                      {fmtCents(totalCents)}<span className="text-xs font-normal text-gray-500 dark:text-ink-50/65"> total</span>
                    </p>
                    {paidCents > 0 && (
                      <p className="text-xs text-gray-500 dark:text-ink-50/65 tabular-nums">{fmtCents(remaining)} remaining</p>
                    )}
                  </div>
                </div>

                <div className="bg-white dark:bg-ink-800 rounded-2xl border border-stone-200/70 dark:border-white/8 shadow-sm dark:shadow-none p-3 sm:p-4">
                  {/* Weekday header */}
                  <div className="grid grid-cols-7 gap-1 mb-1">
                    {weekdayLabels.map((w, i) => (
                      <div key={i} className="text-center text-[10px] font-semibold text-gray-500 dark:text-ink-50/65 uppercase tracking-wider py-1">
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
                      // Projection overlay — only for today + future days.
                      const proj = d >= today ? projByDom.get(d) : undefined;

                      return (
                        <div
                          key={d}
                          className={`aspect-square rounded-lg p-1 sm:p-1.5 flex flex-col text-left relative ${
                            isToday
                              ? "ring-2 ring-brand-green bg-brand-green/5"
                              : proj?.low
                                ? "bg-rose-50 dark:bg-rose-950/30 ring-1 ring-rose-200 dark:ring-rose-900/50"
                                : dayBills.length > 0
                                  ? "bg-stone-50 dark:bg-ink-750"
                                  : "bg-transparent"
                          }`}
                          title={proj ? `Projected balance ${fmtCents(proj.balanceCents)}` : undefined}
                        >
                          <div className="flex items-center justify-between">
                            <span className={`text-[10px] sm:text-xs font-semibold tabular-nums ${
                              isToday
                                ? "text-brand-green"
                                : isPast && dayBills.length > 0 && !allPaid
                                  ? "text-rose-500"
                                  : "text-gray-500 dark:text-ink-50/65"
                            }`}>
                              {d}
                            </span>
                            {proj?.payday && (
                              <span className="h-1.5 w-1.5 rounded-full bg-brand-green shrink-0" title="Payday" aria-label="Payday" />
                            )}
                          </div>
                          {dayBills.length > 0 && (
                            <div className="flex-1 flex flex-col justify-end gap-0.5 min-h-0">
                              <div className="flex gap-0.5 flex-wrap">
                                {dayBills.slice(0, 3).map((e) => (
                                  <span
                                    key={e.entryKey}
                                    className={`text-[10px] sm:text-xs leading-none ${e.paid ? "opacity-40" : ""}`}
                                    title={`${e.merchant} · ${fmtCents(e.cents)}${e.amountPinned ? " (set by you)" : ""}${e.amountOutOfBand ? " · ⚠ last charge off expected" : ""}${e.paid ? " (paid)" : ""}`}
                                  >
                                    {e.icon}
                                  </span>
                                ))}
                                {dayBills.length > 3 && (
                                  <span className="text-[9px] text-gray-500 dark:text-ink-50/65 font-semibold">+{dayBills.length - 3}</span>
                                )}
                              </div>
                              <span className={`hidden sm:block text-[9px] font-semibold tabular-nums ${allPaid ? "text-gray-500 dark:text-ink-50/65 line-through" : "text-gray-600 dark:text-ink-50/80"}`}>
                                {fmtCents(dayTotal)}
                              </span>
                            </div>
                          )}
                          {/* Projected overdraft amount on negative days. */}
                          {proj?.low && (
                            <span className="mt-auto block text-[9px] font-semibold leading-tight text-rose-600 dark:text-rose-400 tabular-nums">
                              {fmtCents(proj.balanceCents)}
                            </span>
                          )}
                        </div>
                      );
                    })}
                  </div>

                  {/* Legend / breakdown — full list under the grid */}
                  <details className="mt-4 group">
                    <summary className="cursor-pointer text-xs font-semibold text-gray-500 dark:text-ink-50/65 hover:text-brand-black dark:hover:text-ink-50 inline-flex items-center gap-1">
                      <span>Show all {byMonth[0]!.entries.length} bill{byMonth[0]!.entries.length === 1 ? "" : "s"}</span>
                      <svg className="w-3 h-3 transition-transform group-open:rotate-180" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 9l-7 7-7-7" />
                      </svg>
                    </summary>
                    <div className="mt-3 divide-y divide-stone-100 dark:divide-white/8">
                      {byMonth[0]!.entries.map((e) => {
                        const bill = bills.find(b => b.merchant === e.merchant);
                        return (
                          <div key={e.entryKey} className={`flex items-center gap-3 py-2 ${e.paid ? "opacity-50" : ""}`}>
                            <div className={`w-9 h-9 rounded-xl flex flex-col items-center justify-center shrink-0 ${
                              e.paid
                                ? "bg-brand-green/10"
                                : e.day < today
                                  ? "bg-rose-50 dark:bg-rose-950/30"
                                  : "bg-stone-50 dark:bg-ink-750"
                            }`}>
                              <span className={`text-sm font-bold leading-none tabular-nums ${
                                e.paid ? "text-brand-green" : e.day < today ? "text-rose-500" : "text-brand-black dark:text-ink-50"
                              }`}>{e.day}</span>
                            </div>
                            <span className="text-base shrink-0" aria-hidden="true">{e.icon}</span>
                            <div className="flex-1 min-w-0">
                              <p className={`text-sm font-medium truncate ${e.paid ? "line-through text-gray-400" : "text-brand-black dark:text-ink-50"}`}>
                                {e.merchant}
                              </p>
                              <p className="text-xs text-gray-500 dark:text-ink-50/65 truncate flex items-center gap-1.5">
                                <span className="truncate">{e.category}</span>
                                {e.amountOutOfBand && !e.paid && (
                                  <span
                                    className="shrink-0 text-[9px] font-semibold uppercase tracking-wider text-amber-700 dark:text-amber-400 bg-amber-50 dark:bg-amber-950/30 px-1.5 py-0.5 rounded-full"
                                    title="Last actual charge fell outside the expected ± tolerance band"
                                  >
                                    ⚠ Off expected
                                  </span>
                                )}
                              </p>
                            </div>
                            <div className="text-right shrink-0">
                              <p className="text-sm font-semibold text-brand-black dark:text-ink-50 tabular-nums" title={e.amountPinned ? "Expected amount set by you" : undefined}>
                                {fmtCents(e.cents)}{e.amountPinned ? <span className="ml-0.5 text-emerald-600 dark:text-emerald-400" aria-hidden="true">·</span> : null}
                              </p>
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
                <h2 className="text-base font-bold text-brand-black dark:text-ink-50">{monthLabel(ym)}</h2>
                <p className="text-xs font-semibold text-gray-500 dark:text-ink-50/65 tabular-nums">
                  {fmtCents(totalCents)} <span className="font-normal">total</span>
                </p>
              </div>
              <div className="bg-white dark:bg-ink-800 rounded-2xl border border-stone-200/70 dark:border-white/8 shadow-sm dark:shadow-none divide-y divide-stone-50 dark:divide-white/8">
                {entries.map((e) => {
                  const bill = bills.find(b => b.merchant === e.merchant);
                  return (
                    <div key={e.entryKey} className="flex items-center gap-3 px-4 py-2.5">
                      <div className="w-9 h-9 rounded-xl bg-stone-50 dark:bg-ink-750 flex items-center justify-center shrink-0">
                        <span className="text-xs font-bold text-gray-500 dark:text-ink-50/65 tabular-nums">{e.day}</span>
                      </div>
                      <span className="text-base shrink-0" aria-hidden="true">{e.icon}</span>
                      <div className="flex-1 min-w-0">
                        <p className="text-sm font-medium text-brand-black dark:text-ink-50 truncate">{e.merchant}</p>
                        <p className="text-xs text-gray-500 dark:text-ink-50/65 truncate flex items-center gap-1.5">
                          <span className="truncate">{e.category}</span>
                          {e.amountOutOfBand && (
                            <span
                              className="shrink-0 text-[9px] font-semibold uppercase tracking-wider text-amber-700 dark:text-amber-400 bg-amber-50 dark:bg-amber-950/30 px-1.5 py-0.5 rounded-full"
                              title="Last actual charge fell outside the expected ± tolerance band"
                            >
                              ⚠ Off expected
                            </span>
                          )}
                        </p>
                      </div>
                      <p className="text-sm font-semibold text-brand-black dark:text-ink-50 shrink-0 tabular-nums" title={e.amountPinned ? "Expected amount set by you" : undefined}>
                        {fmtCents(e.cents)}{e.amountPinned ? <span className="ml-0.5 text-emerald-600 dark:text-emerald-400" aria-hidden="true">·</span> : null}
                      </p>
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

          <p className="text-xs text-gray-500 dark:text-ink-50/65 text-center">
            Dates are estimated from your transaction history. Actual charge dates may vary by 1–2 days.
          </p>
        </>
      )}
    </PageShell>
  );
}
