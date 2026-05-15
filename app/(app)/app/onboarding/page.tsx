import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import OnboardingWizard from "./OnboardingWizard";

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
    .select("full_name, monthly_income_cents, household_size")
    .eq("id", user.id)
    .single();

  const { count: accountCount } = await supabase
    .from("accounts")
    .select("id", { count: "exact", head: true })
    .eq("user_id", user.id);

  const { count: budgetCount } = await supabase
    .from("budgets")
    .select("id", { count: "exact", head: true })
    .eq("user_id", user.id);

  return (
    <div className="min-h-screen bg-brand-cream flex items-start justify-center px-4 py-12">
      <OnboardingWizard
        email={user.email ?? ""}
        profile={profile}
        hasAccounts={(accountCount ?? 0) > 0}
        hasBudgets={(budgetCount ?? 0) > 0}
      />
    </div>
  );
}
