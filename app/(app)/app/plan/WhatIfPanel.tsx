"use client";

/**
 * "What if…" panel — exactly three C-lite levers (retire-age / target-year,
 * return-rate, big purchase), all recomputed instantly client-side via the
 * pure `simulateTrajectory` (lib/planning/whatif — no server imports).
 * Estimates only, never advice (the panel's own label + the page footer
 * disclaimer both say so).
 *
 * Fires `plan_whatif_used` once per lever per page visit (not on every
 * slider tick) via POST /api/analytics/event.
 */

import { useMemo, useRef, useState } from "react";
import Card from "@/components/ui/Card";
import MoneyInput from "@/components/ui/MoneyInput";
import Input from "@/components/ui/Input";
import { fmtCents } from "@/lib/format";
import { simulateTrajectory } from "@/lib/planning/whatif";

type Lever = "retire_age" | "return_rate" | "big_purchase";

function trackLeverOnce(fired: Set<Lever>, lever: Lever) {
  if (fired.has(lever)) return;
  fired.add(lever);
  void fetch("/api/analytics/event", {
    method:  "POST",
    headers: { "Content-Type": "application/json" },
    body:    JSON.stringify({ event: "plan_whatif_used", metadata: { lever } }),
  }).catch(() => { /* fire-and-forget */ });
}

/** Effective monthly rate matching simulateTrajectory's own compounding
 *  convention (an annual real return compounded monthly, not /12). */
function monthlyRateFor(annualRealReturn: number): number {
  return Math.pow(1 + annualRealReturn, 1 / 12) - 1;
}

/** Solve the annuity future-value formula for the level monthly contribution
 *  needed to reach `targetCents` from `startCents` in exactly `years`.
 *  Returns 0 when growth alone already clears the target by then. */
function requiredMonthlyContribution(
  startCents:       number,
  targetCents:      number,
  years:            number,
  annualRealReturn: number,
): number {
  const months = Math.max(1, Math.round(years * 12));
  const r = monthlyRateFor(annualRealReturn);
  const growth = Math.pow(1 + r, months);
  if (startCents * growth >= targetCents) return 0;
  if (r === 0) return Math.max(0, (targetCents - startCents) / months);
  const pmt = ((targetCents - startCents * growth) * r) / (growth - 1);
  return Math.max(0, pmt);
}

function fmtYears(years: number): string {
  if (years <= 0) return "already there";
  const y = Math.floor(years);
  const m = Math.round((years - y) * 12);
  if (y === 0) return `${m} mo`;
  if (m === 0) return `${y} yr${y !== 1 ? "s" : ""}`;
  return `${y} yr${y !== 1 ? "s" : ""} ${m} mo`;
}

const RETURN_OPTIONS = [
  { label: "3%", value: 0.03 },
  { label: "5%", value: 0.05 },
  { label: "7%", value: 0.07 },
] as const;

export default function WhatIfPanel({
  investableNetWorthCents,
  monthlyContributionCents,
  effectiveTargetCents,
  savedAnnualRealReturn,
  birthYear,
}: {
  investableNetWorthCents:  number;
  monthlyContributionCents: number;
  effectiveTargetCents:     number | null;
  savedAnnualRealReturn:    number;
  birthYear:                number | null;
}) {
  const firedLevers = useRef(new Set<Lever>());
  const currentYear = new Date().getFullYear();
  const target = effectiveTargetCents != null && effectiveTargetCents > 0 ? effectiveTargetCents : null;

  // Baseline "current path" — saved return rate + current contribution pace,
  // targeting the effective FIRE number/override. Shared by levers 1 + 3.
  const baseline = useMemo(() => {
    if (target == null) return null;
    return simulateTrajectory({
      startCents: investableNetWorthCents,
      monthlyContributionCents,
      annualRealReturn: savedAnnualRealReturn,
      targetCents: target,
    });
  }, [target, investableNetWorthCents, monthlyContributionCents, savedAnnualRealReturn]);

  // ── Lever 1: retirement age / target-year ──────────────────────────────
  const [targetYears, setTargetYears] = useState(() => {
    const guess = baseline?.yearsToTarget;
    return guess != null ? Math.min(40, Math.max(1, Math.round(guess))) : 15;
  });
  function onTargetYearsChange(v: number) {
    trackLeverOnce(firedLevers.current, "retire_age");
    setTargetYears(v);
  }
  const requiredMonthly = target != null
    ? requiredMonthlyContribution(investableNetWorthCents, target, targetYears, savedAnnualRealReturn)
    : null;
  const requiredDelta = requiredMonthly != null ? requiredMonthly - monthlyContributionCents : null;

  // ── Lever 2: return-rate toggle ─────────────────────────────────────────
  const [selectedReturn, setSelectedReturn] = useState(savedAnnualRealReturn);
  function onReturnChange(v: number) {
    trackLeverOnce(firedLevers.current, "return_rate");
    setSelectedReturn(v);
  }
  const returnScenario = useMemo(() => {
    if (target == null) return null;
    return simulateTrajectory({
      startCents: investableNetWorthCents,
      monthlyContributionCents,
      annualRealReturn: selectedReturn,
      targetCents: target,
    });
  }, [target, investableNetWorthCents, monthlyContributionCents, selectedReturn]);
  const returnDeltaMonths = returnScenario?.yearsToTarget != null && baseline?.yearsToTarget != null
    ? Math.round((returnScenario.yearsToTarget - baseline.yearsToTarget) * 12)
    : null;

  // ── Lever 3: big purchase ───────────────────────────────────────────────
  const [purchaseCents, setPurchaseCents] = useState<number | null>(null);
  const [purchaseYears, setPurchaseYears] = useState(2);
  function onPurchaseChange() {
    trackLeverOnce(firedLevers.current, "big_purchase");
  }
  const purchaseScenario = useMemo(() => {
    if (target == null || purchaseCents == null || purchaseCents <= 0) return null;
    return simulateTrajectory({
      startCents: investableNetWorthCents,
      monthlyContributionCents,
      annualRealReturn: savedAnnualRealReturn,
      targetCents: target,
      events: [{ yearOffset: purchaseYears, amountCents: purchaseCents }],
    });
  }, [target, investableNetWorthCents, monthlyContributionCents, savedAnnualRealReturn, purchaseCents, purchaseYears]);
  const purchaseDelayMonths = purchaseScenario?.yearsToTarget != null && baseline?.yearsToTarget != null
    ? Math.max(0, Math.round((purchaseScenario.yearsToTarget - baseline.yearsToTarget) * 12))
    : null;

  return (
    <Card bordered className="p-5 space-y-6">
      <div>
        <p className="font-semibold text-brand-black dark:text-ink-50">What if…</p>
        <p className="text-xs text-gray-500 dark:text-ink-50/65 mt-0.5">
          Estimates, not advice — three quick scenarios, recalculated instantly from your numbers.
        </p>
      </div>

      {target == null ? (
        <p className="text-sm text-gray-500 dark:text-ink-50/65">
          Set a FIRE target below (or connect more history) to unlock these scenarios.
        </p>
      ) : (
        <>
          {/* Lever 1 — retirement age / target year */}
          <div className="space-y-2">
            <div className="flex items-baseline justify-between gap-2">
              <label htmlFor="whatif-years" className="text-sm font-medium text-brand-black dark:text-ink-50">
                What if I retire in…
              </label>
              <span className="text-sm font-bold text-brand-green dark:text-mint">
                {targetYears} yr{targetYears !== 1 ? "s" : ""}
                {birthYear != null ? ` (age ${currentYear - birthYear + targetYears})` : ""}
              </span>
            </div>
            <input
              id="whatif-years"
              type="range"
              min={1}
              max={40}
              step={1}
              value={targetYears}
              onChange={(e) => onTargetYearsChange(Number(e.target.value))}
              aria-valuetext={`${targetYears} years from now`}
              className="w-full accent-brand-green dark:accent-mint"
            />
            <p className="text-xs text-gray-500 dark:text-ink-50/65" aria-live="polite">
              You&apos;d need <strong className="text-brand-black dark:text-ink-50">{fmtCents(Math.round(requiredMonthly ?? 0))}/mo</strong>
              {requiredDelta != null && Math.abs(requiredDelta) >= 100 && (
                <> — {requiredDelta > 0 ? "more" : "less"} than your current {fmtCents(monthlyContributionCents)}/mo pace</>
              )}
              {baseline?.yearsToTarget != null && (
                <> · at your current pace, that&apos;s {fmtYears(baseline.yearsToTarget)} away.</>
              )}
            </p>
          </div>

          {/* Lever 2 — return rate */}
          <div className="space-y-2">
            <p className="text-sm font-medium text-brand-black dark:text-ink-50">What if returns average…</p>
            <div className="flex gap-1.5">
              {RETURN_OPTIONS.map((opt) => (
                <button
                  key={opt.value}
                  type="button"
                  onClick={() => onReturnChange(opt.value)}
                  className={`px-3 py-1.5 rounded-full text-xs font-semibold transition-colors ${
                    Math.abs(selectedReturn - opt.value) < 0.001
                      ? "bg-brand-green dark:bg-pine-deep text-white"
                      : "bg-stone-100 dark:bg-ink-750 text-gray-600 dark:text-ink-50/80 hover:bg-stone-200 dark:hover:bg-ink-700"
                  }`}
                >
                  {opt.label} real
                </button>
              ))}
            </div>
            <p className="text-xs text-gray-500 dark:text-ink-50/65" aria-live="polite">
              {returnScenario?.yearsToTarget != null ? (
                <>
                  Work-optional in <strong className="text-brand-black dark:text-ink-50">{fmtYears(returnScenario.yearsToTarget)}</strong>
                  {returnDeltaMonths != null && returnDeltaMonths !== 0 && (
                    <> — {Math.abs(returnDeltaMonths)} mo {returnDeltaMonths > 0 ? "later" : "sooner"} than your {Math.round(savedAnnualRealReturn * 1000) / 10}% assumption</>
                  )}
                </>
              ) : (
                "Not reachable within 60 years at this rate."
              )}
            </p>
          </div>

          {/* Lever 3 — big purchase */}
          <div className="space-y-2">
            <p className="text-sm font-medium text-brand-black dark:text-ink-50">What if I make a big purchase…</p>
            <div className="flex flex-col sm:flex-row gap-2">
              <MoneyInput
                aria-label="Purchase amount"
                valueCents={purchaseCents}
                onChangeCents={(c) => { setPurchaseCents(c); onPurchaseChange(); }}
                placeholder="0.00"
                className="sm:max-w-[160px]"
              />
              <div className="flex items-center gap-2">
                <span className="text-xs text-gray-500 dark:text-ink-50/65 whitespace-nowrap shrink-0">in</span>
                <Input
                  aria-label="Years from now"
                  type="number"
                  min={0}
                  max={40}
                  value={purchaseYears}
                  onChange={(e) => { setPurchaseYears(Math.max(0, Math.min(40, Number(e.target.value) || 0))); onPurchaseChange(); }}
                  className="w-20"
                />
                <span className="text-xs text-gray-500 dark:text-ink-50/65 whitespace-nowrap shrink-0">yrs</span>
              </div>
            </div>
            <p className="text-xs text-gray-500 dark:text-ink-50/65" aria-live="polite">
              {purchaseScenario ? (
                purchaseDelayMonths != null && purchaseDelayMonths > 0 ? (
                  <>Pushes work-optional out <strong className="text-brand-black dark:text-ink-50">~{purchaseDelayMonths} mo</strong>.</>
                ) : (
                  "Barely moves your date — you can absorb it."
                )
              ) : (
                "Enter an amount to see the effect."
              )}
            </p>
          </div>
        </>
      )}
    </Card>
  );
}
