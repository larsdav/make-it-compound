"use client";

import { useState } from "react";

type Props = {
  savingsRate: number | null;
  budgetAdherence: number | null; // 0-100, percent of budget used (lower = better, capped at 100)
  emergencyFundMonths: number | null; // how many months of expenses covered
  debtToIncomeRatio: number | null; // monthly debt payments / monthly income (lower = better)
  netWorthTrend: "up" | "down" | "flat" | null;
};

type Factor = { label: string; score: number; weight: number; detail: string };

function computeScore(props: Props): { total: number; factors: Factor[] } {
  const factors: Factor[] = [];

  // Savings rate (30%): 0%→0, 10%→50, 20%+→100
  if (props.savingsRate !== null) {
    const s = Math.min(Math.max(props.savingsRate, 0), 30);
    factors.push({
      label: "Savings rate", weight: 30,
      score: Math.round((s / 30) * 100),
      detail: props.savingsRate >= 20 ? "Great — 20%+ is the target" : props.savingsRate >= 10 ? "Good, aim for 20%" : props.savingsRate >= 0 ? "Low — focus on increasing savings" : "Spending exceeds income",
    });
  }

  // Budget adherence (25%): ≤80%→100, ≤100%→75, >100%→scale down
  if (props.budgetAdherence !== null) {
    const pct = props.budgetAdherence;
    const s = pct <= 80 ? 100 : pct <= 100 ? 75 : Math.max(0, 75 - (pct - 100) * 2);
    factors.push({
      label: "Budget adherence", weight: 25,
      score: Math.round(s),
      detail: pct <= 80 ? "Well under budget" : pct <= 100 ? "On track with budget" : `${Math.round(pct - 100)}% over budget`,
    });
  }

  // Emergency fund (20%): 0 months→0, 3 months→75, 6 months→100
  if (props.emergencyFundMonths !== null) {
    const s = props.emergencyFundMonths >= 6 ? 100 : props.emergencyFundMonths >= 3 ? 75 : (props.emergencyFundMonths / 3) * 75;
    factors.push({
      label: "Emergency fund", weight: 20,
      score: Math.round(s),
      detail: props.emergencyFundMonths >= 6 ? "Fully funded (6+ months)" : props.emergencyFundMonths >= 3 ? `${props.emergencyFundMonths.toFixed(1)} months — aim for 6` : `${props.emergencyFundMonths.toFixed(1)} months — build to 3`,
    });
  }

  // Net worth trend (15%): up→100, flat→50, down→0
  if (props.netWorthTrend !== null) {
    const s = props.netWorthTrend === "up" ? 100 : props.netWorthTrend === "flat" ? 50 : 0;
    factors.push({ label: "Net worth trend", weight: 15, score: s, detail: props.netWorthTrend === "up" ? "Growing" : props.netWorthTrend === "flat" ? "Stable" : "Declining" });
  }

  if (factors.length === 0) return { total: 0, factors: [] };

  const totalWeight = factors.reduce((s, f) => s + f.weight, 0);
  const total = Math.round(factors.reduce((s, f) => s + (f.score * f.weight), 0) / totalWeight);
  return { total, factors };
}

export default function FinancialHealthScore(props: Props) {
  const [expanded, setExpanded] = useState(false);
  const { total, factors } = computeScore(props);

  if (factors.length === 0) return null;

  const band =
    total >= 80 ? { label: "Excellent", color: "text-brand-green dark:text-emerald-400", bg: "bg-brand-green/10 dark:bg-brand-green/20", ring: "stroke-brand-green" } :
    total >= 60 ? { label: "Good", color: "text-emerald-600 dark:text-emerald-400", bg: "bg-emerald-50 dark:bg-emerald-950/30", ring: "stroke-emerald-500" } :
    total >= 40 ? { label: "Fair", color: "text-amber-600 dark:text-amber-400", bg: "bg-amber-50 dark:bg-amber-950/30", ring: "stroke-amber-500" } :
    { label: "Needs work", color: "text-rose-600 dark:text-rose-400", bg: "bg-rose-50 dark:bg-rose-950/30", ring: "stroke-rose-500" };

  // SVG donut
  const r = 36;
  const circ = 2 * Math.PI * r;
  const dash = (total / 100) * circ;

  return (
    <div className="bg-white dark:bg-gray-900 rounded-2xl border border-stone-200/70 dark:border-gray-800 shadow-sm p-6">
      <div className="flex items-center justify-between mb-4">
        <h2 className="text-sm font-bold text-slate-500 dark:text-slate-400 uppercase tracking-widest">Financial health</h2>
        <button onClick={() => setExpanded(!expanded)} className="text-xs text-brand-green hover:text-brand-gold transition-colors font-medium">
          {expanded ? "Less" : "Details"}
        </button>
      </div>

      <div className="flex items-center gap-6">
        {/* Donut chart */}
        <div className="relative w-24 h-24 shrink-0">
          <svg viewBox="0 0 88 88" className="w-24 h-24 -rotate-90">
            <circle cx="44" cy="44" r={r} fill="none" stroke="#e5e7eb" strokeWidth="8" className="dark:stroke-gray-700" />
            <circle
              cx="44" cy="44" r={r} fill="none" strokeWidth="8"
              className={band.ring}
              strokeDasharray={`${dash} ${circ - dash}`}
              strokeLinecap="round"
              style={{ transition: "stroke-dasharray 0.6s ease" }}
            />
          </svg>
          <div className="absolute inset-0 flex flex-col items-center justify-center">
            <span className={`text-2xl font-bold ${band.color}`}>{total}</span>
            <span className="text-xs text-slate-400">/100</span>
          </div>
        </div>

        <div>
          <div className={`inline-flex px-3 py-1 rounded-full text-xs font-bold ${band.bg} ${band.color} mb-2`}>
            {band.label}
          </div>
          <p className="text-sm text-slate-500 dark:text-slate-400">
            Based on {factors.length} factor{factors.length !== 1 ? "s" : ""}
          </p>
        </div>
      </div>

      {expanded && factors.length > 0 && (
        <div className="mt-5 space-y-3 border-t border-stone-100 dark:border-gray-800 pt-4">
          {factors.map(f => (
            <div key={f.label}>
              <div className="flex items-center justify-between mb-1">
                <span className="text-xs font-medium text-slate-600 dark:text-slate-300">{f.label}</span>
                <span className={`text-xs font-bold ${f.score >= 70 ? "text-brand-green" : f.score >= 40 ? "text-amber-500" : "text-rose-500"}`}>{f.score}/100</span>
              </div>
              <div className="w-full bg-stone-100 dark:bg-gray-800 rounded-full h-1.5">
                <div className={`h-1.5 rounded-full transition-all ${f.score >= 70 ? "bg-brand-green" : f.score >= 40 ? "bg-amber-500" : "bg-rose-500"}`} style={{ width: `${f.score}%` }} />
              </div>
              <p className="text-xs text-slate-400 mt-0.5">{f.detail}</p>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
