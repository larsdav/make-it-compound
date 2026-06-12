/**
 * POST /api/settings/budget/zero-based/categories — add one zero-based
 * category after setup (Gap 13). Unlike the onboarding clean-replace this
 * inserts a single row (existing mappings untouched) and does NOT enforce the
 * assigned-equals-income invariant — a user mid-adjustment may save an
 * unbalanced budget; the editor shows the difference as an advisory.
 */

import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { getApiUser } from "@/lib/auth/api-user";
import { getEnvAsync } from "@/lib/cf-context";
import { apiError, unauthorized, badRequest, serverError } from "@/lib/api-error";
import { auditAction } from "@/lib/audit";
import { logger } from "@/lib/log";
import { openWriteSession, flushBookmark } from "@/lib/db/server-session";
import { dbGetBudgetSetup } from "@/lib/budget-methods/setup";
import { dbInsertZeroBasedCategory, refreshZeroBasedRollup } from "@/lib/budget-methods/zero-based/setup";
import { requireBudgetOwner } from "@/lib/budget-methods/household";

const log = logger.child({ module: "api.settings.budget.zero-based.categories" });

const bodySchema = z.object({
  name:               z.string().trim().min(1).max(60),
  categoryGroup:      z.string().trim().min(1).max(40),
  monthlyBudgetCents: z.number().int().min(0).max(1_000_000_00),
  sortOrder:          z.number().int().min(0).max(10_000),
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
    const setup = await dbGetBudgetSetup(core, user.id);
    if (!setup || setup.budgetMethod !== "zero_based") {
      return apiError(409, "No zero-based budget to edit", { code: "method_mismatch" });
    }

    const id = await dbInsertZeroBasedCategory(core, user.id, parsed.data);
    const rollup = await refreshZeroBasedRollup(core, user.id);

    void auditAction({
      userId:       user.id,
      action:       "budget_settings.zb_category_added",
      resourceType: "budget_setup",
      resourceId:   id,
      success:      true,
      metadata:     { monthlyBudgetCents: parsed.data.monthlyBudgetCents },
    });
    await flushBookmark(core);
    return NextResponse.json({ saved: true, id, incomeAssignedCents: rollup.incomeAssignedCents });
  } catch (err) {
    log.error("save_failed", { userId: user.id, err });
    return serverError();
  }
}
