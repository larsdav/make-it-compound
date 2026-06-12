import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/auth/server";
import { getEnvAsync } from "@/lib/cf-context";
import { dbGetBudgetSetup } from "@/lib/budget-methods/setup";
import { resolveClientBudgetMethodDetailed } from "@/lib/budget-methods/resolve";
import { getBudgetView } from "@/lib/budget-methods/household";
import { customAvailabilityForClient } from "@/lib/budget-methods/availability";
import { BUDGET_METHODS, BUDGET_METHOD_INFO } from "@/lib/budget-methods/types";
import BudgetMethodChanger from "./BudgetMethodChanger";

export const metadata: Metadata = {
  title: "Budget Method",
  robots: { index: false, follow: false },
};

/**
 * /app/settings/budget-method — the consumer's own budget-method card
 * (Sprint 5): which method they're on, when setup completed, and the
 * self-serve "Change method" flow. When the client's coach manages the
 * method (allow_client_choice OFF) the change UI is replaced by a
 * "bring it up in your next session" message — no button, no ticket.
 */
export default async function BudgetMethodSettingsPage() {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) redirect("/login");

  const env = await getEnvAsync();
  // Household partner view (Gap 2): the card shows the BUDGET OWNER's
  // method; partners can't change it (the owner does, from their account).
  const view = await getBudgetView(env, user.id);
  const [resolved, setup, connection, customAvailable] = await Promise.all([
    resolveClientBudgetMethodDetailed(env, user.id),
    dbGetBudgetSetup(env.DB_CORE, view.budgetOwnerId),
    env.DB_CORE
      .prepare(
        `SELECT p.full_name FROM coach_connections cc
         LEFT JOIN profiles p ON p.id = cc.coach_id
         WHERE cc.customer_id = ? AND cc.status = 'active' LIMIT 1`,
      )
      .bind(view.budgetOwnerId)
      .first<{ full_name: string | null }>(),
    customAvailabilityForClient(env, user.id),
  ]);

  const currentMethod = setup?.budgetMethod ?? resolved.method;
  const coachName = connection?.full_name ?? null;
  const coachManaged = !resolved.allowClientChoice;

  const otherMethods = BUDGET_METHODS
    .filter((m) => m !== currentMethod)
    .map((m) => ({
      method:      m,
      name:        BUDGET_METHOD_INFO[m].name,
      description: BUDGET_METHOD_INFO[m].description,
      goodFor:     BUDGET_METHOD_INFO[m].goodFor,
      available:         m === "custom" ? customAvailable.available : true,
      unavailableReason: m === "custom" ? customAvailable.reason : null,
    }));

  return (
    <div className="max-w-2xl mx-auto px-4 sm:px-6 lg:px-4 py-8 space-y-6">
      <div>
        <p className="text-xs font-bold text-brand-gold uppercase tracking-widest mb-1">Settings</p>
        <h1 className="text-2xl font-bold text-brand-black dark:text-ink-50">Budget Method</h1>
      </div>

      <div className="bg-white dark:bg-ink-800 rounded-2xl border border-stone-200/70 dark:border-white/8 shadow-sm p-6">
        {currentMethod ? (
          <>
            <p className="text-xs font-semibold text-gray-500 uppercase tracking-wider mb-2">Current Method</p>
            <p className="text-lg font-bold text-brand-black dark:text-ink-50">
              {BUDGET_METHOD_INFO[currentMethod].name}
            </p>
            <p className="text-sm text-gray-500 dark:text-ink-50/65 leading-relaxed mt-1">
              {BUDGET_METHOD_INFO[currentMethod].description}
            </p>
            {setup?.completedAt ? (
              <p className="text-xs text-gray-400 mt-2">
                Setup completed{" "}
                {new Date(setup.completedAt).toLocaleDateString("en-US", {
                  month: "long", day: "numeric", year: "numeric", timeZone: "UTC",
                })}
              </p>
            ) : (
              <p className="text-xs text-amber-700 dark:text-brand-gold-light mt-2 font-semibold">
                Setup in progress
              </p>
            )}

            <div className="mt-5 pt-5 border-t border-stone-100 dark:border-white/8">
              {view.isPartnerView ? (
                <p className="text-sm text-gray-500 dark:text-ink-50/65 leading-relaxed">
                  This is your household&apos;s shared budget
                  {view.ownerName ? `, managed by ${view.ownerName}` : ""}. Only the
                  household owner can change the budget method.
                </p>
              ) : coachManaged ? (
                <p className="text-sm text-gray-500 dark:text-ink-50/65 leading-relaxed">
                  {coachName ? `${coachName} manages` : "Your coach manages"} your budget
                  method. If you&apos;d like to try a different approach, bring it up in
                  your next session.
                </p>
              ) : (
                <BudgetMethodChanger
                  currentMethodName={BUDGET_METHOD_INFO[currentMethod].name}
                  methods={otherMethods}
                />
              )}
            </div>
          </>
        ) : (
          <>
            <p className="text-sm text-gray-500 dark:text-ink-50/65 leading-relaxed">
              You haven&apos;t chosen a budget method yet. Pick one to start your setup.
            </p>
            <a
              href="/app/onboarding/method"
              className="inline-block mt-4 text-sm font-semibold text-brand-green dark:text-emerald-400 hover:underline"
            >
              Choose a method →
            </a>
          </>
        )}
      </div>
    </div>
  );
}
