/**
 * GET/POST /api/onboarding/fifty-thirty-twenty/categories — 50/30/20 setup,
 * screen 4.
 *
 * GET returns what's already saved (resume support) plus the stored income
 * and percentages. POST clean-replaces the user's example categories per
 * bucket — these seed the AI bucket mapper and act as optional sub-category
 * labels; they carry no dollar amounts (targets are the percentages).
 */

import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { getApiUser } from "@/lib/auth/api-user";
import { getEnvAsync } from "@/lib/cf-context";
import { unauthorized, badRequest, serverError } from "@/lib/api-error";
import { jsonPrivate } from "@/lib/http-cache";
import { auditAction } from "@/lib/audit";
import { trackEvent } from "@/lib/analytics/events";
import { logger } from "@/lib/log";
import { openWriteSession, flushBookmark } from "@/lib/db/server-session";
import { dbGetBudgetSetup, dbUpsertBudgetSetup } from "@/lib/budget-methods/setup";
import {
  dbListFiftyThirtyTwentyCategories,
  dbReplaceFiftyThirtyTwentyCategories,
} from "@/lib/budget-methods/fifty-thirty-twenty/setup";
import type { FiftyThirtyTwentySetupStateResponse } from "@/schemas/api/responses";
import { requireBudgetOwner } from "@/lib/budget-methods/household";
import { resolveProfileTakeHomeCents } from "@/lib/budget-methods/income";

const log = logger.child({ module: "api.onboarding.fifty-thirty-twenty.categories" });

export async function GET() {
  const user = await getApiUser();
  if (!user) return unauthorized();

  try {
    const env = await getEnvAsync();
    const [setup, categories] = await Promise.all([
      dbGetBudgetSetup(env.DB_CORE, user.id),
      dbListFiftyThirtyTwentyCategories(env.DB_CORE, user.id),
    ]);
    const md = setup?.fiftyThirtyTwentyData ?? { needs_target_pct: 50, wants_target_pct: 30, savings_target_pct: 20 };
    // No setup row yet (fresh entry into the flow): prefill the income step
    // from the household-summed profile take-home when set; either way tell
    // the flow when income is profile-synced so the input renders read-only.
    const profileTakeHome = setup ? null : await resolveProfileTakeHomeCents(env.DB_CORE, user.id);
    const body: FiftyThirtyTwentySetupStateResponse = {
      monthlyIncomeCents:      setup?.monthlyIncomeCents ?? profileTakeHome,
      incomeSyncedFromProfile: setup ? setup.incomeSource === "profile" : profileTakeHome !== null,
      needsTargetPct:     md.needs_target_pct,
      wantsTargetPct:     md.wants_target_pct,
      savingsTargetPct:   md.savings_target_pct,
      categories: categories.map((c) => ({
        bucket:    c.bucket,
        name:      c.name,
        sortOrder: c.sortOrder,
      })),
    };
    return jsonPrivate(body);
  } catch (err) {
    log.error("get_failed", { userId: user.id, err });
    return serverError();
  }
}

const categorySchema = z.object({
  bucket:    z.enum(["needs", "wants", "savings"]),
  name:      z.string().trim().min(1).max(60),
  sortOrder: z.number().int().min(0).max(10_000),
});

const bodySchema = z.object({
  categories: z.array(categorySchema).min(1).max(100),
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
    await dbReplaceFiftyThirtyTwentyCategories(
      core,
      user.id,
      parsed.data.categories.map((c) => ({
        bucket:    c.bucket,
        name:      c.name,
        sortOrder: c.sortOrder,
      })),
    );
    // Keep the setup row pointed at this method even if the user landed here
    // before saving income (resume-friendly, same as the zero-based save).
    await dbUpsertBudgetSetup(core, user.id, { budgetMethod: "fifty_thirty_twenty" });

    void auditAction({
      userId:       user.id,
      action:       "budget_setup.fifty_thirty_twenty_categories.saved",
      resourceType: "budget_setup",
      success:      true,
      metadata:     { count: parsed.data.categories.length },
    });
    trackEvent(env, "onboarding.step_completed", {
      user_id: user.id, method: "fifty_thirty_twenty", step: 3, step_name: "categories",
    });
    await flushBookmark(core);
    return NextResponse.json({ saved: true });
  } catch (err) {
    log.error("save_failed", { userId: user.id, err });
    return serverError();
  }
}
