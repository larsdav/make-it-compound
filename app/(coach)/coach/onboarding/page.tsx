import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/auth/server";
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

  const tiers = [
    { name: "Starter", price: 49,  cap: "Up to 10 clients",  desc: "Solo practitioners getting started." },
    { name: "Growth",  price: 99,  cap: "Up to 30 clients",  desc: "A growing book of business.", featured: true },
    { name: "Pro",     price: 199, cap: "Unlimited clients", desc: "Full practice with a team or large roster." },
  ];
  const included = [
    "Live read-only dashboard for every client",
    "Encrypted, coach-private session notes",
    "One-click client invitation system",
    "Per-client cash-flow trends and budget-health scores",
    "Your own Compound app included — no separate subscription",
    "Cancel any time",
  ];

  return (
    <div className="max-w-4xl mx-auto px-6 lg:px-10 py-16 lg:py-24">
      <header className="mb-10 text-center">
        <p className="text-xs font-bold text-brand-gold uppercase tracking-widest mb-3">Compound for Coaches</p>
        <h1 className="text-3xl lg:text-5xl font-bold text-brand-black dark:text-white">Welcome — let&apos;s set you up.</h1>
        <p className="mt-4 text-base text-slate-600 leading-relaxed max-w-xl mx-auto">
          Pick a plan to unlock your dashboard, invite your clients, and start every session with their real numbers in front of you.
        </p>
        <p className="mt-3 text-sm font-semibold text-brand-green">
          30 days free · no credit card required · cancel any time
        </p>
        <p className="mt-4 text-sm text-slate-500">
          Want to look around first?{" "}
          <a href="/coaches/demo" className="text-brand-green underline">Tour a sample client dashboard →</a>
        </p>
      </header>

      <section className="mb-10 grid grid-cols-1 md:grid-cols-3 gap-4">
        {tiers.map((tier) => (
          <div
            key={tier.name}
            className={`rounded-2xl p-6 border-2 bg-white dark:bg-gray-900 ${
              tier.featured ? "border-brand-green relative" : "border-stone-100 dark:border-gray-800"
            }`}
          >
            {tier.featured && (
              <span className="absolute -top-3 right-4 bg-brand-gold text-brand-black text-xs font-bold px-3 py-1 rounded-full">
                Most popular
              </span>
            )}
            <h3 className="text-lg font-bold text-brand-black dark:text-white mb-1">{tier.name}</h3>
            <p className="text-xs text-slate-500 mb-3">{tier.cap}</p>
            <p className="mb-2">
              <span className="text-3xl font-bold text-brand-black dark:text-white">${tier.price}</span>
              <span className="text-slate-500 text-sm ml-1">/ mo</span>
            </p>
            <p className="text-xs text-slate-500 leading-relaxed">{tier.desc}</p>
          </div>
        ))}
      </section>

      <section className="mb-10 bg-white dark:bg-gray-900 rounded-2xl p-6 shadow-sm">
        <p className="text-xs font-bold text-brand-black dark:text-white uppercase tracking-wider mb-3">
          Every plan includes
        </p>
        <ul className="grid grid-cols-1 sm:grid-cols-2 gap-2">
          {included.map((f) => (
            <li key={f} className="flex items-start gap-2 text-sm text-slate-700 dark:text-slate-300">
              <span className="text-brand-green mt-0.5" aria-hidden="true">✓</span>
              {f}
            </li>
          ))}
        </ul>
      </section>

      <BillingActions hasActiveSub={false} currentPlan={null} />
    </div>
  );
}
