import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/auth/server";
import { getEnvAsync } from "@/lib/cf-context";
import { dbGetBudgetSetup } from "@/lib/budget-methods/setup";
import { resolveClientBudgetMethod } from "@/lib/budget-methods/resolve";
import { isZeroBasedEnabled } from "@/lib/budget-methods/availability";
import ZeroBasedFlow from "./ZeroBasedFlow";

export const metadata: Metadata = {
  title: "Set Up Your Budget",
  robots: { index: false, follow: false },
};

/**
 * /app/onboarding/zero-based — the guided zero-based setup flow (4 screens:
 * connect accounts → income → categories → summary). Subscription gating is
 * the /app middleware's job; this page adds the flow gates: coaches go to
 * their onboarding, completed setups go to the dashboard, a different
 * resolved method goes to its own flow, and NEW entry requires the
 * zero-based rollout flag (a user already mid-setup on zero_based may
 * continue even if the flag is later disabled).
 */
export default async function ZeroBasedOnboardingPage() {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) redirect("/login");

  const env = await getEnvAsync();
  const [profile, setup, plaidItem, resolvedMethod, flagEnabled] = await Promise.all([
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
    isZeroBasedEnabled(env),
  ]);

  if (profile?.role === "coach" || profile?.role === "admin") redirect("/coach/onboarding");
  if (setup?.completedAt) redirect("/app");
  if (resolvedMethod === "plan_ahead") redirect("/app/onboarding/plan-ahead");
  if (resolvedMethod === "fifty_thirty_twenty") redirect("/app/onboarding/fifty-thirty-twenty");
  if (resolvedMethod !== "zero_based" && !flagEnabled) redirect("/app/onboarding/method");

  const [connection] = await Promise.all([
    env.DB_CORE
      .prepare("SELECT id FROM coach_connections WHERE customer_id = ? AND status = 'active' LIMIT 1")
      .bind(user.id)
      .first<{ id: string }>(),
  ]);

  return (
    <div className="min-h-screen bg-brand-cream dark:bg-ink-900 flex items-start justify-center px-4 py-12">
      <ZeroBasedFlow
        hasPlaid={!!plaidItem}
        coachConnected={!!connection}
        initialIncomeCents={setup?.monthlyIncomeCents ?? null}
      />
    </div>
  );
}
