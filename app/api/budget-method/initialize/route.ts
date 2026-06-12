/**
 * POST /api/budget-method/initialize — existing-user migration entry.
 *
 * Records a method selection made from the /app/welcome-back interstitial
 * (users who predate the budget-method system and have no budget_setup row).
 * Creates the budget_setup row (completed_at NULL) exactly like
 * POST /api/onboarding/method, but audits as `budget_setup.migration_initialized`
 * so migration starts are distinguishable from new-user onboarding, and
 * defensively stamps profiles.setup_prompted_at for callers (mobile) that
 * never rendered the interstitial. Completion later stamps
 * profiles.setup_completed_migration = 1 (the method complete routes).
 *
 * Same gating as the onboarding picker: custom requires a coach with an
 * active template (`method_unavailable`), coach-locked clients are rejected
 * (`method_locked`), and a completed setup can't be re-initialized
 * (`already_complete`).
 */

import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { getApiUser } from "@/lib/auth/api-user";
import { getEnvAsync } from "@/lib/cf-context";
import { apiError, unauthorized, badRequest, serverError } from "@/lib/api-error";
import { auditAction } from "@/lib/audit";
import { track } from "@/lib/analytics/track";
import { trackEvent } from "@/lib/analytics/events";
import { logger } from "@/lib/log";
import { openWriteSession, flushBookmark } from "@/lib/db/server-session";
import { dbUpsertBudgetSetup } from "@/lib/budget-methods/setup";
import { dbMarkSetupPrompted } from "@/lib/budget-methods/migration";
import { resolveClientBudgetMethodDetailed } from "@/lib/budget-methods/resolve";
import { customAvailableForClient } from "@/lib/budget-methods/availability";
import {
  BUDGET_METHODS,
  METHOD_ONBOARDING_PATH,
  IMPLEMENTED_METHODS,
} from "@/lib/budget-methods/types";
import type { BudgetMethodInitializeResponse } from "@/schemas/api/responses";
import { requireBudgetOwner } from "@/lib/budget-methods/household";

const log = logger.child({ module: "api.budget-method.initialize" });

const postSchema = z.object({
  budgetMethod: z.enum(BUDGET_METHODS),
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
  const parsed = postSchema.safeParse(raw);
  if (!parsed.success) return badRequest("Invalid body", parsed.error.flatten());

  const env = await getEnvAsync();
  try {
    const resolved = await resolveClientBudgetMethodDetailed(env, user.id);
    if (parsed.data.budgetMethod === "custom" && !(await customAvailableForClient(env, user.id))) {
      return apiError(400, "The custom method requires a coach with a published framework", { code: "method_unavailable" });
    }
    if (!resolved.allowClientChoice) {
      return apiError(403, "Your coach has chosen your budgeting method", { code: "method_locked" });
    }
    if (resolved.setupComplete) {
      return apiError(409, "Budget setup is already complete", { code: "already_complete" });
    }

    const core = openWriteSession(env.DB_CORE);
    await dbMarkSetupPrompted(core, user.id);
    await dbUpsertBudgetSetup(core, user.id, { budgetMethod: parsed.data.budgetMethod });
    const row = await core
      .prepare(`SELECT id FROM budget_setup WHERE user_id = ? AND archived_at IS NULL LIMIT 1`)
      .bind(user.id)
      .first<{ id: string }>();
    if (!row) {
      log.error("setup_row_missing_after_upsert", { userId: user.id });
      return serverError();
    }

    void auditAction({
      userId:       user.id,
      action:       "budget_setup.migration_initialized",
      resourceType: "budget_setup",
      resourceId:   row.id,
      success:      true,
      metadata:     { method: parsed.data.budgetMethod },
    });
    track(env, "budget_method_migration_initialized", {
      userId:   user.id,
      metadata: { method: parsed.data.budgetMethod },
    });
    trackEvent(env, "onboarding.method_selected", {
      user_id: user.id,
      method:  parsed.data.budgetMethod,
      source:  "migration",
    });
    await flushBookmark(core);

    const redirectTo = (IMPLEMENTED_METHODS as readonly string[]).includes(parsed.data.budgetMethod)
      ? METHOD_ONBOARDING_PATH[parsed.data.budgetMethod as (typeof IMPLEMENTED_METHODS)[number]]
      : "/app";
    const body: BudgetMethodInitializeResponse = { setupId: row.id, redirectTo };
    return NextResponse.json(body);
  } catch (err) {
    log.error("initialize_failed", { userId: user.id, err });
    return serverError();
  }
}
