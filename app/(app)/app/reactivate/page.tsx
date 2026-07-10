import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/auth/server";
import { getEnvAsync } from "@/lib/cf-context";
import { BUDGET_METHODS, BUDGET_METHOD_INFO, type BudgetMethod } from "@/lib/budget-methods/types";
import Heading from "@/components/ui/Heading";
import CheckoutButtons from "../settings/billing/CheckoutButtons";

export const metadata: Metadata = {
  title: "Reactivate",
  robots: { index: false, follow: false },
};

/**
 * Post-cancellation landing (Gap 5). gateForApp redirects fully-lapsed
 * consumers here (reason `cancelled`) instead of the generic billing wall.
 * Shows that their setup is saved (profiles.last_active_method, snapshotted
 * by the cancellation lifecycle), warns about the Plaid reconnect, and
 * offers checkout inline. Trial-lapsed users (flipped to `cancelled` by the
 * daily cron, no method snapshot) get the generic copy.
 *
 * In ALWAYS_ALLOWED_PREFIXES so the gate redirect can't loop.
 */
export default async function ReactivatePage() {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) redirect("/login");

  const env = await getEnvAsync();
  const [sub, profile, plaidRow] = await Promise.all([
    env.DB_CORE
      .prepare("SELECT status, current_period_ends_at FROM subscriptions WHERE user_id = ? LIMIT 1")
      .bind(user.id)
      .first<{ status: string; current_period_ends_at: string | null }>(),
    env.DB_CORE
      .prepare("SELECT last_active_method FROM profiles WHERE id = ? LIMIT 1")
      .bind(user.id)
      .first<{ last_active_method: string | null }>(),
    env.DB_CORE
      .prepare("SELECT 1 AS hit FROM plaid_items WHERE user_id = ? AND status != 'disconnected' LIMIT 1")
      .bind(user.id)
      .first<{ hit: number }>()
      .catch(() => null),
  ]);

  // Active users have nothing to reactivate — back to the app.
  const now = new Date();
  const stillCovered =
    sub &&
    (sub.status === "active" || sub.status === "trialing" ||
      (sub.status === "cancelled" &&
        sub.current_period_ends_at &&
        new Date(sub.current_period_ends_at) > now));
  if (stillCovered) redirect("/app");

  const method =
    profile?.last_active_method &&
    (BUDGET_METHODS as readonly string[]).includes(profile.last_active_method)
      ? (profile.last_active_method as BudgetMethod)
      : null;
  const methodName = method ? BUDGET_METHOD_INFO[method].name : null;
  const needsPlaidReconnect = !plaidRow;

  return (
    <div className="mx-auto max-w-xl px-4 py-16">
      {/* Amber-card shell matches the sibling "access ended" pages
          (household-coverage-ended, sponsorship-ended) so the three gated
          landing pages read as one family. */}
      <div className="rounded-2xl border border-amber-200 bg-amber-50 dark:border-amber-900/40 dark:bg-amber-950/20 p-8 text-center">
        <Heading level={2}>
          Your subscription has ended
        </Heading>
        <p className="mt-4 text-gray-700 dark:text-ink-50/80">
          {methodName
            ? `Your ${methodName} setup is saved — resubscribe to pick up where you left off.`
            : "Your budget and history are saved — resubscribe to pick up where you left off."}
        </p>
        {needsPlaidReconnect && (
          <p className="mt-2 text-gray-700 dark:text-ink-50/80">
            You&apos;ll need to reconnect your bank accounts when you reactivate.
          </p>
        )}

        <div className="mt-8">
          <h2 className="text-sm font-bold text-brand-black dark:text-ink-50 mb-4">
            Pick a Plan to Reactivate
          </h2>
          <CheckoutButtons />
        </div>

        <p className="mt-6 text-sm font-medium text-gray-600 dark:text-ink-50/65">
          Questions about your account?{" "}
          <Link
            href="/app/settings/billing"
            className="underline-offset-2 hover:underline text-brand-green dark:text-mint font-semibold"
          >
            View billing details
          </Link>
        </p>
      </div>
    </div>
  );
}
