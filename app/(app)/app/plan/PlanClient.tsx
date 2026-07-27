"use client";

/**
 * /app/plan client shell — the FIRE-plan hero (work-optional date + progress
 * vs a target), the C-lite what-if panel, the contribution-waterfall card,
 * and the plan-settings form. Mirrors components/app/FreedomHeroCard.tsx's
 * gradient hero + client-side `computeFreedom` recompute idiom (steal the
 * pattern, don't import/edit that component — it's the dashboard's own
 * debt/FI toggle card, a different surface).
 *
 * All the math here is PURE (lib/freedom, lib/planning/whatif,
 * lib/planning/waterfall) — no server imports, so it recomputes instantly
 * client-side as settings/what-if inputs change. Saved settings/waterfall
 * edits go through /api/planning/settings + `router.refresh()` (the
 * HSA-vault mutation pattern) rather than being lifted into shared local
 * state — simplest way to keep the hero, what-if panel, and waterfall card
 * all reading the one source of truth (the latest server props).
 */

import { useMemo } from "react";
import type { FreedomInput, FreedomResult } from "@/lib/freedom";
import { computeFreedom, yearsToTarget } from "@/lib/freedom";
import type { WaterfallConfig } from "@/lib/planning/settings";
import type { WaterfallContext } from "@/lib/planning/waterfall";
import PageShell from "@/components/app/PageShell";
import PageHeader from "@/components/app/PageHeader";
import ProgressBar from "@/components/ui/ProgressBar";
import Stat from "@/components/ui/Stat";
import StatGrid from "@/components/ui/StatGrid";
import { fmtCents } from "@/lib/format";
import WhatIfPanel from "./WhatIfPanel";
import WaterfallCard from "./WaterfallCard";
import PlanSettingsSection from "./PlanSettingsSection";

/** Raw FreedomInput minus `today` — redeclared (not imported from the
 *  server-only lib/freedom-inputs) exactly like FreedomHeroCard does. */
type RecomputeInput = Omit<FreedomInput, "today">;

export interface PlanSettingsData {
  fireTargetCents:       number | null;
  targetAge:             number | null;
  expectedRealReturnBps: number;
  swrBps:                number;
  waterfall:             WaterfallConfig;
  birthYear:             number | null;
}

type HeroState = "no-target" | "unreachable" | "already-there" | "on-track";

function fmtDateLong(iso: string): string {
  const d = new Date(iso + "T12:00:00");
  return d.toLocaleDateString("en-US", { month: "long", year: "numeric" });
}

/** Mirrors lib/freedom.ts's internal `addMonths` (not exported) so the
 *  client-recomputed target date uses the identical UTC month-add logic. */
function addMonthsIso(months: number): string {
  const today = new Date();
  return new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth() + months, today.getUTCDate()))
    .toISOString()
    .slice(0, 10);
}

export default function PlanClient({
  recompute,
  insufficientData,
  savingsRatePct,
  initialSettings,
  waterfallCtx,
}: {
  recompute:        RecomputeInput;
  insufficientData: boolean;
  savingsRatePct:   number | null;
  initialSettings:  PlanSettingsData;
  waterfallCtx:     WaterfallContext;
}) {
  const swr = initialSettings.swrBps / 10_000;
  const annualRealReturn = initialSettings.expectedRealReturnBps / 10_000;

  // The household's saved SWR/return applied to the snapshot's raw inputs —
  // computeFreedom is pure, safe to re-run client-side (same idiom as
  // FreedomHeroCard's custom-SWR recompute).
  const freedom: FreedomResult = useMemo(
    () => computeFreedom({ ...recompute, safeWithdrawalRate: swr, annualRealReturn }),
    [recompute, swr, annualRealReturn],
  );

  const derivedFiNumberCents = freedom.financialIndependence?.fiNumberCents ?? null;
  const hasExplicitTarget = initialSettings.fireTargetCents != null;
  const effectiveTargetCents = initialSettings.fireTargetCents ?? derivedFiNumberCents;

  const years = effectiveTargetCents != null
    ? yearsToTarget(
        recompute.investableNetWorthCents,
        recompute.monthlyWealthContributionCents,
        effectiveTargetCents,
        annualRealReturn,
      )
    : null;

  const heroState: HeroState =
    effectiveTargetCents == null ? "no-target"
      : years == null ? "unreachable"
      : years <= 0 ? "already-there"
      : "on-track";

  const heroDate = heroState === "on-track" && years != null ? addMonthsIso(Math.ceil(years * 12)) : null;

  // Age-vs-target line (only when both birth year and a target age are set).
  let ageLine: string | null = null;
  if (initialSettings.birthYear != null && initialSettings.targetAge != null && years != null && years > 0) {
    const currentAge = new Date().getFullYear() - initialSettings.birthYear;
    const fiAge = Math.round(currentAge + years);
    const diff = initialSettings.targetAge - fiAge;
    ageLine =
      diff === 0
        ? `Right on track for your target age of ${initialSettings.targetAge}.`
        : diff > 0
          ? `About ${diff} year${diff !== 1 ? "s" : ""} ahead of your target of ${initialSettings.targetAge}.`
          : `About ${Math.abs(diff)} year${Math.abs(diff) !== 1 ? "s" : ""} behind your target of ${initialSettings.targetAge}.`;
  }

  return (
    <PageShell width="standard" className="space-y-6">
      <PageHeader
        eyebrow="Compound Plus"
        title="FIRE Plan"
        description="Your work-optional date, what-if scenarios, and a contribution priority order — grounded in your real numbers."
      />

      {/* ── Hero ── */}
      <div className="relative overflow-hidden rounded-2xl bg-gradient-to-br from-brand-green via-emerald-800 to-emerald-950 p-6 sm:p-8 text-white shadow-lg shadow-emerald-950/20">
        <div aria-hidden className="pointer-events-none absolute -right-16 -top-16 h-48 w-48 rounded-full bg-brand-gold/20 blur-3xl" />
        <div aria-hidden className="pointer-events-none absolute -bottom-20 -left-10 h-48 w-48 rounded-full bg-emerald-400/10 blur-3xl" />

        <div className="relative">
          {heroState === "no-target" && (
            <>
              <p className="text-sm text-emerald-100/90">Work-optional by</p>
              <p className="mt-2 text-2xl font-bold text-white sm:text-3xl">Not enough data yet</p>
              <p className="mt-2 text-sm text-emerald-100/90 max-w-md">
                {insufficientData
                  ? "Connect an account or set your income for a sharper estimate — or set your own FIRE target below to start tracking progress."
                  : "Set a FIRE target below to start tracking your work-optional date."}
              </p>
            </>
          )}

          {heroState === "already-there" && (
            <>
              <p className="text-sm text-emerald-100/90">You&apos;re already there</p>
              <p className="mt-1 text-3xl font-bold text-white sm:text-4xl">Work-optional now 🎉</p>
            </>
          )}

          {heroState === "unreachable" && (
            <>
              <p className="text-sm text-emerald-100/90">Work-optional by</p>
              <p className="mt-2 text-2xl font-bold text-white sm:text-3xl">Not on pace yet</p>
              <p className="mt-2 text-sm text-emerald-100/90 max-w-md">
                At your current monthly contribution, we can&apos;t project a date. Increase how much moves
                toward savings/investing each month, or revisit your plan settings below.
              </p>
            </>
          )}

          {heroState === "on-track" && heroDate != null && (
            <>
              <p className="text-sm text-emerald-100/90">Work-optional by</p>
              <p className="mt-1 text-4xl font-bold tracking-tight text-white sm:text-5xl">{fmtDateLong(heroDate)}</p>
              {ageLine && <p className="mt-2 text-sm text-brand-gold">{ageLine}</p>}
            </>
          )}

          {effectiveTargetCents != null && effectiveTargetCents > 0 && (
            <div className="mt-5">
              <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 text-xs text-emerald-100/80 mb-1.5">
                <span>{hasExplicitTarget ? "Progress toward your custom goal" : "25× your spending — set your own target below"}</span>
                <span className="tabular-nums font-medium text-white">
                  {fmtCents(recompute.investableNetWorthCents)} of {fmtCents(effectiveTargetCents)}
                </span>
              </div>
              <ProgressBar
                value={Math.min(100, Math.round((recompute.investableNetWorthCents / effectiveTargetCents) * 100))}
                height="md"
                fillClassName="bg-brand-gold"
                aria-label="Progress toward FIRE number"
              />
            </div>
          )}

          {effectiveTargetCents != null && (
            <StatGrid cols={3} baseCols={2} className="mt-5">
              {/* onDark: this grid sits on the always-dark evergreen hero
                  gradient, which does NOT change with the theme — without it
                  the light-mode tones render dark-on-dark. */}
              <Stat label={hasExplicitTarget ? "Your Target" : "FI Number"} value={fmtCents(effectiveTargetCents)} tone="brand" onDark />
              <Stat label="Invested Now" value={fmtCents(recompute.investableNetWorthCents)} onDark />
              {savingsRatePct != null && <Stat label="Savings Rate" value={`${savingsRatePct}%`} onDark />}
            </StatGrid>
          )}
        </div>
      </div>

      {/* ── What-if panel (C-lite, exactly three levers) ── */}
      <WhatIfPanel
        investableNetWorthCents={recompute.investableNetWorthCents}
        monthlyContributionCents={recompute.monthlyWealthContributionCents}
        effectiveTargetCents={effectiveTargetCents}
        savedAnnualRealReturn={annualRealReturn}
        birthYear={initialSettings.birthYear}
      />

      {/* ── Contribution waterfall ── */}
      <WaterfallCard initialWaterfall={initialSettings.waterfall} ctx={waterfallCtx} />

      {/* ── Plan settings ── */}
      <PlanSettingsSection initialSettings={initialSettings} />

      <p className="text-xs text-gray-400 dark:text-ink-50/50 text-center px-4">
        Projections are estimates based on your data and assumptions — informational only, never financial advice.
      </p>
    </PageShell>
  );
}
