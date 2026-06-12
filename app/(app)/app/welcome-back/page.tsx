import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/auth/server";
import { getEnvAsync } from "@/lib/cf-context";
import { resolveClientBudgetMethodDetailed } from "@/lib/budget-methods/resolve";
import { customAvailabilityForClient } from "@/lib/budget-methods/availability";
import { dbMarkSetupPrompted } from "@/lib/budget-methods/migration";
import { auditAction } from "@/lib/audit";
import { trackEvent } from "@/lib/analytics/events";
import {
  BUDGET_METHODS,
  BUDGET_METHOD_INFO,
  METHOD_ONBOARDING_PATH,
  IMPLEMENTED_METHODS,
} from "@/lib/budget-methods/types";
import MethodPicker from "../onboarding/method/MethodPicker";

export const metadata: Metadata = {
  title: "Welcome Back",
  robots: { index: false, follow: false },
};

/**
 * /app/welcome-back — one-time interstitial for users who predate the
 * budget-method system (no budget_setup row). NOT the full onboarding flow:
 * their accounts and history are already set up, so this is a single
 * "pick your method and go" screen. The dashboard guard sends never-prompted
 * users here once (profiles.setup_prompted_at, stamped on first render);
 * afterwards the standard method picker takes over.
 *
 * Selection posts to /api/budget-method/initialize (audited separately from
 * new-user onboarding so migration completions are distinguishable), then
 * continues into the method's own flow — which already skips the
 * connect-accounts screen whenever a non-disconnected Plaid item exists.
 */
export default async function WelcomeBackPage() {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) redirect("/login");

  const env = await getEnvAsync();
  const profile = await env.DB_CORE
    .prepare("SELECT role FROM profiles WHERE id = ? LIMIT 1")
    .bind(user.id)
    .first<{ role: string | null }>();
  if (profile?.role === "coach" || profile?.role === "admin") redirect("/coach");

  const resolved = await resolveClientBudgetMethodDetailed(env, user.id);
  if (resolved.setupComplete) redirect("/app");

  // A setup row already in progress resumes its flow — this screen is only
  // for the no-row state.
  if (resolved.source === "own_setup" && resolved.method) {
    const path = (IMPLEMENTED_METHODS as readonly string[]).includes(resolved.method)
      ? METHOD_ONBOARDING_PATH[resolved.method as (typeof IMPLEMENTED_METHODS)[number]]
      : "/app/onboarding/method";
    redirect(path);
  }

  // Stamp the one-time prompt (idempotent — only the first render writes).
  const firstPrompt = await dbMarkSetupPrompted(env.DB_CORE, user.id);
  if (firstPrompt) {
    void auditAction({
      userId:       user.id,
      action:       "budget_setup.migration_prompted",
      resourceType: "profile",
      resourceId:   user.id,
      success:      true,
    });
    trackEvent(env, "migration.interstitial_shown", { user_id: user.id });
  }
  // The interstitial IS the migration path's method picker — every render
  // (not just the stamping one) is a picker view.
  trackEvent(env, "onboarding.method_picker_viewed", {
    user_id: user.id,
    source:  "migration",
  });

  // A coach-locked method skips the picker — straight into that flow.
  if (resolved.method) {
    const path = (IMPLEMENTED_METHODS as readonly string[]).includes(resolved.method)
      ? METHOD_ONBOARDING_PATH[resolved.method as (typeof IMPLEMENTED_METHODS)[number]]
      : "/app/onboarding/method";
    redirect(path);
  }

  const customForClient = await customAvailabilityForClient(env, user.id);
  const methods = BUDGET_METHODS.map((method) => ({
    method,
    name:        BUDGET_METHOD_INFO[method].name,
    description: BUDGET_METHOD_INFO[method].description,
    goodFor:     BUDGET_METHOD_INFO[method].goodFor,
    available:         method === "custom" ? customForClient.available : true,
    unavailableReason: method === "custom" ? customForClient.reason : null,
  }));

  return (
    <div className="min-h-screen bg-brand-cream dark:bg-ink-900 flex items-start justify-center px-4 py-12">
      <MethodPicker
        methods={methods}
        coachRecommended={resolved.allowClientChoice ? resolved.coachDefault : null}
        endpoint="/api/budget-method/initialize"
        heading="Welcome back — one quick step"
        subheading="We added budget methods to Compound. Pick the one that fits how you want to manage money and we'll get your dashboard ready."
        footnote="Your transaction history and connected accounts are already set up. Picking a method just tells Compound how to organize your money — it takes about 2 minutes."
      />
    </div>
  );
}
