import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/auth/server";
import { getEnvAsync } from "@/lib/cf-context";
import { resolveClientBudgetMethodDetailed } from "@/lib/budget-methods/resolve";
import { getBudgetView } from "@/lib/budget-methods/household";
import { needsCoachPlanSelection } from "@/lib/budget-methods/setup-access";
import { customAvailabilityForClient } from "@/lib/budget-methods/availability";
import { dbIsFirstBudgetSetup } from "@/lib/budget-methods/setup";
import OnboardingProgress, { ONBOARDING_PHASES } from "@/components/onboarding/OnboardingProgress";
import {
  BUDGET_METHOD_INFO,
  METHOD_ONBOARDING_PATH,
  METHOD_PICKER_ORDER,
  IMPLEMENTED_METHODS,
} from "@/lib/budget-methods/types";
import MethodPicker from "./MethodPicker";

export const metadata: Metadata = {
  title: "Choose Your Budget Method",
  robots: { index: false, follow: false },
};

/**
 * /app/onboarding/method — the consumer budget-method picker. Shown to
 * direct signups and to coach-invited clients whose coach allows client
 * choice. Everyone else is redirected straight into their resolved method's
 * setup flow, which makes this route the universal "start/resume my budget
 * setup" entry point (emails deep-link here).
 */
export default async function MethodPickerPage() {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) redirect("/login");

  const env = await getEnvAsync();
  const profile = await env.DB_CORE
    .prepare("SELECT role FROM profiles WHERE id = ? LIMIT 1")
    .bind(user.id)
    .first<{ role: string | null }>();
  if (await needsCoachPlanSelection(profile?.role, user.id)) redirect("/coach/onboarding");

  const resolved = await resolveClientBudgetMethodDetailed(env, user.id);
  if (resolved.setupComplete) redirect("/app");

  // Household partners follow the owner's budget (Gap 2) — they never pick
  // a method or run setup; the dashboard shows the shared budget's state.
  if ((await getBudgetView(env, user.id)).isPartnerView) redirect("/app");

  // A locked or already-chosen method skips the picker entirely.
  if (resolved.method) {
    const path = (IMPLEMENTED_METHODS as readonly string[]).includes(resolved.method)
      ? METHOD_ONBOARDING_PATH[resolved.method as (typeof IMPLEMENTED_METHODS)[number]]
      : "/app";
    redirect(path);
  }

  const [customForClient, firstSetup] = await Promise.all([
    customAvailabilityForClient(env, user.id),
    dbIsFirstBudgetSetup(env.DB_CORE, user.id),
  ]);
  // Cards render complexity low → high (PYF first) so a new budgeter can
  // self-select instead of defaulting to whichever card is first.
  const methods = METHOD_PICKER_ORDER.map((method) => ({
    method,
    name:        BUDGET_METHOD_INFO[method].name,
    description: BUDGET_METHOD_INFO[method].description,
    goodFor:     BUDGET_METHOD_INFO[method].goodFor,
    // All methods are live (Sprint 5 removed the rollout flags); custom
    // alone needs a connected coach with an active template. The reason
    // drives the locked card's explanation copy.
    available:         method === "custom" ? customForClient.available : true,
    unavailableReason: method === "custom" ? customForClient.reason : null,
  }));

  return (
    <div className="min-h-screen bg-brand-cream dark:bg-ink-900 flex items-start justify-center px-4 py-12">
      <div className="w-full max-w-3xl">
        {/* Continue the wizard's progress story — but only for a first-time
            setup; method changes/restores reuse this route and must not look
            like new-user onboarding. */}
        {firstSetup && <OnboardingProgress phase={ONBOARDING_PHASES.method} />}
        <MethodPicker
          methods={methods}
          coachRecommended={resolved.allowClientChoice ? resolved.coachDefault : null}
        />
      </div>
    </div>
  );
}
