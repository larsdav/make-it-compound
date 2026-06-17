import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/auth/server";
import { getCoachSubscriptionState } from "@/lib/coach/billing";
import { COACH_TIERS } from "@/app/(main)/_home/pricing-constants";
import BillingActions from "../settings/billing/BillingActions";

export const metadata: Metadata = {
  title: "Welcome to Compound for Coaches",
  robots: { index: false, follow: false },
};

export const dynamic = "force-dynamic";

/**
 * Shown when a coach has no active subscription — either they haven't picked
 * a plan yet (the coach trial runs through Paddle, started at first checkout),
 * or their trial has expired. If they already have an active subscription we
 * bounce to /coach.
 */
export default async function CoachOnboardingPage() {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) redirect("/login");
  const sub = await getCoachSubscriptionState(user.id);
  if (sub.hasActive) redirect("/coach");

  // Distinguish between a Paddle trial that has run out (status still
  // 'trialing' but trial_ends_at passed, so hasActive is false) vs. a coach who
  // hasn't picked a plan yet (no subscription row at all — the normal
  // post-approval state).
  const trialExpired = sub.status === "trialing";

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
        {trialExpired ? (
          <>
            <h1 className="text-3xl lg:text-5xl font-bold text-brand-black dark:text-ink-50">Your Free Trial Has Ended.</h1>
            <p className="mt-4 text-base text-gray-600 leading-relaxed max-w-xl mx-auto">
              Choose a plan to get back into your dashboard and keep working with your clients.
            </p>
          </>
        ) : (
          <>
            <h1 className="text-3xl lg:text-5xl font-bold text-brand-black dark:text-ink-50">Choose a Plan to Get Started.</h1>
            <p className="mt-4 text-base text-gray-600 leading-relaxed max-w-xl mx-auto">
              Pick a plan to unlock your dashboard, invite your clients, and start every session with their real numbers in front of you.
            </p>
            <p className="mt-3 text-sm font-semibold text-brand-green">
              34 days free · card required, no charge until it ends · cancel any time
            </p>
          </>
        )}
      </header>

      <section className="mb-10 grid grid-cols-1 md:grid-cols-3 gap-4">
        {COACH_TIERS.map((tier) => (
          <div
            key={tier.name}
            className={`rounded-2xl p-6 border-2 bg-white dark:bg-ink-800 ${
              tier.featured ? "border-brand-green relative" : "border-stone-100 dark:border-white/8"
            }`}
          >
            {tier.featured && (
              <span className="absolute -top-3 right-4 bg-brand-gold text-brand-black text-xs font-bold px-3 py-1 rounded-full">
                Most popular
              </span>
            )}
            <h3 className="text-lg font-bold text-brand-black dark:text-ink-50 mb-1">{tier.name}</h3>
            <p className="text-xs text-gray-500 dark:text-ink-50/65 mb-3">{tier.cap}</p>
            <p className="mb-2">
              <span className="text-3xl font-bold text-brand-black dark:text-ink-50">${tier.priceUsd}</span>
              <span className="text-gray-500 dark:text-ink-50/65 text-sm ml-1">/ mo</span>
            </p>
            <p className="text-xs text-gray-500 dark:text-ink-50/65 leading-relaxed">{tier.description}</p>
          </div>
        ))}
      </section>

      <section className="mb-10 bg-white dark:bg-ink-800 rounded-2xl p-6 shadow-sm">
        <p className="text-xs font-bold text-brand-black dark:text-ink-50 uppercase tracking-wider mb-3">
          Every plan includes
        </p>
        <ul className="grid grid-cols-1 sm:grid-cols-2 gap-2">
          {included.map((f) => (
            <li key={f} className="flex items-start gap-2 text-sm text-gray-700 dark:text-ink-50/80">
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
