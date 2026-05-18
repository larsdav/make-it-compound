import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { getCoachSubscriptionState } from "@/lib/coach/billing";
import BillingActions from "../settings/billing/BillingActions";

export const metadata: Metadata = {
  title: "Welcome to Compound for Coaches",
  robots: { index: false, follow: false },
};

export const dynamic = "force-dynamic";

/**
 * Post-approval landing. Asks the coach to pick a plan before they can use
 * the dashboard. If they already have an active subscription we bounce
 * straight to /coach.
 */
export default async function CoachOnboardingPage() {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) redirect("/login");
  const sub = await getCoachSubscriptionState(user.id);
  if (sub.hasActive) redirect("/coach");

  return (
    <div className="max-w-3xl mx-auto px-6 lg:px-10 py-16 lg:py-24">
      <header className="mb-10 text-center">
        <p className="text-xs font-bold text-brand-gold uppercase tracking-widest mb-3">Compound for Coaches</p>
        <h1 className="text-3xl lg:text-5xl font-bold text-brand-black dark:text-white">Welcome — let&apos;s set you up.</h1>
        <p className="mt-4 text-base text-slate-600 leading-relaxed max-w-xl mx-auto">
          Pick a plan to unlock your dashboard, invite your clients, and start every session with their real numbers in front of you.
        </p>
      </header>
      <BillingActions hasActiveSub={false} currentPlan={null} />
    </div>
  );
}
