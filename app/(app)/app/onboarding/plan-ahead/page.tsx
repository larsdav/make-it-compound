import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/auth/server";
import { getEnvAsync } from "@/lib/cf-context";
import { dbGetBudgetSetup } from "@/lib/budget-methods/setup";
import { resolveClientBudgetMethod } from "@/lib/budget-methods/resolve";
import { needsCoachPlanSelection } from "@/lib/budget-methods/setup-access";
import PlanAheadFlow from "./PlanAheadFlow";

export const metadata: Metadata = {
  title: "Set Up Your Budget",
  robots: { index: false, follow: false },
};

/**
 * /app/onboarding/plan-ahead — the guided budget-setup flow (5 screens:
 * connect accounts → confirm fixed bills → day-to-day budget → sinking
 * funds → summary). Subscription gating is enforced by the /app middleware
 * like every other /app route; this page adds the flow-specific gates:
 * coaches go to their own onboarding, and a user whose setup is already
 * complete goes back to the dashboard.
 */
export default async function PlanAheadOnboardingPage() {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) redirect("/login");

  const env = await getEnvAsync();
  const [profile, setup, plaidItem] = await Promise.all([
    env.DB_CORE
      .prepare("SELECT role FROM profiles WHERE id = ? LIMIT 1")
      .bind(user.id)
      .first<{ role: string | null }>(),
    dbGetBudgetSetup(env.DB_CORE, user.id),
    env.DB_CORE
      .prepare("SELECT id FROM plaid_items WHERE user_id = ? AND status != 'disconnected' LIMIT 1")
      .bind(user.id)
      .first<{ id: string }>(),
  ]);

  if (await needsCoachPlanSelection(profile?.role, user.id)) redirect("/coach/onboarding");
  if (setup?.completedAt) redirect("/app");

  // Sprint 2: a client resolved onto a different method goes to its flow.
  const resolvedMethod = await resolveClientBudgetMethod(env, user.id);
  if (resolvedMethod === "zero_based") redirect("/app/onboarding/zero-based");
  if (resolvedMethod === "fifty_thirty_twenty") redirect("/app/onboarding/fifty-thirty-twenty");

  return (
    <div className="min-h-screen bg-brand-cream dark:bg-ink-900 flex items-start justify-center px-4 py-12">
      <PlanAheadFlow hasPlaid={!!plaidItem} />
    </div>
  );
}
