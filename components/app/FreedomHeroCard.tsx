"use client";

import { useState } from "react";
import type { FreedomResult } from "@/lib/freedom";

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

export default function FreedomHeroCard({
  freedom,
  savingsRatePct,
  insufficientData,
}: {
  freedom:          FreedomResult;
  savingsRatePct:   number | null;
  insufficientData: boolean;
}) {
  const hasDebt = freedom.debtFree !== null;
  const hasFi   = freedom.financialIndependence !== null && freedom.financialIndependence.date !== null;

  const [view, setView] = useState<View>(freedom.freedomKind);
  const showToggle = hasDebt && hasFi;
  const active: View = view === "debt_free" && !hasDebt ? "financial_independence"
    : view === "financial_independence" && !hasFi ? "debt_free"
    : view;

  // Nothing to project yet.
  if (!hasDebt && !hasFi) {
    return (
      <div className="rounded-2xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 p-6">
        <p className="text-sm font-semibold text-brand-black dark:text-white">Your freedom date</p>
        <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">
          Add a debt or set your income to see when you&apos;ll be debt-free — and on track to financial independence.
        </p>
      </div>
    );
  }

  const isDebtView = active === "debt_free";
  const date     = isDebtView ? freedom.debtFree?.date ?? null : freedom.financialIndependence?.date ?? null;
  const headline = isDebtView ? "Debt-free by" : "Work-optional by";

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
            {isDebtView ? "at your current minimum payments" : "at your current savings pace"}
          </p>
        </div>

        {/* Journey rail */}
        <JourneyRail phase={freedom.phase} />

        {/* Stats */}
        <div className="mt-5 grid grid-cols-2 gap-3 sm:grid-cols-3">
          {isDebtView ? (
            <>
              <Stat label="Debt remaining" value={fmtMoney(freedom.toxicDebtCents)} />
              <Stat label="Interest left" value={fmtMoney(freedom.debtFree?.totalInterestCents ?? 0)} />
              {freedom.strategicDebtCents > 0 && (
                <Stat label="Good debt (kept)" value={fmtMoney(freedom.strategicDebtCents)} hint="mortgage / low-rate — not rushed" />
              )}
            </>
          ) : (
            <>
              <Stat label="FI number" value={fmtMoney(freedom.financialIndependence?.fiNumberCents ?? 0)} hint="25× annual spending" />
              <Stat label="Invested now" value={fmtMoney(freedom.financialIndependence?.investableNetWorthCents ?? 0)} />
              {savingsRatePct !== null && (
                <Stat label="Savings rate" value={`${savingsRatePct}%`} hint={savingsRatePct >= 20 ? "great — 20%+ " : "aim for 20%"} />
              )}
            </>
          )}
        </div>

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
 * The three-stop wealth journey: paying off debt → $0 net worth → financially
 * free. The active leg lights up gold based on the current phase.
 */
function JourneyRail({ phase }: { phase: FreedomResult["phase"] }) {
  const inDebt = phase === "debt_payoff";
  const stops = [
    { icon: "💳", label: "Paying off debt", done: !inDebt },
    { icon: "⚖️", label: "$0 net worth",    done: !inDebt },
    { icon: "🌴", label: "Financially free", done: false },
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
                {s.icon}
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
