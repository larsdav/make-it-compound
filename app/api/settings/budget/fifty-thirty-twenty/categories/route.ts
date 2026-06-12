/**
 * POST /api/settings/budget/fifty-thirty-twenty/categories — post-setup edit
 * of the 50/30/20 example-category list (Gap 13): move categories between
 * buckets, remove them, add custom ones. Clean replace, same data layer as
 * onboarding. Bucket changes apply to NEW transactions only — existing
 * fifty_thirty_twenty_mappings carry their own bucket and are never remapped
 * retroactively (category_id is ON DELETE SET NULL, so removals never
 * un-bucket past spending).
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
import { dbReplaceFiftyThirtyTwentyCategories } from "@/lib/budget-methods/fifty-thirty-twenty/setup";
import { requireBudgetOwner } from "@/lib/budget-methods/household";

const log = logger.child({ module: "api.settings.budget.fifty-thirty-twenty.categories" });

const categorySchema = z.object({
  bucket:    z.enum(["needs", "wants", "savings"]),
  name:      z.string().trim().min(1).max(60),
  sortOrder: z.number().int().min(0).max(10_000),
});

const bodySchema = z.object({
  categories: z.array(categorySchema).max(100),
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
    if (!setup || setup.budgetMethod !== "fifty_thirty_twenty") {
      return apiError(409, "No 50/30/20 budget to edit", { code: "method_mismatch" });
    }

    await dbReplaceFiftyThirtyTwentyCategories(
      core,
      user.id,
      parsed.data.categories.map((c) => ({
        bucket:    c.bucket,
        name:      c.name,
        sortOrder: c.sortOrder,
      })),
    );
    void auditAction({
      userId:       user.id,
      action:       "budget_settings.categories_updated",
      resourceType: "budget_setup",
      success:      true,
      metadata:     { count: parsed.data.categories.length },
    });
    await flushBookmark(core);
    return NextResponse.json({ saved: true });
  } catch (err) {
    log.error("save_failed", { userId: user.id, err });
    return serverError();
  }
}
