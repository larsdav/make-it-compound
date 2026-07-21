/**
 * Contribution-waterfall progress — pure math for /app/plan.
 *
 * Honesty rules (contract: specs/financial-planning.md §Waterfall):
 *   • manualYtdCents ALWAYS wins over a derived estimate — backdoor Roth and
 *     brokerage contributions are undetectable from transaction data, and a
 *     wrong YTD is worse than none (excess-contribution decisions).
 *   • Derived estimates exist ONLY where the profile pretax columns give a
 *     real signal (401k / match / HSA payroll deferrals), are labeled
 *     `source: "estimated"`, and are never presented as authoritative.
 *   • Limits are PER PERSON; the UI says so. Catch-up amounts (50+/55+) are
 *     surfaced as footnotes when a household birth year qualifies — never
 *     silently added to a target.
 *   • No limits row for the current year → `limitsUnavailable`, and every
 *     'max' step renders target-less rather than falling back to last year.
 */

import type { ContributionLimits } from "@/lib/planning/limits";
import type { WaterfallConfig, WaterfallStep } from "@/lib/planning/settings";

export interface WaterfallStepProgress {
  key:               WaterfallStep["key"];
  label:             string;
  enabled:           boolean;
  /** null = uncapped/untargeted step (match, taxable without a custom). */
  annualTargetCents: number | null;
  /** null = nothing known. */
  ytdCents:          number | null;
  ytdSource:         "manual" | "estimated" | null;
  /** 0..1 when both target and ytd exist. */
  fraction:          number | null;
}

export interface WaterfallProgress {
  steps:             WaterfallStepProgress[];
  limitsUnavailable: boolean;
  /** e.g. ["Age 50+ can add $8,000 catch-up to the 401(k)", ...] */
  catchUpNotes:      string[];
}

export interface WaterfallContext {
  limits:        ContributionLimits | null;
  /** Fraction of the calendar year elapsed (0..1) — drives payroll estimates. */
  yearFraction:  number;
  /** Household-summed monthly payroll deferrals (profiles pretax columns);
   *  null when unset. */
  pretaxMonthly: {
    p401kCents: number | null;
    matchCents: number | null;
    hsaCents:   number | null;
  };
  /** Birth years of household members that are set (may be empty). */
  birthYears:    number[];
  currentYear:   number;
}

function fmtUsd(cents: number): string {
  return `$${Math.round(cents / 100).toLocaleString("en-US")}`;
}

function stepTarget(step: WaterfallStep, limits: ContributionLimits | null): number | null {
  if (step.targetMode === "custom") return step.customTargetCents ?? null;
  if (step.targetMode !== "max") return null;
  if (!limits) return null;
  switch (step.key) {
    case "hsa":
      return step.hsaCoverage === "self" ? limits.limitHsaSelfCents : limits.limitHsaFamilyCents;
    case "roth_ira":         return limits.limitIraCents;
    case "traditional_401k": return limits.limit401kCents;
    default:                 return null; // match/taxable have no IRS max
  }
}

function stepEstimate(step: WaterfallStep, ctx: WaterfallContext): number | null {
  const m = ctx.pretaxMonthly;
  const monthly =
    step.key === "traditional_401k" ? m.p401kCents :
    step.key === "employer_match"   ? m.matchCents :
    step.key === "hsa"              ? m.hsaCents   : null;
  if (monthly == null || monthly <= 0) return null;
  return Math.round(monthly * 12 * ctx.yearFraction);
}

export function computeWaterfallProgress(
  config: WaterfallConfig,
  ctx:    WaterfallContext,
): WaterfallProgress {
  const steps: WaterfallStepProgress[] = config.steps.map((step) => {
    const target = stepTarget(step, ctx.limits);
    const manual = step.manualYtdCents ?? null;
    const est    = manual == null ? stepEstimate(step, ctx) : null;
    const ytd    = manual ?? est;
    const source: WaterfallStepProgress["ytdSource"] =
      manual != null ? "manual" : est != null ? "estimated" : null;
    return {
      key: step.key,
      label: step.label,
      enabled: step.enabled,
      annualTargetCents: target,
      ytdCents: ytd,
      ytdSource: source,
      fraction: target != null && target > 0 && ytd != null
        ? Math.min(ytd / target, 1)
        : null,
    };
  });

  const catchUpNotes: string[] = [];
  if (ctx.limits && ctx.birthYears.length > 0) {
    const oldestAge = Math.max(...ctx.birthYears.map((y) => ctx.currentYear - y));
    if (oldestAge >= 50) {
      catchUpNotes.push(
        `Age 50+ can add ${fmtUsd(ctx.limits.catchUp401kCents)} catch-up to the 401(k) and ${fmtUsd(ctx.limits.catchUpIraCents)} to an IRA.`,
      );
    }
    if (oldestAge >= 55) {
      catchUpNotes.push(`Age 55+ can add ${fmtUsd(ctx.limits.catchUpHsaCents)} catch-up to the HSA.`);
    }
  }

  return { steps, limitsUnavailable: ctx.limits == null, catchUpNotes };
}
