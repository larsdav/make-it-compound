import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/auth/server";
import { getEnvAsync } from "@/lib/cf-context";
import { dbGetBudgetSetup } from "@/lib/budget-methods/setup";
import { resolveClientBudgetMethodDetailed } from "@/lib/budget-methods/resolve";
import { getBudgetView } from "@/lib/budget-methods/household";
import { customAvailabilityForClient } from "@/lib/budget-methods/availability";
import { BUDGET_METHODS, BUDGET_METHOD_INFO } from "@/lib/budget-methods/types";
import Heading from "@/components/ui/Heading";
import CoachManagedMethod from "@/components/errors/CoachManagedMethod";
import MethodNotSetError from "@/components/errors/MethodNotSetError";
import BudgetMethodChanger from "./BudgetMethodChanger";
import Card from "@/components/ui/Card";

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

  // Gap 7 hardening: tolerate an unsupported stored method (data-integrity
  // case the dashboard logs) — treat it as a fully-changeable current method
  // with a fallback display name so this page stays the repair path.
  const rawMethod = setup?.budgetMethod ?? resolved.method;
  const methodSupported = !!rawMethod && (BUDGET_METHODS as readonly string[]).includes(rawMethod);
  const currentMethod = methodSupported ? rawMethod : null;
  const hasSetup = !!rawMethod;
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
        <Link
          href="/app/settings"
          className="inline-flex items-center gap-1 text-sm text-gray-500 dark:text-ink-50/60 hover:text-brand-black dark:hover:text-ink-50 mb-3 transition-colors"
        >
          <span aria-hidden="true">←</span>
          All settings
        </Link>
        <p className="text-xs font-bold text-brand-gold uppercase tracking-widest mb-1">Settings</p>
        <Heading level={2}>Budget Method</Heading>
      </div>

      {!hasSetup ? (
        <MethodNotSetError reason={view.isPartnerView ? "partner_view" : "no_method"} />
      ) : (
      <Card bordered className="p-6">
          <>
            <p className="text-xs font-semibold text-gray-500 uppercase tracking-wider mb-2">Current Method</p>
            <p className="text-lg font-bold text-brand-black dark:text-ink-50">
              {currentMethod ? BUDGET_METHOD_INFO[currentMethod].name : "Needs to be reset"}
            </p>
            <p className="text-sm text-gray-500 dark:text-ink-50/65 leading-relaxed mt-1">
              {currentMethod
                ? BUDGET_METHOD_INFO[currentMethod].description
                : "Your current setup is out of date — pick a method below to continue. Your transactions and accounts are unaffected."}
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
                <CoachManagedMethod coachName={coachName} reason="settings" />
              ) : (
                <BudgetMethodChanger
                  currentMethodName={currentMethod ? BUDGET_METHOD_INFO[currentMethod].name : "your current setup"}
                  methods={otherMethods}
                />
              )}
            </div>
          </>
      </Card>
      )}
    </div>
  );
}
