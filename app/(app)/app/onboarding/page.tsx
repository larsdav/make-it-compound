import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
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

  const { data: profile } = await supabase
    .from("profiles")
    .select("full_name, monthly_income_cents, household_size, onboarding_step, onboarding_completed_at")
    .eq("id", user.id)
    .single();

  // If the user has already finished onboarding, don't trap them here.
  if (profile?.onboarding_completed_at) redirect("/app");

  const [{ count: accountCount }, { count: budgetCount }] = await Promise.all([
    supabase.from("accounts").select("id", { count: "exact", head: true }).eq("user_id", user.id),
    supabase.from("budgets") .select("id", { count: "exact", head: true }).eq("user_id", user.id),
  ]);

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
        hasAccounts={(accountCount ?? 0) > 0}
        hasBudgets={(budgetCount ?? 0) > 0}
        initialStep={resumeStep}
      />
    </div>
  );
}
