import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/auth/server";
import { getEnvAsync } from "@/lib/cf-context";
import { dbGetBudgetSetup } from "@/lib/budget-methods/setup";
import { resolveClientBudgetMethod } from "@/lib/budget-methods/resolve";
import { coachHasActiveCustomTemplate, isCustomEnabled } from "@/lib/budget-methods/availability";
import CustomFlow from "./CustomFlow";

export const metadata: Metadata = {
  title: "Set Up Your Budget",
  robots: { index: false, follow: false },
};

/**
 * /app/onboarding/custom — the coach-defined custom-method setup flow
 * (5 screens: connect accounts → income → introduction → bucket allocations
 * → summary). Subscription gating is the /app middleware's job; this page
 * adds the flow gates: coaches go to their onboarding, completed setups go
 * to the dashboard, a different resolved method goes to its own flow, and
 * custom REQUIRES an active coach connection whose coach has an active
 * template — without one the client is sent back to the method picker.
 * NEW entry additionally requires the custom rollout flag (a user already
 * mid-setup on custom may continue even if the flag is later disabled).
 */
export default async function CustomOnboardingPage() {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) redirect("/login");

  const env = await getEnvAsync();
  const [profile, setup, plaidItem, resolvedMethod, flagEnabled, connection] = await Promise.all([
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
    isCustomEnabled(env),
    env.DB_CORE
      .prepare("SELECT coach_id FROM coach_connections WHERE customer_id = ? AND status = 'active' LIMIT 1")
      .bind(user.id)
      .first<{ coach_id: string }>(),
  ]);

  if (profile?.role === "coach" || profile?.role === "admin") redirect("/coach/onboarding");
  if (setup?.completedAt) redirect("/app");
  if (resolvedMethod === "plan_ahead") redirect("/app/onboarding/plan-ahead");
  if (resolvedMethod === "zero_based") redirect("/app/onboarding/zero-based");
  if (resolvedMethod === "fifty_thirty_twenty") redirect("/app/onboarding/fifty-thirty-twenty");
  if (resolvedMethod !== "custom" && !flagEnabled) redirect("/app/onboarding/method");

  // Custom is coach-defined: no coach or no active template → back to the picker.
  const templateReady = connection
    ? await coachHasActiveCustomTemplate(env, connection.coach_id)
    : false;
  if (!templateReady) redirect("/app/onboarding/method");

  return (
    <div className="min-h-screen bg-brand-cream dark:bg-ink-900 flex items-start justify-center px-4 py-12">
      <CustomFlow
        hasPlaid={!!plaidItem}
        initialIncomeCents={setup?.monthlyIncomeCents ?? null}
      />
    </div>
  );
}
