import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/auth/server";
import { getEnvAsync } from "@/lib/cf-context";
import Heading from "@/components/ui/Heading";
import CancelSubscriptionFlow from "../billing/CancelSubscriptionFlow";
import { getMethodPageContext, framedMethod } from "@/lib/budget-methods/page-context";
import { BUDGET_METHOD_INFO } from "@/lib/budget-methods/types";
import Card from "@/components/ui/Card";

export const metadata: Metadata = {
  title: "Cancel Subscription",
  robots: { index: false, follow: false },
};

/**
 * Pre-cancellation screen (Gap 5). One screen, no dark patterns: states
 * plainly what cancelling removes (Plaid connections, coach pause, partner
 * access) and what is kept (the full budget setup + history, restorable for
 * 12 months), then a single "Continue to cancel" action into the existing
 * cancellation flow (reason capture → optional pause offer → confirm).
 *
 * Linked from the billing page; users with nothing to cancel are bounced
 * back there.
 */
export default async function CancelSettingsPage() {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) redirect("/login");

  const env = await getEnvAsync();
  const [sub, profile, coachConn] = await Promise.all([
    env.DB_CORE
      .prepare(
        `SELECT status, plan, plan_tier, current_period_ends_at, billing_subscription_ref, cancel_at_period_end
         FROM subscriptions WHERE user_id = ? LIMIT 1`,
      )
      .bind(user.id)
      .first<{
        status: string;
        plan: "monthly" | "annual" | "free_trial" | "legacy_free";
        plan_tier: "base" | "plus" | null;
        current_period_ends_at: string | null;
        billing_subscription_ref: string | null;
        cancel_at_period_end: number | null;
      }>(),
    env.DB_CORE
      .prepare("SELECT household_id, household_role, preferred_timezone FROM profiles WHERE id = ? LIMIT 1")
      .bind(user.id)
      .first<{ household_id: string | null; household_role: string | null; preferred_timezone: string | null }>(),
    env.DB_CORE
      .prepare("SELECT id FROM coach_connections WHERE customer_id = ? AND status = 'active' LIMIT 1")
      .bind(user.id)
      .first<{ id: string }>()
      .catch(() => null),
  ]);

  // Nothing cancellable (no active sub, already cancelled/scheduled) — the
  // billing page is the right surface for whatever state they're in.
  if (!sub?.billing_subscription_ref || sub.status === "cancelled" || (sub.cancel_at_period_end ?? 0) === 1) {
    redirect("/app/settings/billing");
  }

  // Name the user's actual method in "what you'll keep" — concrete beats
  // generic when someone is deciding whether their setup is worth keeping.
  const methodCtx = await getMethodPageContext(env, user.id).catch(() => null);
  const keptMethod = methodCtx ? framedMethod(methodCtx) : null;
  const keptMethodName = keptMethod ? BUDGET_METHOD_INFO[keptMethod].name : null;

  const isHouseholdOwner = profile?.household_id != null && profile.household_role === "owner";
  const tz = profile?.preferred_timezone ?? "UTC";
  const endsAtFormatted = sub.current_period_ends_at
    ? new Date(sub.current_period_ends_at).toLocaleDateString("en-US", {
        month: "long", day: "numeric", year: "numeric", timeZone: tz,
      })
    : null;

  return (
    <div className="max-w-2xl mx-auto px-4 sm:px-6 lg:px-4 py-8 space-y-6">
      <div>
        <Link
          href="/app/settings/billing"
          className="inline-flex items-center gap-1 text-sm text-gray-500 dark:text-ink-50/60 hover:text-brand-black dark:hover:text-ink-50 mb-3 transition-colors"
        >
          <span aria-hidden="true">←</span>
          Back to billing
        </Link>
        <p className="text-xs font-bold text-brand-gold uppercase tracking-widest mb-1">Settings</p>
        <Heading level={2}>Cancel Subscription</Heading>
      </div>

      <Card bordered className="p-6 space-y-3">
        <h2 className="text-sm font-bold text-brand-black dark:text-ink-50">What you&apos;ll lose</h2>
        <ul className="space-y-2 text-sm text-gray-600 dark:text-ink-50/80 leading-relaxed list-disc pl-5">
          <li>
            Your bank connections will be removed. You&apos;ll need to reconnect your
            accounts if you resubscribe.
          </li>
          {coachConn && (
            <li>
              Your coach connection will be paused. If you resubscribe, it picks
              back up automatically.
            </li>
          )}
          {isHouseholdOwner && (
            <li>Your partner will lose access to your shared budget.</li>
          )}
        </ul>
      </Card>

      <Card bordered className="p-6 space-y-3">
        <h2 className="text-sm font-bold text-brand-black dark:text-ink-50">What you&apos;ll keep</h2>
        <p className="text-sm text-gray-600 dark:text-ink-50/80 leading-relaxed">
          {keptMethodName
            ? <>Your {keptMethodName} budget setup and transaction history are saved for 12
              months. If you resubscribe, you can restore your full setup and pick up where
              you left off.</>
            : <>Your budget setup and transaction history are saved for 12 months. If you
              resubscribe, you can restore your full setup and pick up where you left off.</>}
        </p>
      </Card>

      <div className="flex flex-col sm:flex-row items-start sm:items-center gap-3">
        <CancelSubscriptionFlow
          endsAtFormatted={endsAtFormatted}
          currentPlan={sub.plan}
          currentTier={sub.plan_tier ?? "base"}
          openerLabel="Continue to cancel"
          openerVariant="button"
        />
        <Link
          href="/app/settings/billing"
          className="text-sm font-medium text-gray-600 dark:text-ink-50/80 underline-offset-2 hover:underline min-h-11 inline-flex items-center px-2"
        >
          Keep my subscription
        </Link>
      </div>
    </div>
  );
}
