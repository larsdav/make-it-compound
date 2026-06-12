/**
 * POST /api/settings/budget/fifty-thirty-twenty/percentages — post-setup edit
 * of the 50/30/20 split (Gap 13). INTEGER percentages summing to exactly 100
 * (stable code `percentages_invalid`); dollar targets stay derived from
 * income at read time, so past months' summaries are untouched — the new
 * split simply applies going forward.
 */

import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { getApiUser } from "@/lib/auth/api-user";
import { getEnvAsync } from "@/lib/cf-context";
import { apiError, unauthorized, badRequest, serverError } from "@/lib/api-error";
import { auditAction } from "@/lib/audit";
import { logger } from "@/lib/log";
import { openWriteSession, flushBookmark } from "@/lib/db/server-session";
import { dbGetBudgetSetup, dbUpsertBudgetSetup } from "@/lib/budget-methods/setup";
import { requireBudgetOwner } from "@/lib/budget-methods/household";

const log = logger.child({ module: "api.settings.budget.fifty-thirty-twenty.percentages" });

const pct = z.number().int().min(0).max(100);
const bodySchema = z.object({
  needsPct:   pct,
  wantsPct:   pct,
  savingsPct: pct,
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

  const { needsPct, wantsPct, savingsPct } = parsed.data;
  if (needsPct + wantsPct + savingsPct !== 100) {
    return apiError(400, "Percentages must add up to exactly 100", {
      code:  "percentages_invalid",
      extra: { sum: needsPct + wantsPct + savingsPct },
    });
  }

  const env  = await getEnvAsync();
  const core = openWriteSession(env.DB_CORE);
  try {
    const setup = await dbGetBudgetSetup(core, user.id);
    if (!setup || setup.budgetMethod !== "fifty_thirty_twenty") {
      return apiError(409, "No 50/30/20 budget to edit", { code: "method_mismatch" });
    }

    await dbUpsertBudgetSetup(core, user.id, {
      budgetMethod: "fifty_thirty_twenty",
      methodData: {
        needs_target_pct:   needsPct,
        wants_target_pct:   wantsPct,
        savings_target_pct: savingsPct,
      },
    });
    void auditAction({
      userId:       user.id,
      action:       "budget_settings.percentages_updated",
      resourceType: "budget_setup",
      success:      true,
      metadata:     { needsPct, wantsPct, savingsPct },
    });
    await flushBookmark(core);
    return NextResponse.json({ saved: true });
  } catch (err) {
    log.error("save_failed", { userId: user.id, err });
    return serverError();
  }
}
