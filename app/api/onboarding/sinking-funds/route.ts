/**
 * POST /api/onboarding/sinking-funds — Plan Ahead setup, screen 4.
 *
 * Body: { funds: [{ name, monthlyContributionCents, annualTargetCents }] }
 * Clean-replaces the user's sinking_funds rows in one batch and upserts
 * budget_setup (method_data.sinking_total_cents = Σ monthly contributions).
 */

import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { getApiUser } from "@/lib/auth/api-user";
import { getEnvAsync } from "@/lib/cf-context";
import { unauthorized, badRequest, serverError } from "@/lib/api-error";
import { auditAction } from "@/lib/audit";
import { trackEvent } from "@/lib/analytics/events";
import { logger } from "@/lib/log";
import { openWriteSession, flushBookmark } from "@/lib/db/server-session";
import { dbReplaceSinkingFunds, dbUpsertBudgetSetup } from "@/lib/budget-methods/setup";
import { analyticsSinkingFundName } from "@/lib/budget-methods/defaults";
import { requireBudgetOwner } from "@/lib/budget-methods/household";

const log = logger.child({ module: "api.onboarding.sinking-funds" });

const fundSchema = z.object({
  name:                     z.string().trim().min(1).max(80),
  monthlyContributionCents: z.number().int().min(0).max(100_000_00),
  annualTargetCents:        z.number().int().min(0).max(10_000_000_00),
});
const bodySchema = z.object({
  funds: z.array(fundSchema).max(50),
});

export async function POST(req: NextRequest) {
  const user = await getApiUser();
  if (!user) return unauthorized();
  // Household partners follow the owner's budget and can't modify its setup
  // (Gap 2) — stable code `owner_only`.
  const ownerGuard = await requireBudgetOwner(user.id);
  if (ownerGuard) return ownerGuard;

  let raw: unknown;
  try { raw = await req.json(); } catch { return badRequest("Invalid JSON"); }
  const parsed = bodySchema.safeParse(raw);
  if (!parsed.success) return badRequest("Invalid body", parsed.error.flatten());

  const env  = await getEnvAsync();
  const core = openWriteSession(env.DB_CORE);
  try {
    // Snapshot existing fund names BEFORE the clean-replace so the
    // `sinking_fund.created` events below only fire for genuinely new funds
    // (a re-save of the screen re-submits the whole list).
    const { results: existing } = await core
      .prepare("SELECT name FROM sinking_funds WHERE user_id = ?")
      .bind(user.id)
      .all<{ name: string }>();
    const existingNames = new Set((existing ?? []).map((r) => r.name));

    const sinkingTotalCents = await dbReplaceSinkingFunds(core, user.id, parsed.data.funds);
    await dbUpsertBudgetSetup(core, user.id, {
      budgetMethod: "plan_ahead",
      methodData:   { sinking_total_cents: sinkingTotalCents },
    });
    void auditAction({
      userId:       user.id,
      action:       "budget_setup.sinking_funds.saved",
      resourceType: "budget_setup",
      success:      true,
      metadata:     { count: parsed.data.funds.length, sinkingTotalCents },
    });
    trackEvent(env, "onboarding.step_completed", {
      user_id: user.id, method: "plan_ahead", step: 3, step_name: "sinking_funds",
    });
    for (const fund of parsed.data.funds) {
      if (existingNames.has(fund.name)) continue;
      trackEvent(env, "sinking_fund.created", {
        user_id:                    user.id,
        // Preset names pass through; user-typed names become "custom" (no PII).
        fund_name:                  analyticsSinkingFundName(fund.name),
        monthly_contribution_cents: fund.monthlyContributionCents,
      });
    }
    await flushBookmark(core);
    return NextResponse.json({ saved: parsed.data.funds.length, sinkingTotalCents });
  } catch (err) {
    log.error("save_failed", { userId: user.id, count: parsed.data.funds.length, err });
    return serverError();
  }
}
