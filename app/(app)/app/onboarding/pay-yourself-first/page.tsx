import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/auth/server";
import { getEnvAsync } from "@/lib/cf-context";
import { dbGetBudgetSetup, dbIsFirstBudgetSetup } from "@/lib/budget-methods/setup";
import { resolveProfileTakeHomeCents } from "@/lib/budget-methods/income";
import OnboardingProgress, { ONBOARDING_PHASES } from "@/components/onboarding/OnboardingProgress";
import { resolveClientBudgetMethod } from "@/lib/budget-methods/resolve";
import { needsCoachPlanSelection } from "@/lib/budget-methods/setup-access";
import { METHOD_ONBOARDING_PATH, IMPLEMENTED_METHODS } from "@/lib/budget-methods/types";
import PayYourselfFirstFlow from "./PayYourselfFirstFlow";

export const metadata: Metadata = {
  title: "Set Up Your Budget",
  robots: { index: false, follow: false },
};

/**
 * /app/onboarding/pay-yourself-first — the guided PYF setup flow (4 screens:
 * connect accounts → income → savings target → summary). Subscription gating
 * is the /app middleware's job; this page adds the flow gates: coaches go to
 * their onboarding, completed setups go to the dashboard, and a different
 * resolved method goes to its own flow.
 */
export default async function PayYourselfFirstOnboardingPage() {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) redirect("/login");

  const env = await getEnvAsync();
  const [profile, setup, plaidItem, resolvedMethod] = await Promise.all([
    env.DB_CORE
      .prepare("SELECT role FROM profiles WHERE id = ? LIMIT 1")
      .bind(user.id)
      .first<{ role: string | null }>(),
    dbGetBudgetSetup(env.DB_CORE, user.id),
    env.DB_CORE
      .prepare("SELECT id FROM plaid_items WHERE user_id = ? AND status != 'disconnected' LIMIT 1")
      .bind(user.id)
      .first<{ id: string }>(),
    resolveClientBudgetMethod(env, user.id),
  ]);

  if (await needsCoachPlanSelection(profile?.role, user.id)) redirect("/coach/onboarding");
  if (setup?.completedAt) redirect("/app");
  if (
    resolvedMethod &&
    resolvedMethod !== "pay_yourself_first" &&
    (IMPLEMENTED_METHODS as readonly string[]).includes(resolvedMethod)
  ) {
    redirect(METHOD_ONBOARDING_PATH[resolvedMethod]);
  }

  const [connection, firstSetup] = await Promise.all([
    env.DB_CORE
      .prepare("SELECT id FROM coach_connections WHERE customer_id = ? AND status = 'active' LIMIT 1")
      .bind(user.id)
      .first<{ id: string }>(),
    dbIsFirstBudgetSetup(env.DB_CORE, user.id),
  ]);

  // Income is profile-synced when the (household-summed) take-home is set —
  // prefill the income step and render it read-only ("change it in Settings").
  const profileTakeHome = setup ? null : await resolveProfileTakeHomeCents(env.DB_CORE, user.id);
  const initialIncomeCents = setup?.monthlyIncomeCents ?? profileTakeHome;
  const incomeSyncedFromProfile = setup ? setup.incomeSource === "profile" : profileTakeHome !== null;

  return (
    <div className="min-h-screen bg-brand-cream dark:bg-ink-900 flex items-start justify-center px-4 py-12">
      <div className="w-full max-w-2xl">
        {/* First-time onboarding continues the wizard's progress story; method
            changes/restores reuse this route without the new-user chrome. */}
        {firstSetup && <OnboardingProgress phase={ONBOARDING_PHASES.setup} />}
        <PayYourselfFirstFlow
          hasPlaid={!!plaidItem}
          coachConnected={!!connection}
          initialIncomeCents={initialIncomeCents}
          incomeSyncedFromProfile={incomeSyncedFromProfile}
          firstSetup={firstSetup}
        />
      </div>
    </div>
  );
}
