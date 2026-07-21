import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { getRequestUser } from "@/lib/auth/request-user";
import { getEnvAsync } from "@/lib/cf-context";
import { isPlusTier } from "@/lib/billing/tier";
import UpgradeToPlus from "@/components/billing/UpgradeToPlus";
import { track } from "@/lib/analytics/track";
import { getFreedomSnapshot } from "@/lib/freedom-inputs";
import { getPlanningSettings, getHouseholdBirthYears } from "@/lib/planning/settings";
import { contributionLimitsFor } from "@/lib/planning/limits";
import type { WaterfallContext } from "@/lib/planning/waterfall";
import { loadHouseholdPretax } from "@/lib/savings/pretax";
import PlanClient from "./PlanClient";

export const metadata: Metadata = {
  title: "FIRE Plan",
  robots: { index: false, follow: false },
};

export default async function PlanPage() {
  const user = await getRequestUser();
  if (!user) redirect("/login");

  const env = await getEnvAsync();

  // Compound Plus gate — mirrors /app/hsa + /app/retirement exactly.
  if (!(await isPlusTier(user.id, env))) {
    return (
      <div className="py-12">
        <UpgradeToPlus
          feature="FIRE Plan"
          description="See your work-optional date, run what-if scenarios, and track your contribution waterfall — all powered by your real numbers."
        />
      </div>
    );
  }

  // Fire-and-forget — never blocks the render.
  track(env, "plan_viewed", { userId: user.id });

  const now = new Date();
  const currentYear = now.getUTCFullYear();
  const jan1 = Date.UTC(currentYear, 0, 1);
  const jan1Next = Date.UTC(currentYear + 1, 0, 1);
  const yearFraction = (now.getTime() - jan1) / (jan1Next - jan1);

  const [snapshot, settings, birthYears, pretax, meRow] = await Promise.all([
    getFreedomSnapshot(user.id, env),
    getPlanningSettings(user.id, env),
    getHouseholdBirthYears(user.id, env),
    loadHouseholdPretax(user.id, env),
    env.DB_CORE
      .prepare(`SELECT birth_year FROM profiles WHERE id = ?`)
      .bind(user.id)
      .first<{ birth_year: number | null }>(),
  ]);

  const limits = contributionLimitsFor(currentYear);
  const waterfallCtx: WaterfallContext = {
    limits,
    yearFraction,
    pretaxMonthly: {
      p401kCents: pretax.four01kCents,
      matchCents: pretax.matchCents,
      hsaCents:   pretax.hsaCents,
    },
    birthYears,
    currentYear,
  };

  return (
    <PlanClient
      recompute={snapshot.recompute}
      insufficientData={snapshot.insufficientData}
      savingsRatePct={snapshot.savingsRatePct}
      initialSettings={{
        fireTargetCents:       settings.fireTargetCents,
        targetAge:             settings.targetAge,
        expectedRealReturnBps: settings.expectedRealReturnBps,
        swrBps:                settings.swrBps,
        waterfall:             settings.waterfall,
        birthYear:             meRow?.birth_year ?? null,
      }}
      waterfallCtx={waterfallCtx}
    />
  );
}
