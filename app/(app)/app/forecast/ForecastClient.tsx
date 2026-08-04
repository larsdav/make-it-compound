"use client";

import Link from "next/link";
import { useMemo, useState, useTransition } from "react";
import { toast } from "sonner";
import { createPlannedEvent, deletePlannedEvent } from "./actions";
import PageShell from "@/components/app/PageShell";
import PageHeader from "@/components/app/PageHeader";
import Button from "@/components/ui/Button";
import Card from "@/components/ui/Card";
import Alert from "@/components/ui/Alert";
import Input from "@/components/ui/Input";
import Select from "@/components/ui/Select";
import MerchantAvatar from "@/components/app/MerchantAvatar";
import { useFocusTrap } from "@/lib/hooks/useFocusTrap";
import { toastActionError } from "@/lib/errors/stale-deployment";

export interface BillRow   { key: string; merchant: string; icon: string; color: string; cents: number; logoUrl?: string | null }
export interface IncomeRow { key: string; source:   string; icon: string; color: string; cents: number; logoUrl?: string | null }
export interface PlannedRow { id: string; label: string; cents: number; occursOn: string }

export interface WeekRow {
  weekLabel:          string;
  startDate:          string;
  endDate:            string;
  bills:              BillRow[];
  income:             IncomeRow[];
  plannedExpenses:    PlannedRow[];
  plannedIncome:      PlannedRow[];
  goalOutflowCents:   number;
  /** Per-week saving/investing set-aside (kind='transfer'). Leaves liquid cash
   *  so it's folded into the outflow, but it's wealth-building, not spending. */
  wealthOutflowCents: number;
  discretionaryCents: number;
}

export interface PlannedEventOut {
  id:          string;
  kind:        "expense" | "income";
  label:       string;
  amountCents: number;
  occursOn:    string;
  recurrence:  "none" | "monthly";
}

export interface ForecastPayload {
  liquidCents:     number;
  weeks:           WeekRow[];
  lowBalanceCents: number;
  discretionary:   { weeklyAvgCents: number; weeklyStddevCents: number; weeksObserved: number };
  goalContribs:    { goalId: string; goalName: string; monthlyAvgCents: number }[];
  /** Recurring saving/investing set-aside (monthly avg, last 90d), for the
   *  "on track to set aside $X" summary. Zeros when the user has no tagged
   *  wealth-building categories. */
  wealthContributions: { savingMonthlyCents: number; investingMonthlyCents: number; totalMonthlyCents: number };
  narratives:      Record<string, string>;
  moreLowWeeks:    number;
  plannedEvents:   PlannedEventOut[];
  hasData:         boolean;
  todayIso:        string;
  /** Method-committed monthly amounts (PYF savings transfer, plan-ahead
   *  sinking set-aside, 50/30/20 savings target). Informational overlay —
   *  never folded into the projection math. Optional: older payload shapes
   *  (and methods with no standing commitment) omit it. */
  methodCommitments?: { methodName: string; items: { label: string; monthlyCents: number }[] } | null;
}

function fmt(cents: number) {
  return new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(cents / 100);
}

function fmtShort(cents: number) {
  const sign = cents < 0 ? "-" : "";
  const abs = Math.abs(cents);
  if (abs >= 100_000) return `${sign}$${Math.round(abs / 100_000)}k`;
  return `${sign}$${Math.round(abs / 100)}`;
}

export function ForecastClient({ payload }: { payload: ForecastPayload }) {
  const {
    liquidCents, weeks, lowBalanceCents, discretionary, goalContribs,
    wealthContributions, narratives, moreLowWeeks, plannedEvents, hasData, todayIso,
  } = payload;

  // What-if state — set of bill keys + planned-event ids the user has
  // toggled OFF in their scenario. Server data is untouched; toggling is
  // pure UI math so the user can experiment freely.
  const [excludedBills,   setExcludedBills]   = useState<Set<string>>(new Set());
  const [excludedPlanned, setExcludedPlanned] = useState<Set<string>>(new Set());
  const [includeDiscretionary, setIncludeDiscretionary] = useState(true);
  const [showBand, setShowBand] = useState(true);
  const [showPlanModal, setShowPlanModal] = useState(false);
  const [pending, startTransition] = useTransition();

  // Recompute running balance + bands client-side based on toggles.
  const computed = useMemo(() => {
    const rows: (WeekRow & {
      billsOut: number; plannedOut: number; plannedIn: number;
      incomeIn: number; goalOut: number; wealthOut: number; discOut: number;
      totalOut: number; totalIn: number;
      runningBalance: number; bandLow: number; bandHigh: number;
    })[] = [];
    let bal = liquidCents;
    let cumVar = 0;
    for (const w of weeks) {
      const billsOut = w.bills.reduce((s, b) =>
        excludedBills.has(b.key) ? s : s + b.cents, 0);
      const plannedOut = w.plannedExpenses.reduce((s, p) =>
        excludedPlanned.has(p.id) ? s : s + p.cents, 0);
      const plannedIn  = w.plannedIncome.reduce((s, p) =>
        excludedPlanned.has(p.id) ? s : s + p.cents, 0);
      const incomeIn   = w.income.reduce((s, i) => s + i.cents, 0);
      const goalOut    = w.goalOutflowCents;
      const wealthOut  = w.wealthOutflowCents;
      const discOut    = includeDiscretionary ? w.discretionaryCents : 0;
      const totalOut   = billsOut + plannedOut + goalOut + wealthOut + discOut;
      const totalIn    = incomeIn + plannedIn;
      bal = bal + totalIn - totalOut;
      // ±1σ band on cumulative variance (only the discretionary component
      // is variable; bills + planned are deterministic by user input).
      cumVar += includeDiscretionary ? discretionary.weeklyStddevCents ** 2 : 0;
      const sigma = Math.sqrt(cumVar);
      rows.push({
        ...w,
        billsOut, plannedOut, plannedIn, incomeIn, goalOut, wealthOut, discOut,
        totalOut, totalIn,
        runningBalance: bal,
        bandLow:        bal - sigma,
        bandHigh:       bal + sigma,
      });
    }
    return rows;
  }, [weeks, liquidCents, excludedBills, excludedPlanned, includeDiscretionary, discretionary.weeklyStddevCents]);

  const finalBal = computed[computed.length - 1]?.runningBalance ?? liquidCents;
  const totalProjectedOut = computed.reduce((s, w) => s + w.totalOut, 0);
  const totalProjectedIn  = computed.reduce((s, w) => s + w.totalIn,  0);

  function toggleBill(key: string) {
    setExcludedBills((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key); else next.add(key);
      return next;
    });
  }
  function togglePlanned(id: string) {
    setExcludedPlanned((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id); else next.add(id);
      return next;
    });
  }
  function resetScenario() {
    setExcludedBills(new Set());
    setExcludedPlanned(new Set());
    setIncludeDiscretionary(true);
  }

  const scenarioActive =
    excludedBills.size > 0 || excludedPlanned.size > 0 || !includeDiscretionary;

  return (
    <PageShell width="standard" className="space-y-6">
      <PageHeader
        eyebrow="Planning"
        title="Cash-Flow Forecast"
        description="12-week projection based on your recurring bills, typical spending, and current liquid balance."
      />

      <Alert variant="warning" title="Planning tool only — not a financial guarantee.">
        Projections depend on your spending patterns holding steady and your account data being fully synced.
        Actual results will vary. Do not make major financial decisions based solely on this forecast.
      </Alert>

      {/* Summary strip — 2-col on mobile, 4-col on sm+ */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 sm:gap-4">
        <SummaryCard label="Current Liquid" value={fmt(liquidCents)} negative={liquidCents < 0} />
        <SummaryCard label="Projected In (12 wk)" value={fmt(totalProjectedIn)} tone="emerald" />
        <SummaryCard label="Projected Out (12 wk)" value={fmt(totalProjectedOut)} />
        <SummaryCard label="Balance in 12 wk" value={fmt(finalBal)} negative={finalBal < 0} />
      </div>

      {!hasData ? (
        <EmptyState />
      ) : (
        <>
          {/* Sparkline */}
          <Sparkline
            rows={computed}
            threshold={lowBalanceCents}
            showBand={showBand && includeDiscretionary && discretionary.weeklyStddevCents > 0}
          />

          {/* Controls */}
          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              variant="primary"
              size="sm"
              onClick={() => setShowPlanModal(true)}
            >
              + Plan an event
            </Button>
            <label className="inline-flex items-center gap-2 text-xs sm:text-sm text-gray-600 dark:text-ink-50/80 min-h-[40px] px-3 rounded-xl border border-stone-200 dark:border-white/5 cursor-pointer select-none">
              <input
                type="checkbox"
                checked={includeDiscretionary}
                onChange={(e) => setIncludeDiscretionary(e.target.checked)}
                className="accent-brand-green"
              />
              Include typical spending{" "}
              {discretionary.weeklyAvgCents > 0 && (
                <span className="text-gray-400 hidden sm:inline">({fmt(discretionary.weeklyAvgCents)}/wk)</span>
              )}
            </label>
            <label className="inline-flex items-center gap-2 text-xs sm:text-sm text-gray-600 dark:text-ink-50/80 min-h-[40px] px-3 rounded-xl border border-stone-200 dark:border-white/5 cursor-pointer select-none">
              <input
                type="checkbox"
                checked={showBand}
                onChange={(e) => setShowBand(e.target.checked)}
                className="accent-brand-green"
              />
              Show range
            </label>
            {scenarioActive && (
              <button
                type="button"
                onClick={resetScenario}
                className="min-h-[40px] px-3 py-2 text-sm font-semibold rounded-xl text-amber-700 dark:text-amber-200 bg-amber-50 dark:bg-amber-950/30 hover:bg-amber-100 dark:hover:bg-amber-900/40"
              >
                Reset Scenario
              </button>
            )}
          </div>

          {/* Goal-contribution context — read-only info row */}
          {goalContribs.length > 0 && (
            <div className="text-xs text-gray-500 dark:text-ink-50/65 bg-stone-50 dark:bg-ink-800/40 rounded-xl px-4 py-2.5 border border-stone-100 dark:border-white/8">
              <span className="font-semibold text-gray-600 dark:text-ink-50/80">Goal funding:</span>{" "}
              {goalContribs.map((g, i) => (
                <span key={g.goalId}>
                  {i > 0 && ", "}
                  {g.goalName} (~{fmt(g.monthlyAvgCents)}/mo)
                </span>
              ))}
              <span className="ml-1 text-gray-400">— spread weekly into the forecast.</span>
            </div>
          )}

          {/* Wealth-building context — saving/investing set-aside. Framed
              positively (emerald): this outflow leaves cash but builds wealth,
              the inverse of a bill. */}
          {wealthContributions.totalMonthlyCents > 0 && (
            <div className="text-xs text-emerald-700 dark:text-emerald-300 bg-emerald-50 dark:bg-emerald-950/30 rounded-xl px-4 py-2.5 border border-emerald-100 dark:border-emerald-900/40">
              <span aria-hidden className="mr-1">📈</span>
              <span className="font-semibold">Building wealth:</span>{" "}
              on track to set aside ~{fmt(wealthContributions.totalMonthlyCents)}/mo
              {wealthContributions.savingMonthlyCents > 0 && wealthContributions.investingMonthlyCents > 0 && (
                <span className="text-emerald-600/80 dark:text-emerald-400/80">
                  {" "}({fmt(wealthContributions.savingMonthlyCents)} saved + {fmt(wealthContributions.investingMonthlyCents)} invested)
                </span>
              )}
              <span className="ml-1 text-emerald-600/70 dark:text-emerald-400/70">— subtracted from cash, spread weekly.</span>
            </div>
          )}

          {/* Method commitments — what the user's budget method promises
              leaves the spendable pool every month. Informational only:
              never folded into the projection (observed transfers already
              are, via the wealth/goal rows). */}
          {payload.methodCommitments && payload.methodCommitments.items.length > 0 && (
            <div className="text-xs text-gray-600 dark:text-ink-50/80 bg-stone-50 dark:bg-ink-750 rounded-xl px-4 py-2.5 border border-stone-200/70 dark:border-white/8">
              <span aria-hidden className="mr-1">🧭</span>
              <span className="font-semibold">Your {payload.methodCommitments.methodName} plan commits:</span>{" "}
              {payload.methodCommitments.items.map((item, i) => (
                <span key={item.label}>
                  {i > 0 && " · "}
                  {item.label} {fmt(item.monthlyCents)}/mo
                </span>
              ))}
              <span className="ml-1 text-gray-400 dark:text-ink-50/45">— keep this in mind when reading low weeks.</span>
            </div>
          )}

          {/* Week cards */}
          <div className="space-y-3">
            {computed.map((week, i) => {
              const isPast     = week.endDate < todayIso;
              const isNegative = week.runningBalance < 0;
              const isLow      = !isNegative && week.runningBalance < lowBalanceCents;
              const balColor   = isNegative ? "text-rose-600"
                                : isLow     ? "text-amber-600"
                                :              "text-gray-600 dark:text-ink-50/80";
              const badge      = isNegative ? {
                                    text: "Negative",
                                    cls:  "text-rose-600 bg-rose-50 dark:bg-rose-950/30",
                                    tip:  `Projected balance is below $0 this week — bills + transfers will overdraw your liquid accounts unless income lands first or you cut spending.`,
                                  }
                                : isLow     ? {
                                    text: "Low",
                                    cls:  "text-amber-700 bg-amber-50 dark:bg-amber-950/30",
                                    tip:  `Projected balance dips below ${fmt(lowBalanceCents)} — about one week of typical spending.`,
                                  }
                                :              null;
              const hasNarrative = (isLow || isNegative) && narratives[week.startDate];

              return (
                <Card
                  key={week.startDate}
                  bordered
                  className={`overflow-hidden ${isPast ? "opacity-50" : ""}`}
                >
                  {/* Week header — wrap-friendly on mobile */}
                  <div className="flex items-center justify-between px-4 sm:px-5 py-3 border-b border-stone-100 dark:border-white/8 flex-wrap gap-2">
                    <div className="flex items-center gap-3 min-w-0">
                      <span className="text-xs font-bold text-gray-500 dark:text-ink-50/65 w-10 sm:w-14 shrink-0">Wk {i + 1}</span>
                      <span className="text-sm font-medium text-brand-black dark:text-ink-50 truncate">{week.weekLabel}</span>
                    </div>
                    <div className="flex items-center gap-2 sm:gap-4 flex-wrap">
                      {week.totalIn > 0 && (
                        <span className="text-sm text-emerald-600 font-semibold">+{fmt(week.totalIn)}</span>
                      )}
                      {week.totalOut > 0 && (
                        <span className="text-sm text-rose-600 font-semibold">−{fmt(week.totalOut)}</span>
                      )}
                      <span className={`text-sm font-bold ${balColor}`}>{fmt(week.runningBalance)}</span>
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

                  {/* AI narrative + actionable CTA on low/negative weeks */}
                  {(isLow || isNegative) && (
                    <div className="px-4 sm:px-5 py-3 bg-rose-50/50 dark:bg-rose-950/30 border-b border-rose-100 dark:border-rose-900/30">
                      {hasNarrative ? (
                        <div className="flex items-start gap-2 mb-2">
                          <p className="text-xs text-rose-900 dark:text-rose-200 leading-relaxed flex-1">
                            {narratives[week.startDate]}
                          </p>
                          <span className="shrink-0 text-[9px] font-semibold uppercase tracking-wider text-rose-400 dark:text-rose-600 mt-0.5 select-none" title="Generated by AI">AI</span>
                        </div>
                      ) : (
                        <p className="text-xs text-rose-900 dark:text-rose-200 mb-2">
                          You&apos;re projected {isNegative ? "negative" : "low"} this week. Consider one of these →
                        </p>
                      )}
                      <div className="flex flex-wrap gap-2">
                        <Link
                          href="/app/budget"
                          className="inline-flex items-center gap-1 text-xs font-semibold text-rose-700 dark:text-rose-200 bg-white dark:bg-rose-900/40 px-2.5 py-1.5 rounded-lg hover:bg-rose-50 dark:hover:bg-rose-900/60 transition-colors"
                        >
                          Trim a budget →
                        </Link>
                        <Link
                          href="/app/subscriptions"
                          className="inline-flex items-center gap-1 text-xs font-semibold text-rose-700 dark:text-rose-200 bg-white dark:bg-rose-900/40 px-2.5 py-1.5 rounded-lg hover:bg-rose-50 dark:hover:bg-rose-900/60 transition-colors"
                        >
                          Review subscriptions →
                        </Link>
                        <Link
                          href="/app/accounts"
                          className="inline-flex items-center gap-1 text-xs font-semibold text-rose-700 dark:text-rose-200 bg-white dark:bg-rose-900/40 px-2.5 py-1.5 rounded-lg hover:bg-rose-50 dark:hover:bg-rose-900/60 transition-colors"
                        >
                          Move from savings →
                        </Link>
                      </div>
                    </div>
                  )}

                  {/* Line items */}
                  {week.income.length > 0 ||
                   week.plannedIncome.length > 0 ||
                   week.bills.length > 0 ||
                   week.plannedExpenses.length > 0 ||
                   week.wealthOutflowCents > 0 ||
                   (includeDiscretionary && week.discretionaryCents > 0) ? (
                    <div className="divide-y divide-stone-50 dark:divide-white/8">
                      {week.income.map((inc) => (
                        <LineItem
                          key={`in-${inc.key}`}
                          icon={inc.icon}
                          color={inc.color}
                          logoUrl={inc.logoUrl ?? null}
                          label={inc.source}
                          cents={inc.cents}
                          tone="income"
                        />
                      ))}
                      {week.plannedIncome.map((p) => (
                        <PlannedItem
                          key={`pin-${p.id}`}
                          row={p}
                          tone="income"
                          excluded={excludedPlanned.has(p.id)}
                          onToggle={() => togglePlanned(p.id)}
                          onDelete={() => handleDelete(p.id, startTransition)}
                        />
                      ))}
                      {week.bills.map((bill) => (
                        <LineItem
                          key={`out-${bill.key}`}
                          icon={bill.icon}
                          color={bill.color}
                          logoUrl={bill.logoUrl ?? null}
                          label={bill.merchant}
                          cents={bill.cents}
                          tone="expense"
                          excluded={excludedBills.has(bill.key)}
                          onToggle={() => toggleBill(bill.key)}
                        />
                      ))}
                      {week.plannedExpenses.map((p) => (
                        <PlannedItem
                          key={`pex-${p.id}`}
                          row={p}
                          tone="expense"
                          excluded={excludedPlanned.has(p.id)}
                          onToggle={() => togglePlanned(p.id)}
                          onDelete={() => handleDelete(p.id, startTransition)}
                        />
                      ))}
                      {includeDiscretionary && week.discretionaryCents > 0 && (
                        <div className="flex items-center gap-3 px-4 sm:px-5 py-2.5">
                          <div className="w-7 h-7 rounded-lg flex items-center justify-center text-sm shrink-0 bg-gray-100 dark:bg-ink-750 text-gray-500">
                            ≈
                          </div>
                          <span className="text-sm text-gray-500 dark:text-ink-50/65 flex-1 truncate italic">
                            Typical spending
                            {week.goalOutflowCents > 0 && " + goal funding"}
                          </span>
                          <span className="text-sm font-medium text-gray-500 dark:text-ink-50/65 shrink-0">
                            {fmt(week.discretionaryCents + week.goalOutflowCents)}
                          </span>
                        </div>
                      )}
                      {week.wealthOutflowCents > 0 && (
                        <div className="flex items-center gap-3 px-4 sm:px-5 py-2.5">
                          <div className="w-7 h-7 rounded-lg flex items-center justify-center text-sm shrink-0 bg-emerald-50 dark:bg-emerald-950/30 text-emerald-600 dark:text-emerald-300">
                            📈
                          </div>
                          <span className="text-sm text-emerald-700 dark:text-emerald-300 flex-1 truncate italic">
                            Saving &amp; investing
                          </span>
                          <span className="text-sm font-medium text-emerald-700 dark:text-emerald-300 shrink-0">
                            {fmt(week.wealthOutflowCents)}
                          </span>
                        </div>
                      )}
                    </div>
                  ) : (
                    <p className="px-5 py-2.5 text-xs text-gray-300 dark:text-ink-50/40 italic">
                      No bills or income expected
                    </p>
                  )}
                </Card>
              );
            })}
          </div>

          {moreLowWeeks > 0 && (
            <p className="text-xs text-gray-400 text-center">
              {moreLowWeeks} more low {moreLowWeeks === 1 ? "week" : "weeks"} ahead — narratives capped at 2 to save AI cost.
            </p>
          )}
        </>
      )}

      <p className="text-xs text-gray-400 text-center">
        Forecast blends detected recurring bills, planned events, and your typical weekly spending
        (last 8 weeks). Balance excludes investment and credit accounts.
        Projections are estimates — not financial advice.
        {pending && " · Saving…"}
      </p>

      {showPlanModal && (
        <PlanEventModal
          onClose={() => setShowPlanModal(false)}
          existing={plannedEvents}
          onDelete={(id) => handleDelete(id, startTransition)}
        />
      )}
    </PageShell>
  );
}

function handleDelete(id: string, startTransition: (cb: () => void) => void) {
  startTransition(async () => {
    try {
      // Monthly events are occurrence-expanded into the forecast payload with
      // synthetic ids (`<uuid>#2`, `<uuid>#3`, …) for the 2nd+ occurrence.
      // Deleting any occurrence deletes the SERIES (there is no per-occurrence
      // storage), so strip the suffix — the action's uuid check rejected the
      // synthetic id with "Invalid id" (2026-07-01 audit follow-up).
      const res = await deletePlannedEvent(id.split("#")[0]!);
      if (res?.error) toast.error(res.error);
      else toast.success("Removed");
    } catch (err) {
      // Without this the transition settles but the user gets no feedback.
      toastActionError(err, "Couldn't remove it. Check your connection and try again.");
    }
  });
}

function SummaryCard({ label, value, tone, negative }: {
  label: string; value: string; tone?: "emerald"; negative?: boolean;
}) {
  const cls = negative ? "text-rose-600" : tone === "emerald" ? "text-emerald-600" : "text-brand-black dark:text-ink-50";
  return (
    <Card bordered className="px-4 sm:px-5 py-3 sm:py-4">
      <p className="text-[10px] sm:text-xs text-gray-500 dark:text-ink-50/65 mb-1 leading-tight">{label}</p>
      <p className={`text-base sm:text-xl font-bold ${cls}`}>{value}</p>
    </Card>
  );
}

function LineItem({ icon, color, logoUrl, label, cents, tone, excluded, onToggle }: {
  icon: string; color: string; logoUrl?: string | null; label: string; cents: number;
  tone: "income" | "expense"; excluded?: boolean; onToggle?: () => void;
}) {
  const isIncome = tone === "income";
  const interactive = !!onToggle;
  return (
    <div
      className={`flex items-center gap-3 px-4 sm:px-5 py-2.5 ${excluded ? "opacity-40" : ""} ${interactive ? "cursor-pointer hover:bg-stone-50 dark:hover:bg-ink-750/40 active:bg-stone-100 dark:active:bg-ink-750/60 min-h-[44px]" : ""}`}
      onClick={onToggle}
      role={interactive ? "button" : undefined}
      tabIndex={interactive ? 0 : undefined}
      onKeyDown={interactive ? (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); onToggle?.(); } } : undefined}
      aria-pressed={interactive ? !excluded : undefined}
    >
      <MerchantAvatar logoUrl={logoUrl ?? null} icon={icon} color={color} />
      <span className={`text-sm flex-1 truncate ${excluded ? "line-through text-gray-400" : "text-brand-black dark:text-ink-50"}`}>
        {label}
      </span>
      <span className={`text-sm shrink-0 ${isIncome ? "font-semibold text-emerald-600" : "font-medium text-gray-600 dark:text-ink-50/80"}`}>
        {isIncome ? "+" : ""}{fmt(cents)}
      </span>
    </div>
  );
}

function PlannedItem({ row, tone, excluded, onToggle, onDelete }: {
  row: PlannedRow; tone: "income" | "expense";
  excluded: boolean; onToggle: () => void; onDelete: () => void;
}) {
  const isIncome = tone === "income";
  // Inline two-step confirm before removing a planned event — mirrors
  // HouseholdMembersPanel's confirmLeave pattern.
  const [confirming, setConfirming] = useState(false);
  return (
    <div className={`flex items-center gap-3 px-4 sm:px-5 py-2.5 ${excluded ? "opacity-40" : ""} bg-amber-50/40 dark:bg-amber-950/10 min-h-[44px]`}>
      <button
        type="button"
        onClick={onToggle}
        aria-pressed={!excluded}
        className="w-7 h-7 rounded-lg flex items-center justify-center text-xs shrink-0 bg-amber-100 dark:bg-amber-900/40 text-amber-700 dark:text-amber-200 font-bold"
        title={excluded ? "Include in scenario" : "Exclude from scenario"}
      >
        ●
      </button>
      <span className={`text-sm flex-1 truncate ${excluded ? "line-through text-gray-400" : "text-brand-black dark:text-ink-50"}`}>
        {row.label}
        <span className="ml-1.5 text-[10px] uppercase tracking-wider text-amber-700 dark:text-amber-300 font-semibold">Planned</span>
      </span>
      <span className={`text-sm shrink-0 ${isIncome ? "font-semibold text-emerald-600" : "font-medium text-gray-600 dark:text-ink-50/80"}`}>
        {isIncome ? "+" : ""}{fmt(row.cents)}
      </span>
      {confirming ? (
        <div className="flex items-center gap-1.5 shrink-0">
          <button
            type="button"
            onClick={onDelete}
            className="text-xs font-semibold text-rose-600 hover:text-rose-700 px-1.5 min-h-[32px]"
          >
            Remove
          </button>
          <button
            type="button"
            onClick={() => setConfirming(false)}
            className="text-xs text-gray-400 hover:text-brand-black dark:hover:text-ink-50 px-1.5 min-h-[32px]"
          >
            Cancel
          </button>
        </div>
      ) : (
        <button
          type="button"
          onClick={() => setConfirming(true)}
          className="text-xs text-gray-400 hover:text-rose-600 px-2 min-h-[32px]"
          aria-label="Remove planned event"
        >
          ✕
        </button>
      )}
    </div>
  );
}

// ── Sparkline (~80 lines, zero deps) ────────────────────────────────────────
function Sparkline({ rows, threshold, showBand }: {
  rows: { runningBalance: number; bandLow: number; bandHigh: number; weekLabel: string }[];
  threshold: number;
  showBand: boolean;
}) {
  // Responsive: viewBox stays fixed, SVG scales. Width 320 picked so each
  // 12-week point gets ~26 units and tap targets stay roomy on mobile.
  const W = 320;
  const H = 110;
  const padX = 8;
  const padY = 14;

  const values = rows.map((r) => r.runningBalance);
  const lows = showBand ? rows.map((r) => r.bandLow) : values;
  const highs = showBand ? rows.map((r) => r.bandHigh) : values;
  const minV = Math.min(...lows, threshold, 0);
  const maxV = Math.max(...highs, threshold);
  const range = Math.max(maxV - minV, 1);

  function x(i: number) {
    return padX + (i / Math.max(rows.length - 1, 1)) * (W - 2 * padX);
  }
  function y(v: number) {
    return padY + (1 - (v - minV) / range) * (H - 2 * padY);
  }

  const linePath = values.map((v, i) => `${i === 0 ? "M" : "L"} ${x(i).toFixed(1)} ${y(v).toFixed(1)}`).join(" ");
  const bandPath = showBand
    ? [
        ...highs.map((v, i) => `${i === 0 ? "M" : "L"} ${x(i).toFixed(1)} ${y(v).toFixed(1)}`),
        ...lows.map((v, i) => `L ${x(lows.length - 1 - i).toFixed(1)} ${y(lows[lows.length - 1 - i]!).toFixed(1)}`).reverse(),
        "Z",
      ].join(" ")
    : "";
  const thresholdY = y(threshold);
  const zeroY = minV < 0 ? y(0) : null;

  const [hover, setHover] = useState<number | null>(null);

  return (
    <div className="bg-white dark:bg-ink-800 rounded-2xl border border-stone-200/70 dark:border-white/8 shadow-sm p-4 sm:p-5">
      <div className="flex items-center justify-between mb-2">
        <p className="text-xs font-semibold text-gray-600 dark:text-ink-50/80">Projected balance</p>
        <p className="text-[10px] text-gray-400">12 weeks</p>
      </div>
      <svg
        viewBox={`0 0 ${W} ${H}`}
        className="w-full h-28 sm:h-32"
        role="img"
        aria-label="Projected balance over 12 weeks"
        onMouseLeave={() => setHover(null)}
      >
        {/* Threshold reference line */}
        <line
          x1={padX} x2={W - padX} y1={thresholdY} y2={thresholdY}
          stroke="currentColor" className="text-amber-400" strokeDasharray="3 3" strokeWidth="0.8"
        />
        {/* Zero line if needed */}
        {zeroY !== null && (
          <line
            x1={padX} x2={W - padX} y1={zeroY} y2={zeroY}
            stroke="currentColor" className="text-rose-400" strokeDasharray="2 2" strokeWidth="0.8"
          />
        )}
        {/* ±1σ band */}
        {showBand && bandPath && (
          <path d={bandPath} fill="currentColor" className="text-brand-green opacity-15" />
        )}
        {/* Main line */}
        <path d={linePath} fill="none" stroke="currentColor" className="text-brand-green" strokeWidth="1.8" strokeLinejoin="round" strokeLinecap="round" />
        {/* Dots — bigger on mobile for tap */}
        {rows.map((r, i) => {
          const isLow = r.runningBalance < threshold;
          const isNeg = r.runningBalance < 0;
          return (
            <g key={i}>
              <circle
                cx={x(i)} cy={y(r.runningBalance)} r="2.5"
                className={isNeg ? "fill-rose-600" : isLow ? "fill-amber-500" : "fill-brand-green"}
              />
              {/* Invisible tap target */}
              <circle
                cx={x(i)} cy={y(r.runningBalance)} r="11"
                fill="transparent"
                onMouseEnter={() => setHover(i)}
                onClick={() => setHover(hover === i ? null : i)}
                style={{ cursor: "pointer" }}
              />
            </g>
          );
        })}
        {/* Tooltip */}
        {hover !== null && rows[hover] && (() => {
          const r = rows[hover]!;
          const cx = x(hover);
          const cy = y(r.runningBalance);
          const flipX = cx > W * 0.65;
          const tx = flipX ? cx - 76 : cx + 6;
          return (
            <g>
              <rect x={tx} y={Math.max(cy - 24, 2)} width="72" height="22" rx="4"
                fill="currentColor" className="text-gray-900 dark:text-ink-50" />
              <text x={tx + 4} y={Math.max(cy - 14, 12)} fontSize="7" className="fill-white dark:fill-ink-800" fontWeight="bold">
                {r.weekLabel}
              </text>
              <text x={tx + 4} y={Math.max(cy - 5, 21)} fontSize="8" className="fill-white dark:fill-ink-800">
                {fmtShort(r.runningBalance)}
              </text>
            </g>
          );
        })()}
      </svg>
      <div className="flex items-center gap-3 mt-2 text-[10px] text-gray-400">
        <span className="inline-flex items-center gap-1">
          <span className="w-2 h-2 rounded-full bg-brand-green inline-block" /> Expected
        </span>
        {showBand && (
          <span className="inline-flex items-center gap-1">
            <span className="w-3 h-1.5 rounded-sm bg-brand-green/20 inline-block" /> Range (±1σ)
          </span>
        )}
        <span className="inline-flex items-center gap-1">
          <span className="w-2 h-[2px] border-t border-dashed border-amber-400 inline-block" /> Low threshold
        </span>
      </div>
    </div>
  );
}

// ── Add-event modal ──────────────────────────────────────────────────────────
function PlanEventModal({ onClose, existing, onDelete }: {
  onClose: () => void;
  existing: PlannedEventOut[];
  onDelete: (id: string) => void;
}) {
  const [kind, setKind] = useState<"expense" | "income">("expense");
  const [label, setLabel] = useState("");
  const [amount, setAmount] = useState("");
  const [occursOn, setOccursOn] = useState(() => new Date().toISOString().slice(0, 10));
  const [recurrence, setRecurrence] = useState<"none" | "monthly">("none");
  const [submitting, setSubmitting] = useState(false);
  // Inline two-step confirm before removing an existing planned event —
  // mirrors HouseholdMembersPanel's confirmLeave pattern.
  const [confirmingDeleteId, setConfirmingDeleteId] = useState<string | null>(null);
  const trapRef = useFocusTrap(true, onClose);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    const cents = Math.round(parseFloat(amount) * 100);
    if (!label.trim() || !cents || cents <= 0) {
      toast.error("Add a label and a positive amount");
      return;
    }
    setSubmitting(true);
    let res: Awaited<ReturnType<typeof createPlannedEvent>>;
    try {
      res = await createPlannedEvent({
        kind, label: label.trim(), amountCents: cents, occursOn, recurrence,
      });
    } catch (err) {
      // Server action threw — clear submitting so the button isn't stuck.
      setSubmitting(false);
      toastActionError(err, "Couldn't reach the server. Check your connection and try again.");
      return;
    }
    setSubmitting(false);
    if (res?.error) {
      toast.error(res.error);
    } else {
      toast.success("Added");
      setLabel(""); setAmount("");
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 bg-black/40 flex items-end sm:items-center justify-center p-0 sm:p-4"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-labelledby="plan-event-title"
    >
      <div
        ref={trapRef}
        className="bg-white dark:bg-ink-800 rounded-t-2xl sm:rounded-2xl shadow-xl w-full sm:max-w-md max-h-[90vh] overflow-y-auto"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="px-5 py-4 border-b border-stone-100 dark:border-white/8 flex items-center justify-between">
          <h2 id="plan-event-title" className="text-base font-bold text-brand-black dark:text-ink-50">Plan an Event</h2>
          <button
            type="button"
            onClick={onClose}
            className="text-gray-400 hover:text-gray-600 min-w-[44px] min-h-[44px] -mr-2"
            aria-label="Close"
          >
            ✕
          </button>
        </div>

        <form onSubmit={submit} className="px-5 py-4 space-y-3">
          <div className="grid grid-cols-2 gap-2">
            <button
              type="button"
              onClick={() => setKind("expense")}
              className={`min-h-[44px] py-2 rounded-xl text-sm font-semibold ${kind === "expense" ? "bg-rose-50 dark:bg-rose-950/30 text-rose-700 dark:text-rose-200 ring-2 ring-rose-500" : "bg-stone-50 dark:bg-ink-750 text-gray-500"}`}
            >
              Expense
            </button>
            <button
              type="button"
              onClick={() => setKind("income")}
              className={`min-h-[44px] py-2 rounded-xl text-sm font-semibold ${kind === "income" ? "bg-emerald-50 dark:bg-emerald-950/30 text-emerald-700 dark:text-emerald-200 ring-2 ring-emerald-500" : "bg-stone-50 dark:bg-ink-750 text-gray-500"}`}
            >
              Income
            </button>
          </div>

          <Input
            label="What"
            type="text"
            value={label}
            onChange={(e) => setLabel(e.target.value)}
            placeholder={kind === "expense" ? "Vet bill, car repair…" : "Tax refund, bonus…"}
            maxLength={80}
            required
          />

          <div className="grid grid-cols-2 gap-3">
            <label className="block">
              <span className="text-xs font-semibold text-gray-600 dark:text-ink-50/80">Amount ($)</span>
              <input
                type="text"
                inputMode="decimal"
                value={amount}
                onChange={(e) => setAmount(e.target.value)}
                placeholder="0.00"
                className="mt-1 w-full min-h-[44px] px-3 py-2 rounded-xl border border-stone-200 dark:border-white/5 bg-white dark:bg-ink-750 text-sm text-brand-black dark:text-ink-50"
                required
              />
            </label>
            <label className="block">
              <span className="text-xs font-semibold text-gray-600 dark:text-ink-50/80">Date</span>
              <input
                type="date"
                value={occursOn}
                onChange={(e) => setOccursOn(e.target.value)}
                className="mt-1 w-full min-h-[44px] px-3 py-2 rounded-xl border border-stone-200 dark:border-white/5 bg-white dark:bg-ink-750 text-sm text-brand-black dark:text-ink-50"
                required
              />
            </label>
          </div>

          <Select
            label="Repeat"
            value={recurrence}
            onChange={(e) => setRecurrence(e.target.value as "none" | "monthly")}
          >
            <option value="none">One time</option>
            <option value="monthly">Every month</option>
          </Select>

          <Button
            type="submit"
            variant="primary"
            size="sm"
            fullWidth
            loading={submitting}
          >
            {submitting ? "Adding…" : "Add to forecast"}
          </Button>
        </form>

        {existing.length > 0 && (
          <div className="px-5 py-4 border-t border-stone-100 dark:border-white/8">
            <p className="text-xs font-semibold text-gray-600 dark:text-ink-50/80 mb-2">Your Planned Events</p>
            <div className="space-y-1">
              {existing.map((e) => (
                <div key={e.id} className="flex items-center gap-2 py-1.5 text-sm">
                  <span className={`text-xs font-bold px-1.5 py-0.5 rounded ${e.kind === "income" ? "text-emerald-700 bg-emerald-50 dark:text-emerald-200 dark:bg-emerald-950/30" : "text-rose-700 bg-rose-50 dark:text-rose-200 dark:bg-rose-950/30"}`}>
                    {e.kind === "income" ? "+" : "−"}{fmt(e.amountCents)}
                  </span>
                  <span className="flex-1 truncate text-brand-black dark:text-ink-50">
                    {e.label}
                    <span className="ml-1 text-xs text-gray-400">
                      · {e.occursOn}{e.recurrence === "monthly" && " · monthly"}
                    </span>
                  </span>
                  {confirmingDeleteId === e.id ? (
                    <div className="flex items-center gap-1.5 shrink-0">
                      <button
                        type="button"
                        onClick={() => { setConfirmingDeleteId(null); onDelete(e.id); }}
                        className="text-xs font-semibold text-rose-600 hover:text-rose-700 min-h-[32px]"
                      >
                        Remove
                      </button>
                      <button
                        type="button"
                        onClick={() => setConfirmingDeleteId(null)}
                        className="text-xs text-gray-400 hover:text-brand-black dark:hover:text-ink-50 min-h-[32px]"
                      >
                        Cancel
                      </button>
                    </div>
                  ) : (
                    <button
                      type="button"
                      onClick={() => setConfirmingDeleteId(e.id)}
                      className="text-xs text-gray-400 hover:text-rose-600 min-w-[44px] min-h-[32px]"
                      aria-label={`Remove ${e.label}`}
                    >
                      ✕
                    </button>
                  )}
                </div>
              ))}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

function EmptyState() {
  return (
    <Card bordered className="p-8 sm:p-12 text-center">
      <div className="text-4xl sm:text-5xl mb-4" aria-hidden="true">🔮</div>
      <h2 className="text-lg font-bold text-brand-black dark:text-ink-50 mb-2">
        Your forecast is just getting started
      </h2>
      <p className="text-sm text-gray-500 dark:text-ink-50/65 mb-6 max-w-md mx-auto">
        We project bills and income based on patterns in your last 6 months of transactions.
        Once you have a few weeks of history, this page will show you exactly where your balance is headed.
      </p>
      <div className="flex flex-wrap gap-2 justify-center">
        <Button href="/app/accounts" variant="primary" size="sm">
          Connect a bank
        </Button>
        <Link href="/app/subscriptions" className="px-4 py-2 border border-stone-200 dark:border-white/5 text-gray-600 dark:text-ink-50/80 rounded-xl text-sm font-semibold hover:bg-stone-50 dark:hover:bg-ink-750 transition-colors min-h-[44px] inline-flex items-center">
          Add a subscription manually
        </Link>
      </div>
    </Card>
  );
}
