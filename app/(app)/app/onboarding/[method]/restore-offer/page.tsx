import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";
import { createClient } from "@/lib/auth/server";
import { getEnvAsync } from "@/lib/cf-context";
import {
  dbGetBudgetSetup,
  parseCustomMethodData,
  parseFiftyThirtyTwentyMethodData,
  parseMethodData,
  parseZeroBasedMethodData,
} from "@/lib/budget-methods/setup";
import { findRestorableSetup, type RestorableSetup } from "@/lib/budget-methods/method-change";
import { BUDGET_METHOD_INFO, METHOD_ONBOARDING_PATH, type BudgetMethod } from "@/lib/budget-methods/types";
import { fmtCentsRound } from "@/lib/format";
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
  const { summaryLine, templateWarning } = await buildSummary(env, user.id, method, restorable);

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
        />
      </div>
    </div>
  );
}

async function buildSummary(
  env: Awaited<ReturnType<typeof getEnvAsync>>,
  userId: string,
  method: BudgetMethod,
  restorable: RestorableSetup,
): Promise<{ summaryLine: string; templateWarning: boolean }> {
  const income = restorable.monthlyIncomeCents;
  const incomePart = income !== null ? ` · Income: ${fmtCentsRound(income)}/month` : "";

  if (method === "plan_ahead") {
    const md = parseMethodData(restorable.methodDataRaw);
    const funds = await env.DB_CORE
      .prepare("SELECT COUNT(*) AS n FROM sinking_funds WHERE user_id = ?")
      .bind(userId)
      .first<{ n: number }>();
    const n = funds?.n ?? 0;
    return {
      summaryLine: `Fixed bills: ${fmtCentsRound(md.fixed_total_cents)}/month · Day-to-day: ${fmtCentsRound(md.daytoday_budget_cents)}/month · ${n} sinking fund${n === 1 ? "" : "s"}`,
      templateWarning: false,
    };
  }
  if (method === "zero_based") {
    const md = parseZeroBasedMethodData(restorable.methodDataRaw);
    return {
      summaryLine: `${md.category_count} categor${md.category_count === 1 ? "y" : "ies"}${incomePart}`,
      templateWarning: false,
    };
  }
  if (method === "fifty_thirty_twenty") {
    const md = parseFiftyThirtyTwentyMethodData(restorable.methodDataRaw);
    return {
      summaryLine: `${md.needs_target_pct}% / ${md.wants_target_pct}% / ${md.savings_target_pct}% split${incomePart}`,
      templateWarning: false,
    };
  }

  // Custom: template name from the client's snapshot; warn when the coach's
  // template has since been deleted or deactivated (the snapshot still works).
  const md = parseCustomMethodData(restorable.methodDataRaw);
  const snapshot = await env.DB_CORE
    .prepare("SELECT template_snapshot FROM custom_method_client_setup WHERE user_id = ? LIMIT 1")
    .bind(userId)
    .first<{ template_snapshot: string | null }>();
  let templateName = "Custom plan";
  try {
    const parsed: unknown = JSON.parse(snapshot?.template_snapshot ?? "null");
    if (parsed && typeof parsed === "object" && typeof (parsed as { name?: unknown }).name === "string") {
      templateName = (parsed as { name: string }).name;
    }
  } catch { /* snapshot unreadable → generic label */ }

  let templateWarning = true;
  if (md.template_id) {
    const live = await env.DB_CORE
      .prepare("SELECT is_active FROM custom_method_templates WHERE id = ? LIMIT 1")
      .bind(md.template_id)
      .first<{ is_active: number }>();
    templateWarning = !live || live.is_active !== 1;
  }
  return {
    summaryLine: `${templateName} · ${md.bucket_count} bucket${md.bucket_count === 1 ? "" : "s"}`,
    templateWarning,
  };
}
