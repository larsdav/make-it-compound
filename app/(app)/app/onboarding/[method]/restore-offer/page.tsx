import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";
import { createClient } from "@/lib/auth/server";
import { getEnvAsync } from "@/lib/cf-context";
import { dbGetBudgetSetup } from "@/lib/budget-methods/setup";
import { findRestorableSetup } from "@/lib/budget-methods/method-change";
import { summarizeRestorableSetup } from "@/lib/budget-methods/restore-summary";
import { BUDGET_METHOD_INFO, METHOD_ONBOARDING_PATH, type BudgetMethod } from "@/lib/budget-methods/types";
import RestoreOfferActions from "./RestoreOfferActions";

export const metadata: Metadata = {
  title: "Restore Your Previous Setup",
  robots: { index: false, follow: false },
};

/** URL slug → method (the dynamic segment carries the onboarding-path slug). */
const SLUG_TO_METHOD: Record<string, BudgetMethod> = {
  "plan-ahead":          "plan_ahead",
  "zero-based":          "zero_based",
  "fifty-thirty-twenty": "fifty_thirty_twenty",
  "custom":              "custom",
  "pay-yourself-first":  "pay_yourself_first",
};

/**
 * /app/onboarding/[method]/restore-offer — the full-screen interstitial shown
 * after a method change when the client has previously COMPLETED a setup on
 * the method they're switching (back) to. Two paths: "Restore my previous
 * setup" (un-archive — skips onboarding entirely) or "Start fresh" (normal
 * onboarding flow). No restorable setup → straight to onboarding.
 */
export default async function RestoreOfferPage(ctx: { params: Promise<{ method: string }> }) {
  const { method: slug } = await ctx.params;
  const method = SLUG_TO_METHOD[slug];
  if (!method) notFound();

  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) redirect("/login");

  const env = await getEnvAsync();
  const onboardingPath = METHOD_ONBOARDING_PATH[method];
  const [setup, restorable] = await Promise.all([
    dbGetBudgetSetup(env.DB_CORE, user.id),
    findRestorableSetup(env.DB_CORE, user.id, method),
  ]);

  // The offer only makes sense mid-change: active setup on this method,
  // not yet completed, with a restorable archived predecessor.
  if (setup?.completedAt) redirect("/app");
  if (!setup || setup.budgetMethod !== method) redirect("/app/onboarding/method");
  if (!restorable) redirect(onboardingPath);

  const methodName = BUDGET_METHOD_INFO[method].name;
  const { summaryLine, templateWarning } = await summarizeRestorableSetup(env, user.id, method, restorable);

  const lastUsed = new Date(restorable.archivedAt).toLocaleDateString("en-US", {
    month: "long", day: "numeric", year: "numeric", timeZone: "UTC",
  });

  return (
    <div className="min-h-screen bg-brand-cream dark:bg-ink-900 flex items-start justify-center px-4 py-12">
      <div className="w-full max-w-xl bg-white dark:bg-ink-800 rounded-2xl border border-stone-200/70 dark:border-white/8 shadow-sm p-8">
        <h1 className="text-2xl font-bold text-brand-black dark:text-ink-50 mb-2">
          Welcome back to {methodName}
        </h1>
        <p className="text-sm text-gray-500 dark:text-ink-50/65 leading-relaxed mb-6">
          You&apos;ve used this before. Your previous setup was archived when you switched
          methods — we can bring it back exactly as you left it, or you can start fresh.
        </p>

        <div className="rounded-xl border border-stone-200/70 dark:border-white/8 p-5 mb-4">
          <p className="text-xs font-semibold text-gray-500 uppercase tracking-wider mb-2">
            Your previous setup
          </p>
          <p className="text-sm font-bold text-brand-black dark:text-ink-50">{summaryLine}</p>
          <p className="text-xs text-gray-400 mt-1">Last used {lastUsed}</p>
        </div>

        {templateWarning && (
          <div className="rounded-xl bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-900/40 px-4 py-3 mb-4">
            <p className="text-sm text-amber-800 dark:text-amber-200 leading-relaxed">
              Your previous setup used a custom template from your coach that may have
              changed. Your buckets and data are intact, but the template may look
              different.
            </p>
          </div>
        )}

        <RestoreOfferActions
          archivedSetupId={restorable.id}
          startFreshHref={onboardingPath}
          methodName={methodName}
        />
      </div>
    </div>
  );
}

