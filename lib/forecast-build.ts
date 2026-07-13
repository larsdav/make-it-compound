/**
 * Shared cash-flow-forecast builder — the single source of the 12-week
 * projection used by BOTH the web /app/forecast page (Server Component) and
 * the mobile mirror GET /api/forecast. Moved out of the page (2026-06-10) so
 * the two surfaces can never drift; the payload types here are the contract
 * (ForecastClient re-declares them structurally).
 */

import type { CompoundEnv } from "@/lib/db/env";
import { getRecurringBillsForUser, getRecurringIncomeForUser } from "@/lib/recurring";
import { narrateForecastWeek } from "@/lib/ai/forecast-narrative";
import { getHouseholdReadScope, householdScopeSql } from "@/lib/household";
import {
  computeDiscretionary,
  getPlannedEvents,
  getGoalContributions,
  getRecurringWealthContributions,
} from "@/lib/forecast";
import { normalizeMerchant } from "@/lib/merchants/normalize";
import { getMethodPageContext, framedMethod } from "@/lib/budget-methods/page-context";
import { BUDGET_METHOD_INFO, fiftyThirtyTwentyTargetCents } from "@/lib/budget-methods/types";

export interface ForecastBillRow {
  key: string;
  merchant: string;
  icon: string;
  color: string;
  cents: number;
  /** Plaid Enrich merchant logo — rendered via MerchantAvatar with the
   *  category emoji fallback, matching the transactions page. Optional so
   *  older mobile builds / cached payloads degrade to the emoji. */
  logoUrl?: string | null;
}
export interface ForecastIncomeRow {
  key: string;
  source: string;
  icon: string;
  color: string;
  cents: number;
  /** Same semantics as ForecastBillRow.logoUrl. */
  logoUrl?: string | null;
}
export interface ForecastPlannedRow {
  id: string;
  label: string;
  cents: number;
  occursOn: string;
}

export interface ForecastWeekRow {
  weekLabel: string;
  startDate: string;
  endDate: string;
  bills: ForecastBillRow[];
  income: ForecastIncomeRow[];
  plannedExpenses: ForecastPlannedRow[];
  plannedIncome: ForecastPlannedRow[];
  goalOutflowCents: number;
  /** Per-week saving/investing set-aside (kind='transfer'). Leaves liquid cash
   *  so it's folded into the outflow, but it's wealth-building, not spending. */
  wealthOutflowCents: number;
  discretionaryCents: number;
}

export interface ForecastPlannedEventOut {
  id: string;
  kind: "expense" | "income";
  label: string;
  amountCents: number;
  occursOn: string;
  recurrence: "none" | "monthly";
}

/** Method-committed monthly amounts the projection should keep visible —
 *  the user's budget method promises these leave the spendable pool every
 *  month (PYF savings transfer, plan-ahead sinking set-aside, 50/30/20
 *  savings target). Informational overlay: never subtracted from the
 *  projection math (the wealth/goal rows already capture observed
 *  transfers — double-counting would skew the low-balance warning). */
export interface ForecastMethodCommitments {
  methodName: string;
  items: { label: string; monthlyCents: number }[];
}

export interface BuiltForecastPayload {
  liquidCents: number;
  weeks: ForecastWeekRow[];
  lowBalanceCents: number;
  discretionary: { weeklyAvgCents: number; weeklyStddevCents: number; weeksObserved: number };
  goalContribs: { goalId: string; goalName: string; monthlyAvgCents: number }[];
  wealthContributions: {
    savingMonthlyCents: number;
    investingMonthlyCents: number;
    totalMonthlyCents: number;
  };
  narratives: Record<string, string>;
  moreLowWeeks: number;
  plannedEvents: ForecastPlannedEventOut[];
  hasData: boolean;
  todayIso: string;
  /** Method-aware overlay — null when no completed setup / no commitments. */
  methodCommitments: ForecastMethodCommitments | null;
}

/** Compute the method-committed monthly amounts (see ForecastMethodCommitments). */
async function buildMethodCommitments(
  userId: string,
  env: CompoundEnv,
): Promise<ForecastMethodCommitments | null> {
  const ctx = await getMethodPageContext(env, userId).catch(() => null);
  if (!ctx) return null;
  const method = framedMethod(ctx);
  if (!method || !ctx.setup) return null;
  const name = BUDGET_METHOD_INFO[method].name;
  switch (method) {
    case "pay_yourself_first": {
      const target = ctx.setup.payYourselfFirstData.savings_target_cents;
      return target > 0
        ? { methodName: name, items: [{ label: "Savings transfer (pay yourself first)", monthlyCents: target }] }
        : null;
    }
    case "plan_ahead": {
      const sinking = ctx.setup.methodData.sinking_total_cents;
      return sinking > 0
        ? { methodName: name, items: [{ label: "Sinking-fund set-aside", monthlyCents: sinking }] }
        : null;
    }
    case "fifty_thirty_twenty": {
      const target = fiftyThirtyTwentyTargetCents(
        ctx.setup.monthlyIncomeCents,
        ctx.setup.fiftyThirtyTwentyData.savings_target_pct,
      );
      return target !== null && target > 0
        ? {
            methodName: name,
            items: [{
              label: `Savings target (${ctx.setup.fiftyThirtyTwentyData.savings_target_pct}%)`,
              monthlyCents: target,
            }],
          }
        : null;
    }
    // Zero-based assigns every dollar inside its categories; custom buckets
    // are coach-defined spending groups; envelopes are spending limits, not
    // set-asides — none has a single standing monthly commitment to overlay.
    case "zero_based":
    case "custom":
    case "envelope":
      return null;
  }
}

function fmtDate(d: Date) {
  return d.toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
}

export async function buildForecastPayload(
  userId: string,
  env: CompoundEnv,
  timezone: string | null,
): Promise<BuiltForecastPayload> {
  const scope = await getHouseholdReadScope(userId, env);
  const acctSc = householdScopeSql(scope, "user_id");
  const piSc = householdScopeSql(scope, "user_id");

  // 12-week window — pre-compute the end-date so getPlannedEvents can
  // expand monthly-recurring events in a bounded way.
  const now = new Date();
  const todayUTC = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  const dayOfWeek = todayUTC.getUTCDay();
  const daysToMonday = dayOfWeek === 0 ? -6 : 1 - dayOfWeek;
  const weekStart = new Date(todayUTC);
  weekStart.setUTCDate(todayUTC.getUTCDate() + daysToMonday);
  const windowEnd = new Date(weekStart);
  windowEnd.setUTCDate(weekStart.getUTCDate() + 12 * 7 - 1);
  const windowEndIso = windowEnd.toISOString().slice(0, 10);

  // Parallel fetch — six independent reads:
  //   balance (DB_CORE), bills + income (KV-cached), planned events (DB_CORE),
  //   goal contributions (DB_CORE), recurring wealth set-aside (core+ledger).
  //   Discretionary runs after because it needs the recurring-bill merchant
  //   set to avoid double-counting bills.
  const [balancesRes, bills, income, plannedRaw, goalContribs, wealth] = await Promise.all([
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
    getRecurringBillsForUser(userId, env, timezone),
    getRecurringIncomeForUser(userId, env),
    getPlannedEvents(userId, env, scope, windowEndIso),
    getGoalContributions(userId, env, scope),
    getRecurringWealthContributions(userId, env, scope),
  ]);

  // Recurring saving/investing set-aside spread across ~4.33 weeks/month. These
  // are kind='transfer' (excluded from discretionary) but DO leave liquid cash,
  // so the forecast must subtract them or it over-states the runway.
  const wealthWeeklyCents = Math.round(wealth.totalMonthlyCents * (12 / 52));

  // Discretionary burn excludes the recurring-bill merchants (surfaced as
  // their own line items) so they aren't double-counted in the projection.
  const billMerchantKeys = new Set(
    bills.map((b) => normalizeMerchant(b.merchant)).filter((k) => k.length > 0),
  );
  const burn = await computeDiscretionary(userId, env, scope, billMerchantKeys);

  const liquidCents = balancesRes?.total ?? 0;

  function isChargeMonth(anchor: string, frequencyMonths: number, ym: string): boolean {
    if (!anchor || frequencyMonths <= 1) return true;
    const [ay, am] = anchor.split("-").map(Number) as [number, number];
    const [ty, tm] = ym.split("-").map(Number) as [number, number];
    const delta = (ty - ay) * 12 + (tm - am);
    if (delta < 0) return false;
    return delta % frequencyMonths === 0;
  }

  const currentYM = `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, "0")}`;
  const todayIso = now.toISOString().slice(0, 10);
  const weeks: ForecastWeekRow[] = [];

  // Project weekly / biweekly income on its real cadence, stepping forward
  // from the last observed paycheck. Modeling sub-monthly pay as a single
  // monthly deposit (the calendar path below) undercounts a biweekly earner
  // by ~50% — the main reason the forecast trended down for cash-flow-positive
  // users. Stepping strictly *after* lastDate also naturally skips paychecks
  // already in the bank, so no separate "seen" guard is needed.
  const weekStartIso = weekStart.toISOString().slice(0, 10);
  const subMonthlyIncomeDates = new Map<string, string[]>();
  for (const inc of income) {
    if (!inc.frequencyDays || inc.frequencyDays <= 0 || !inc.lastDate) continue;
    const incKey = `${inc.source}#${inc.typicalCents}`;
    const [ly, lm, ld] = inc.lastDate.split("-").map(Number) as [number, number, number];
    let cur = Date.UTC(ly, lm - 1, ld);
    const dates: string[] = [];
    for (let i = 0; i < 60; i++) {
      cur += inc.frequencyDays * 86_400_000;
      const iso = new Date(cur).toISOString().slice(0, 10);
      if (iso > windowEndIso) break;
      if (iso >= weekStartIso) dates.push(iso);
    }
    subMonthlyIncomeDates.set(incKey, dates);
  }

  for (let w = 0; w < 12; w++) {
    const wStart = new Date(weekStart);
    wStart.setUTCDate(weekStart.getUTCDate() + w * 7);
    const wEnd = new Date(wStart);
    wEnd.setUTCDate(wStart.getUTCDate() + 6);
    const wStartIso = wStart.toISOString().slice(0, 10);
    const wEndIso = wEnd.toISOString().slice(0, 10);

    const monthsToCheck = new Set<string>();
    {
      const d = new Date(wStart);
      while (d <= wEnd) {
        monthsToCheck.add(`${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`);
        d.setUTCDate(d.getUTCDate() + 1);
      }
    }

    const weekBills: ForecastWeekRow["bills"] = [];
    for (const bill of bills) {
      for (const ym of monthsToCheck) {
        if (!isChargeMonth(bill.anchorMonth, bill.frequencyMonths, ym)) continue;
        const [yr, mo] = ym.split("-").map(Number) as [number, number];
        const lastDay = new Date(Date.UTC(yr, mo, 0)).getUTCDate();
        const day = Math.min(bill.typicalDay, lastDay);
        const billDate = new Date(Date.UTC(yr, mo - 1, day));
        if (billDate < wStart || billDate > wEnd) continue;
        if (ym === currentYM && bill.seenThisMonth) continue;
        const cents = bill.expectedCents ?? bill.typicalCents;
        weekBills.push({
          // Composite key — two bills with the same merchant name but
          // different amounts (rare but possible) shouldn't be deduped away.
          key: `${bill.merchant}#${cents}`,
          merchant: bill.merchant,
          icon: bill.icon,
          color: bill.color,
          cents,
          logoUrl: bill.logoUrl ?? null,
        });
      }
    }
    const seenBills = new Set<string>();
    const dedupedBills = weekBills.filter((b) => {
      if (seenBills.has(b.key)) return false;
      seenBills.add(b.key);
      return true;
    });

    const weekIncome: ForecastWeekRow["income"] = [];
    for (const inc of income) {
      const incKey = `${inc.source}#${inc.typicalCents}`;
      // Weekly / biweekly pay: placed on its projected cadence dates.
      if (inc.frequencyDays && inc.frequencyDays > 0) {
        const occ = subMonthlyIncomeDates.get(incKey) ?? [];
        if (occ.some((d) => d >= wStartIso && d <= wEndIso)) {
          weekIncome.push({
            key: incKey,
            source: inc.source,
            icon: inc.icon,
            color: inc.color,
            cents: inc.typicalCents,
            logoUrl: inc.logoUrl ?? null,
          });
        }
        continue;
      }
      // Monthly+ pay: placed on the typical day-of-month each charge month.
      for (const ym of monthsToCheck) {
        if (!isChargeMonth(inc.anchorMonth, inc.frequencyMonths, ym)) continue;
        const [yr, mo] = ym.split("-").map(Number) as [number, number];
        const lastDay = new Date(Date.UTC(yr, mo, 0)).getUTCDate();
        const day = Math.min(inc.typicalDay, lastDay);
        const incDate = new Date(Date.UTC(yr, mo - 1, day));
        if (incDate < wStart || incDate > wEnd) continue;
        if (ym === currentYM && inc.seenThisMonth) continue;
        weekIncome.push({
          key: incKey,
          source: inc.source,
          icon: inc.icon,
          color: inc.color,
          cents: inc.typicalCents,
          logoUrl: inc.logoUrl ?? null,
        });
      }
    }
    const seenInc = new Set<string>();
    const dedupedIncome = weekIncome.filter((i) => {
      if (seenInc.has(i.key)) return false;
      seenInc.add(i.key);
      return true;
    });

    // Planned events that occur inside this week.
    const plannedExpenses = plannedRaw
      .filter((e) => e.kind === "expense" && e.occursOn >= wStartIso && e.occursOn <= wEndIso)
      .map((e) => ({ id: e.id, label: e.label, cents: e.amountCents, occursOn: e.occursOn }));
    const plannedIncome = plannedRaw
      .filter((e) => e.kind === "income" && e.occursOn >= wStartIso && e.occursOn <= wEndIso)
      .map((e) => ({ id: e.id, label: e.label, cents: e.amountCents, occursOn: e.occursOn }));

    // Goal contributions: spread monthly average across ~4.33 weeks.
    // Each active goal that hit ≥2 deposits in the last 90d gets a
    // per-week pull. Stays implicit (not a line item) so the week list
    // doesn't get cluttered — it shows as part of discretionary on hover.
    const goalWeeklyCents = goalContribs.reduce(
      (s, g) => s + Math.round(g.monthlyAvgCents * (12 / 52)),
      0,
    );

    weeks.push({
      weekLabel: `${fmtDate(wStart)} – ${fmtDate(wEnd)}`,
      startDate: wStartIso,
      endDate: wEndIso,
      bills: dedupedBills,
      income: dedupedIncome,
      plannedExpenses,
      plannedIncome,
      goalOutflowCents: goalWeeklyCents,
      wealthOutflowCents: wealthWeeklyCents,
      discretionaryCents: burn.weeklyAvgCents,
    });
  }

  // Low-balance threshold (kept identical to v1 logic).
  const totalRecurringOut = weeks.reduce(
    (s, w) => s + w.bills.reduce((b, x) => b + x.cents, 0),
    0,
  );
  const avgWeeklyRecurringOut = totalRecurringOut > 0 ? Math.round(totalRecurringOut / 12) : 0;
  const lowBalanceCents = Math.max(avgWeeklyRecurringOut + burn.weeklyAvgCents, 20_000);

  // Pre-compute the default (no-toggle, no-planned-events-excluded)
  // running balance so we can pick which weeks are "low" for AI narration.
  // The web client component reruns this math when the user toggles things —
  // but AI narration is server-side + cached, so we only ask for weeks
  // that are low under the default scenario.
  let defaultBal = liquidCents;
  const defaultRunning: {
    startDate: string;
    balance: number;
    outflow: number;
    bills: { merchant: string; cents: number }[];
  }[] = [];
  for (const w of weeks) {
    const billsOut = w.bills.reduce((s, b) => s + b.cents, 0);
    const plannedOut = w.plannedExpenses.reduce((s, b) => s + b.cents, 0);
    const incomeIn = w.income.reduce((s, i) => s + i.cents, 0);
    const plannedIn = w.plannedIncome.reduce((s, i) => s + i.cents, 0);
    const out = billsOut + plannedOut + w.goalOutflowCents + w.wealthOutflowCents + w.discretionaryCents;
    const inn = incomeIn + plannedIn;
    defaultBal = defaultBal + inn - out;
    defaultRunning.push({
      startDate: w.startDate,
      balance: defaultBal,
      outflow: out,
      bills: w.bills,
    });
  }

  // AI narration for up to 2 low weeks under the default scenario.
  // Anything beyond gets a "(more low weeks ahead)" hint client-side.
  const lowDefaults = defaultRunning.filter((r) => r.balance < lowBalanceCents).slice(0, 2);
  const narratives: Record<string, string> = {};
  await Promise.all(
    lowDefaults.map(async (r) => {
      const text = await narrateForecastWeek(
        userId,
        {
          weekStartDate: r.startDate,
          startBalanceCents: r.balance + r.outflow,
          endBalanceCents: r.balance,
          bills: r.bills,
        },
        env,
      );
      narratives[r.startDate] = text;
    }),
  );

  const moreLowWeeks =
    defaultRunning.filter((r) => r.balance < lowBalanceCents).length - lowDefaults.length;

  const hasData =
    bills.length > 0 || income.length > 0 || plannedRaw.length > 0 || burn.weeksObserved >= 2;

  const methodCommitments = await buildMethodCommitments(userId, env);

  return {
    liquidCents,
    weeks,
    lowBalanceCents,
    discretionary: {
      weeklyAvgCents: burn.weeklyAvgCents,
      weeklyStddevCents: burn.weeklyStddevCents,
      weeksObserved: burn.weeksObserved,
    },
    goalContribs,
    wealthContributions: {
      savingMonthlyCents: wealth.savingMonthlyCents,
      investingMonthlyCents: wealth.investingMonthlyCents,
      totalMonthlyCents: wealth.totalMonthlyCents,
    },
    narratives,
    moreLowWeeks: Math.max(0, moreLowWeeks),
    plannedEvents: plannedRaw.map((e) => ({
      // Strip the synthetic "#N" suffix on monthly expansions when
      // surfacing the manage-list — the user only ever sees the parent row.
      id: e.id.includes("#") ? e.id.split("#")[0]! : e.id,
      kind: e.kind,
      label: e.label,
      amountCents: e.amountCents,
      occursOn: e.occursOn,
      recurrence: e.recurrence,
    })),
    hasData,
    todayIso,
    methodCommitments,
  };
}
