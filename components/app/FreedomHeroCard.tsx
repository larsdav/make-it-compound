"use client";

import { useState, useMemo } from "react";
import type { FreedomResult, FreedomInput } from "@/lib/freedom";
import { DEFAULT_SAFE_WITHDRAWAL_RATE, DEFAULT_ANNUAL_REAL_RETURN, yearsToTarget, computeFreedom } from "@/lib/freedom";

/** Raw inputs for client-side what-if recompute (mirrors FreedomRecomputeInput
 *  in lib/freedom-inputs, redeclared here to avoid importing that server file). */
type RecomputeInput = Omit<FreedomInput, "today">;

const MAX_EXTRA_CENTS = 200_000; // $2,000/mo ceiling on the what-if slider
const EXTRA_STEP_CENTS = 2_500;  // $25 increments

/* ── helpers ───────────────────────────────────────────────────────────── */

function fmtMoney(cents: number): string {
  const dollars = cents / 100;
  if (Math.abs(dollars) >= 1_000_000) return `$${(dollars / 1_000_000).toFixed(dollars >= 10_000_000 ? 0 : 1)}M`;
  if (Math.abs(dollars) >= 1_000) return `$${Math.round(dollars / 1_000)}k`;
  return `$${Math.round(dollars)}`;
}

function fmtDate(iso: string | null): string {
  if (!iso) return "—";
  const d = new Date(iso + "T12:00:00");
  return d.toLocaleDateString("en-US", { month: "long", year: "numeric" });
}

function yearsAway(iso: string | null): string {
  if (!iso) return "";
  const months = Math.max(0, Math.round((new Date(iso + "T12:00:00").getTime() - Date.now()) / (1000 * 60 * 60 * 24 * 30.44)));
  const y = Math.floor(months / 12);
  const m = months % 12;
  if (y <= 0) return `${m} mo away`;
  if (m === 0) return `${y} yr${y !== 1 ? "s" : ""} away`;
  return `${y} yr${y !== 1 ? "s" : ""} ${m} mo away`;
}

/* ── component ─────────────────────────────────────────────────────────── */

type View = "debt_free" | "financial_independence";

const SWR_OPTIONS = [
  { label: "3%",   value: 0.03 },
  { label: "3.5%", value: 0.035 },
  { label: "4%",   value: 0.04 },
  { label: "4.5%", value: 0.045 },
  { label: "5%",   value: 0.05 },
];

export default function FreedomHeroCard({
  freedom,
  savingsRatePct,
  insufficientData,
  recompute,
}: {
  freedom:          FreedomResult;
  savingsRatePct:   number | null;
  insufficientData: boolean;
  recompute?:       RecomputeInput;
}) {
  const hasDebt = freedom.debtFree !== null;
  const hasFi   = freedom.financialIndependence !== null && freedom.financialIndependence.date !== null;

  const [view, setView] = useState<View>(freedom.freedomKind);
  const [swr, setSwr] = useState(DEFAULT_SAFE_WITHDRAWAL_RATE);
  const [showSwrPicker, setShowSwrPicker] = useState(false);
  const [extraCents, setExtraCents] = useState(0);

  // Re-run the debt-payoff projection live as the "pay $X/mo extra" slider moves.
  // Extra payments only accelerate the debt side; the FI projection is unchanged.
  const liveFreedom = useMemo(() => {
    if (!recompute || extraCents <= 0) return freedom;
    return computeFreedom({ ...recompute, extraDebtPaymentCents: extraCents });
  }, [recompute, extraCents, freedom]);
  const showToggle = hasDebt && hasFi;
  const active: View = view === "debt_free" && !hasDebt ? "financial_independence"
    : view === "financial_independence" && !hasFi ? "debt_free"
    : view;

  // Re-derive FI stats when SWR changes client-side.
  const fi = freedom.financialIndependence;
  const customFi = useMemo(() => {
    if (!fi) return null;
    const annualSpendCents = fi.fiNumberCents * DEFAULT_SAFE_WITHDRAWAL_RATE;
    const fiNumberCents = Math.round(annualSpendCents / swr);
    const years = yearsToTarget(
      fi.investableNetWorthCents,
      fi.monthlyContributionCents,
      fiNumberCents,
      DEFAULT_ANNUAL_REAL_RETURN,
    );
    const today = new Date();
    const date = years === null ? null
      : new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth() + Math.ceil(years * 12), today.getUTCDate()))
          .toISOString().slice(0, 10);
    // Coast FIRE: how much do you need invested NOW to coast to FI without
    // contributing more? C = FI_number / (1 + r)^years_to_retirement
    // We use 65 as the conventional retirement age; user may be any age.
    // Without DOB we compute years-to-65 from the FI date (rough).
    const yearsToFi = years ?? 0;
    const coastFiCents = yearsToFi > 0
      ? Math.round(fiNumberCents / Math.pow(1 + DEFAULT_ANNUAL_REAL_RETURN, yearsToFi))
      : fiNumberCents;
    const alreadyCoasted = fi.investableNetWorthCents >= coastFiCents;
    return { fiNumberCents, years, date, coastFiCents, alreadyCoasted };
  }, [fi, swr]);

  // Nothing to project yet.
  if (!hasDebt && !hasFi) {
    return (
      <div className="rounded-2xl border border-gray-200 dark:border-white/5 bg-white dark:bg-ink-800 p-6">
        <p className="text-sm font-semibold text-brand-black dark:text-ink-50">Your freedom date</p>
        <p className="mt-1 text-sm text-gray-500 dark:text-ink-50/65">
          Add a debt or set your income to see when you&apos;ll be debt-free — and on track to financial independence.
        </p>
      </div>
    );
  }

  const isDebtView = active === "debt_free";
  const date     = isDebtView ? liveFreedom.debtFree?.date ?? null : (customFi?.date ?? freedom.financialIndependence?.date ?? null);
  const headline = isDebtView ? "Debt-free by" : "Work-optional by";

  // Months pulled forward + interest avoided vs the current minimum-payment plan.
  const monthsSooner = (freedom.debtFree && liveFreedom.debtFree)
    ? Math.max(0, freedom.debtFree.months - liveFreedom.debtFree.months)
    : 0;
  const interestSavedCents = liveFreedom.debtFree?.interestSavedVsMinimumCents ?? 0;

  return (
    <div className="relative overflow-hidden rounded-2xl bg-gradient-to-br from-brand-green via-emerald-800 to-emerald-950 p-6 sm:p-8 text-white shadow-lg shadow-emerald-950/20">
      {/* soft glow accents */}
      <div aria-hidden className="pointer-events-none absolute -right-16 -top-16 h-48 w-48 rounded-full bg-brand-gold/20 blur-3xl" />
      <div aria-hidden className="pointer-events-none absolute -bottom-20 -left-10 h-48 w-48 rounded-full bg-emerald-400/10 blur-3xl" />

      <div className="relative">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <p className="text-xs font-semibold uppercase tracking-wider text-emerald-200/80">
            {freedom.phase === "debt_payoff" ? "Your wealth journey · paying off debt" : "Your wealth journey · building wealth"}
          </p>
          {showToggle && (
            <div className="flex shrink-0 self-start rounded-full bg-white/10 p-0.5 text-xs font-medium backdrop-blur sm:self-auto">
              <button
                type="button"
                onClick={() => setView("debt_free")}
                className={`flex-1 whitespace-nowrap rounded-full px-3 py-1.5 transition-colors sm:flex-none ${isDebtView ? "bg-white text-emerald-900" : "text-emerald-100 hover:text-white"}`}
              >
                Debt-free
              </button>
              <button
                type="button"
                onClick={() => setView("financial_independence")}
                className={`flex-1 whitespace-nowrap rounded-full px-3 py-1.5 transition-colors sm:flex-none ${!isDebtView ? "bg-white text-emerald-900" : "text-emerald-100 hover:text-white"}`}
              >
                Financial freedom
              </button>
            </div>
          )}
        </div>

        {/* Headline date */}
        <div className="mt-4">
          <p className="text-sm text-emerald-100/90">{headline}</p>
          <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
            <span className="text-4xl font-bold tracking-tight text-white sm:text-5xl">{fmtDate(date)}</span>
            <span className="text-sm font-medium text-brand-gold">{yearsAway(date)}</span>
          </div>
          <p className="mt-1 text-xs text-emerald-200/70">
            {isDebtView
              ? (extraCents > 0 ? `paying ${fmtMoney(extraCents)}/mo extra` : "at your current minimum payments")
              : "at your current savings pace"}
          </p>
        </div>

        {/* Journey rail */}
        <JourneyRail phase={freedom.phase} />

        {/* Stats */}
        <div className="mt-5 grid grid-cols-2 gap-3 sm:grid-cols-3">
          {isDebtView ? (
            <>
              <Stat label="Debt Remaining" value={fmtMoney(freedom.toxicDebtCents)} />
              <Stat label="Interest Left" value={fmtMoney(liveFreedom.debtFree?.totalInterestCents ?? 0)} />
              {freedom.strategicDebtCents > 0 && (
                <Stat label="Good Debt (kept)" value={fmtMoney(freedom.strategicDebtCents)} hint="mortgage / low-rate — not rushed" />
              )}
            </>
          ) : (
            <>
              <Stat
                label={`FI number (${Math.round(swr * 100 * 10) / 10}% SWR)`}
                value={fmtMoney(customFi?.fiNumberCents ?? freedom.financialIndependence?.fiNumberCents ?? 0)}
                hint={`${Math.round(1 / swr)}× annual spending`}
              />
              <Stat label="Invested Now" value={fmtMoney(freedom.financialIndependence?.investableNetWorthCents ?? 0)} />
              {customFi && (
                <Stat
                  label="Coast FI Number"
                  value={fmtMoney(customFi.coastFiCents)}
                  hint={customFi.alreadyCoasted ? "✓ you've coasted!" : "invest this now, stop, and still reach FI"}
                />
              )}
              {savingsRatePct !== null && (
                <Stat label="Savings Rate" value={`${savingsRatePct}%`} hint={savingsRatePct >= 20 ? "great — 20%+ " : "aim for 20%"} />
              )}
            </>
          )}
        </div>

        {!isDebtView && (
          <div className="mt-4">
            <button
              type="button"
              onClick={() => setShowSwrPicker(p => !p)}
              className="text-xs text-emerald-200/70 hover:text-white transition-colors flex items-center gap-1"
            >
              Safe withdrawal rate: <span className="font-semibold text-white">{Math.round(swr * 1000) / 10}%</span>
              <svg className={`w-3 h-3 transition-transform ${showSwrPicker ? "rotate-180" : ""}`} fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 9l-7 7-7-7" />
              </svg>
            </button>
            {showSwrPicker && (
              <div className="mt-2 flex flex-wrap gap-1.5">
                {SWR_OPTIONS.map(opt => (
                  <button
                    key={opt.label}
                    type="button"
                    onClick={() => { setSwr(opt.value); setShowSwrPicker(false); }}
                    className={`px-3 py-1 rounded-full text-xs font-semibold transition-colors ${
                      Math.abs(swr - opt.value) < 0.001
                        ? "bg-white text-emerald-900"
                        : "bg-white/15 text-emerald-100 hover:bg-white/25"
                    }`}
                  >
                    {opt.label}
                    {opt.value === 0.04 && <span className="ml-1 opacity-60">(classic)</span>}
                    {opt.value === 0.03 && <span className="ml-1 opacity-60">(conservative)</span>}
                  </button>
                ))}
              </div>
            )}
          </div>
        )}

        {isDebtView && recompute && hasDebt && (
          <div className="mt-5 rounded-xl bg-white/10 p-3 backdrop-blur-sm">
            <div className="flex items-baseline justify-between gap-2">
              <label htmlFor="freedom-extra" className="text-xs font-medium text-emerald-100">
                What if I pay extra each month?
              </label>
              <span className="text-sm font-bold text-brand-gold">
                +{fmtMoney(extraCents)}/mo
              </span>
            </div>
            <input
              id="freedom-extra"
              type="range"
              min={0}
              max={MAX_EXTRA_CENTS}
              step={EXTRA_STEP_CENTS}
              value={extraCents}
              onChange={(e) => setExtraCents(Number(e.target.value))}
              aria-valuetext={`${fmtMoney(extraCents)} per month extra`}
              className="mt-2 w-full accent-brand-gold"
            />
            <div className="mt-1 flex justify-between text-[10px] text-emerald-200/60">
              <span>$0</span>
              <span>{fmtMoney(MAX_EXTRA_CENTS)}/mo</span>
            </div>
            <p className="mt-2 text-xs text-emerald-100" aria-live="polite">
              {extraCents <= 0
                ? "Drag to see how much sooner you'd be free."
                : monthsSooner > 0
                  ? <>Debt-free <span className="font-semibold text-white">{monthsSooner} mo sooner</span>, saving <span className="font-semibold text-white">{fmtMoney(interestSavedCents)}</span> in interest.</>
                  : "Already on the fastest realistic track — nice."}
            </p>
          </div>
        )}

        {insufficientData && !isDebtView && (
          <p className="mt-4 rounded-lg bg-white/10 px-3 py-2 text-xs text-emerald-100">
            Connect an account or set your income for a sharper FI estimate.
          </p>
        )}
      </div>
    </div>
  );
}

function Stat({ label, value, hint }: { label: string; value: string; hint?: string }) {
  return (
    <div className="rounded-xl bg-white/10 px-3 py-2.5 backdrop-blur-sm">
      <p className="text-[11px] font-medium uppercase tracking-wide text-emerald-200/70">{label}</p>
      <p className="mt-0.5 text-lg font-bold text-white">{value}</p>
      {hint && <p className="text-[10px] leading-tight text-emerald-200/60">{hint}</p>}
    </div>
  );
}

/**
 * The three-stop wealth journey: paying off debt → crossing $0 net worth →
 * financially free. Passed stops render a gold checkmark so the middle
 * milestone can't be misread as a current net-worth stat; the active leg
 * lights up gold based on the current phase.
 */
function JourneyRail({ phase }: { phase: FreedomResult["phase"] }) {
  const inDebt = phase === "debt_payoff";
  const stops = [
    { icon: "💳", label: "Paying Off Debt", done: !inDebt },
    { icon: "⚖️", label: "Crossed $0",      done: !inDebt },
    { icon: "🌴", label: "Financially Free", done: false },
  ];
  // active leg index: 0 = debt→$0, 1 = $0→free
  const activeLeg = inDebt ? 0 : 1;

  return (
    <div className="mt-6">
      <div className="flex items-center">
        {stops.map((s, i) => (
          <div key={s.label} className="flex flex-1 items-center last:flex-none">
            <div className="flex flex-col items-center">
              <div
                className={`flex h-9 w-9 items-center justify-center rounded-full text-sm ring-2 ${
                  s.done
                    ? "bg-brand-gold text-emerald-950 ring-brand-gold"
                    : (i === 0 && inDebt) || (i === 1 && !inDebt)
                      ? "bg-white text-emerald-900 ring-white"
                      : "bg-white/15 text-white ring-white/30"
                }`}
              >
                {s.done ? "✓" : s.icon}
              </div>
              <span className="mt-1 hidden text-[10px] text-emerald-100/80 sm:block">{s.label}</span>
            </div>
            {i < stops.length - 1 && (
              <div className="mx-1 h-1 flex-1 overflow-hidden rounded-full bg-white/15">
                <div className={`h-full rounded-full ${activeLeg === i ? "w-1/2 bg-brand-gold" : i < activeLeg ? "w-full bg-brand-gold" : "w-0"}`} />
              </div>
            )}
          </div>
        ))}
      </div>
    </div>
  );
}
