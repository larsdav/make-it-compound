/**
 * POST /api/onboarding/fifty-thirty-twenty/percentages — 50/30/20 setup,
 * screen 3.
 *
 * Body: { needsPct, wantsPct, savingsPct } — INTEGER percentages that MUST
 * sum to exactly 100 (the client normalizes slider rounding before
 * submitting; a non-100 sum is rejected with the stable code
 * `percentages_invalid`). Stored in method_data; dollar targets are derived
 * from income at read time, never persisted.
 */

import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { getApiUser } from "@/lib/auth/api-user";
import { getEnvAsync } from "@/lib/cf-context";
import { apiError, unauthorized, badRequest, serverError } from "@/lib/api-error";
import { auditAction } from "@/lib/audit";
import { trackEvent } from "@/lib/analytics/events";
import { logger } from "@/lib/log";
import { openWriteSession, flushBookmark } from "@/lib/db/server-session";
import { dbUpsertBudgetSetup } from "@/lib/budget-methods/setup";
import { requireBudgetOwner } from "@/lib/budget-methods/household";

const log = logger.child({ module: "api.onboarding.fifty-thirty-twenty.percentages" });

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
      action:       "budget_setup.fifty_thirty_twenty_percentages.saved",
      resourceType: "budget_setup",
      success:      true,
      metadata:     { needsPct, wantsPct, savingsPct },
    });
    trackEvent(env, "onboarding.step_completed", {
      user_id: user.id, method: "fifty_thirty_twenty", step: 2, step_name: "percentages",
    });
    // The UI exposes sliders, not named presets — derive: the exact 50/30/20
    // split is 'classic', anything else 'custom' (named presets are reserved
    // in the event schema for when the UI grows them).
    trackEvent(env, "fifty_thirty_twenty.preset_selected", {
      user_id: user.id,
      preset:  needsPct === 50 && wantsPct === 30 && savingsPct === 20 ? "classic" : "custom",
    });
    await flushBookmark(core);
    return NextResponse.json({ saved: true });
  } catch (err) {
    log.error("save_failed", { userId: user.id, err });
    return serverError();
  }
}
