/**
 * One-line recap of a restorable archived budget_setup row — shared by the
 * web restore-offer interstitial (app/(app)/app/onboarding/[method]/
 * restore-offer/page.tsx) and its REST mirror (GET
 * /api/budget-method/restorable) so the two surfaces never drift.
 */

import type { CompoundEnv } from "@/lib/db/env";
import {
  parseCustomMethodData,
  parseFiftyThirtyTwentyMethodData,
  parseMethodData,
  parsePayYourselfFirstMethodData,
  parseZeroBasedMethodData,
} from "@/lib/budget-methods/setup";
import type { RestorableSetup } from "@/lib/budget-methods/method-change";
import type { BudgetMethod } from "@/lib/budget-methods/types";
import { fmtCentsRound } from "@/lib/format";

export interface RestorableSummary {
  summaryLine: string;
  /** Custom only: the coach's template has since been deleted/deactivated —
   *  the snapshot still works but may look different. */
  templateWarning: boolean;
}

export async function summarizeRestorableSetup(
  env: CompoundEnv,
  userId: string,
  method: BudgetMethod,
  restorable: RestorableSetup,
): Promise<RestorableSummary> {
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
  if (method === "pay_yourself_first") {
    const md = parsePayYourselfFirstMethodData(restorable.methodDataRaw);
    const targetPart = md.savings_target_type === "percentage"
      ? `${md.savings_target_value}% of income (${fmtCentsRound(md.savings_target_cents)}/month)`
      : `${fmtCentsRound(md.savings_target_cents)}/month`;
    return {
      summaryLine: `Savings target: ${targetPart}${incomePart}`,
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
