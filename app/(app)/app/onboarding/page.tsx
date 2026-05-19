import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { getEnvAsync } from "@/lib/cf-context";
import OnboardingWizard from "./OnboardingWizard";
import { ONBOARDING_TOTAL_STEPS } from "@/schemas/domain/lifecycle";

export const metadata: Metadata = {
  title: "Get started",
  robots: { index: false, follow: false },
};

export default async function OnboardingPage() {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) redirect("/auth/sign-in");

  const env = await getEnvAsync();
  const profile = await env.DB_CORE
    .prepare(
      `SELECT full_name, monthly_income_cents, household_size,
              onboarding_step, onboarding_completed_at
       FROM profiles WHERE id = ? LIMIT 1`,
    )
    .bind(user.id)
    .first<{
      full_name: string | null;
      monthly_income_cents: number | null;
      household_size: number | null;
      onboarding_step: number;
      onboarding_completed_at: string | null;
    }>();

  // If the user has already finished onboarding, don't trap them here.
  if (profile?.onboarding_completed_at) redirect("/app");

  const [accountRow, budgetRow] = await Promise.all([
    env.DB_CORE.prepare("SELECT COUNT(*) AS n FROM accounts WHERE user_id = ?")
      .bind(user.id).first<{ n: number }>(),
    env.DB_CORE.prepare("SELECT COUNT(*) AS n FROM budgets WHERE user_id = ?")
      .bind(user.id).first<{ n: number }>(),
  ]);
  const accountCount = accountRow?.n ?? 0;
  const budgetCount = budgetRow?.n ?? 0;

  // Resume on the recorded step, clamped to the valid range.
  const resumeStep = Math.min(
    Math.max(profile?.onboarding_step ?? 0, 0),
    ONBOARDING_TOTAL_STEPS - 1,
  );

  return (
    <div className="min-h-screen bg-brand-cream flex items-start justify-center px-4 py-12">
      <OnboardingWizard
        email={user.email ?? ""}
        profile={profile}
        hasAccounts={accountCount > 0}
        hasBudgets={budgetCount > 0}
        initialStep={resumeStep}
      />
    </div>
  );
}
