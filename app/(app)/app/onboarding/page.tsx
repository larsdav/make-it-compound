import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/auth/server";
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
              onboarding_step, onboarding_completed_at, role
       FROM profiles WHERE id = ? LIMIT 1`,
    )
    .bind(user.id)
    .first<{
      full_name: string | null;
      monthly_income_cents: number | null;
      household_size: number | null;
      onboarding_step: number;
      onboarding_completed_at: string | null;
      role: string | null;
    }>();

  // Coaches have their own onboarding at /coach/onboarding (plan selection).
  if (profile?.role === "coach" || profile?.role === "admin") {
    redirect("/coach/onboarding");
  }

  const [accountRow, budgetRow] = await Promise.all([
    env.DB_CORE.prepare("SELECT COUNT(*) AS n FROM accounts WHERE user_id = ?")
      .bind(user.id).first<{ n: number }>(),
    env.DB_CORE.prepare("SELECT COUNT(*) AS n FROM budgets WHERE user_id = ?")
      .bind(user.id).first<{ n: number }>(),
  ]);
  const accountCount = accountRow?.n ?? 0;
  const budgetCount = budgetRow?.n ?? 0;

  // If onboarding is already complete AND the user has data, send them home.
  // If they finished the wizard but have no accounts (e.g. disconnected the
  // only one), they came here via the empty-state "Get started" CTA on /app —
  // let them re-run the wizard from step 0 instead of bouncing them back.
  if (profile?.onboarding_completed_at && accountCount > 0) redirect("/app");

  // Resume on the recorded step, clamped to the valid range.
  // Re-entry after completion restarts at step 0.
  const resumeStep = profile?.onboarding_completed_at
    ? 0
    : Math.min(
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
