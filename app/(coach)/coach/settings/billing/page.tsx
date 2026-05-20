import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/auth/server";
import { getCoachSubscriptionState, COACH_PLAN_DISPLAY } from "@/lib/coach/billing";
import BillingActions from "./BillingActions";

export const metadata: Metadata = {
  title: "Coach · billing",
  robots: { index: false, follow: false },
};

export const dynamic = "force-dynamic";

export default async function CoachBillingPage() {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) redirect("/login");

  const sub = await getCoachSubscriptionState(user.id);

  return (
    <div className="max-w-3xl mx-auto px-6 lg:px-10 py-10 lg:py-14">
      <header className="mb-8">
        <p className="text-xs font-bold text-brand-gold uppercase tracking-widest mb-2">Coach</p>
        <h1 className="text-3xl lg:text-4xl font-bold text-brand-black dark:text-white">Billing</h1>
        <p className="text-sm text-slate-500 mt-2">
          Manage your Compound for Coaches subscription. Your clients&apos; consumer subscriptions are billed separately.
        </p>
      </header>

      <section className="bg-white dark:bg-gray-900 rounded-2xl shadow-sm p-6 mb-6">
        {sub.hasActive && sub.plan ? (
          <div>
            <p className="text-xs uppercase tracking-wider text-slate-500 font-semibold mb-1">Current plan</p>
            <p className="text-2xl font-bold text-brand-black dark:text-white">{COACH_PLAN_DISPLAY[sub.plan].name}</p>
            <p className="text-sm text-slate-600">${COACH_PLAN_DISPLAY[sub.plan].priceUsd}/mo · {COACH_PLAN_DISPLAY[sub.plan].clients}</p>
            <p className="text-sm text-slate-500 mt-2">
              Status: <span className="font-mono">{sub.status}</span>
              {sub.currentPeriodEndsAt && (
                <> · renews {new Date(sub.currentPeriodEndsAt).toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric", timeZone: "UTC" })}</>
              )}
            </p>
          </div>
        ) : (
          <p className="text-sm text-slate-600">No active subscription. Choose a plan to unlock the coach dashboard.</p>
        )}
      </section>

      <BillingActions hasActiveSub={sub.hasActive} currentPlan={sub.plan} />

      <p className="text-xs text-slate-500 mt-8">
        <Link href="/coach/settings" className="underline">← Back to settings</Link>
      </p>
    </div>
  );
}
