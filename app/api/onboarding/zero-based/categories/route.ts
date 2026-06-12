/**
 * GET/POST /api/onboarding/zero-based/categories — zero-based setup, screen 3.
 *
 * GET returns what's already saved (resume support) plus the stored income.
 * POST clean-replaces the user's zero_based_categories. The zero-based
 * invariant — every dollar assigned — is enforced server-side: the sum of
 * monthly_budget_cents MUST equal budget_setup.monthly_income_cents, or the
 * save is rejected with the stable code `income_mismatch` (clients branch on
 * it for the "you have $X left to assign" inline error).
 */

import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { getApiUser } from "@/lib/auth/api-user";
import { getEnvAsync } from "@/lib/cf-context";
import { apiError, unauthorized, badRequest, serverError } from "@/lib/api-error";
import { jsonPrivate } from "@/lib/http-cache";
import { auditAction } from "@/lib/audit";
import { trackEvent } from "@/lib/analytics/events";
import { logger } from "@/lib/log";
import { openWriteSession, flushBookmark } from "@/lib/db/server-session";
import { dbGetBudgetSetup, dbUpsertBudgetSetup } from "@/lib/budget-methods/setup";
import { dbListZeroBasedCategories, dbReplaceZeroBasedCategories } from "@/lib/budget-methods/zero-based/setup";
import { analyticsZeroBasedGroup, isCustomZeroBasedCategory } from "@/lib/budget-methods/defaults";
import type { ZeroBasedSetupStateResponse } from "@/schemas/api/responses";
import { requireBudgetOwner } from "@/lib/budget-methods/household";
import { resolveProfileTakeHomeCents } from "@/lib/budget-methods/income";

const log = logger.child({ module: "api.onboarding.zero-based.categories" });

export async function GET() {
  const user = await getApiUser();
  if (!user) return unauthorized();

  try {
    const env = await getEnvAsync();
    const [setup, categories] = await Promise.all([
      dbGetBudgetSetup(env.DB_CORE, user.id),
      dbListZeroBasedCategories(env.DB_CORE, user.id),
    ]);
    // No setup row yet (fresh entry into the flow): prefill the income step
    // from the household-summed profile take-home when set; either way tell
    // the flow when income is profile-synced so the input renders read-only.
    const profileTakeHome = setup ? null : await resolveProfileTakeHomeCents(env.DB_CORE, user.id);
    const body: ZeroBasedSetupStateResponse = {
      monthlyIncomeCents:      setup?.monthlyIncomeCents ?? profileTakeHome,
      incomeSyncedFromProfile: setup ? setup.incomeSource === "profile" : profileTakeHome !== null,
      categories: categories.map((c) => ({
        name:               c.name,
        group:              c.categoryGroup,
        monthlyBudgetCents: c.monthlyBudgetCents,
        sortOrder:          c.sortOrder,
      })),
    };
    return jsonPrivate(body);
  } catch (err) {
    log.error("get_failed", { userId: user.id, err });
    return serverError();
  }
}

const categorySchema = z.object({
  name:               z.string().trim().min(1).max(60),
  group:              z.string().trim().min(1).max(40),
  monthlyBudgetCents: z.number().int().min(0).max(1_000_000_00),
  sortOrder:          z.number().int().min(0).max(10_000),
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
    const setup = await dbGetBudgetSetup(core, user.id);
    if (!setup || setup.monthlyIncomeCents === null) {
      return apiError(409, "Add your monthly income first", { code: "income_missing" });
    }

    // The zero-based invariant: assigned must equal income exactly.
    const assigned = parsed.data.categories.reduce((sum, c) => sum + c.monthlyBudgetCents, 0);
    if (assigned !== setup.monthlyIncomeCents) {
      return apiError(400, "Every dollar of income must be assigned", {
        code:  "income_mismatch",
        extra: { assignedCents: assigned, incomeCents: setup.monthlyIncomeCents },
      });
    }

    // Snapshot existing names BEFORE the clean-replace so the
    // `zero_based.category_added` events below only fire for new categories
    // (a re-save of the screen re-submits the whole list).
    const existingKeys = new Set(
      (await dbListZeroBasedCategories(core, user.id)).map((c) => `${c.categoryGroup}:${c.name}`),
    );

    await dbReplaceZeroBasedCategories(
      core,
      user.id,
      parsed.data.categories.map((c) => ({
        name:               c.name,
        categoryGroup:      c.group,
        monthlyBudgetCents: c.monthlyBudgetCents,
        sortOrder:          c.sortOrder,
      })),
    );
    await dbUpsertBudgetSetup(core, user.id, {
      budgetMethod: "zero_based",
      methodData: {
        category_count:        parsed.data.categories.length,
        income_assigned_cents: assigned,
      },
    });

    void auditAction({
      userId:       user.id,
      action:       "budget_setup.zero_based_categories.saved",
      resourceType: "budget_setup",
      success:      true,
      metadata:     { count: parsed.data.categories.length, assignedCents: assigned },
    });
    trackEvent(env, "onboarding.step_completed", {
      user_id: user.id, method: "zero_based", step: 2, step_name: "categories",
    });
    for (const c of parsed.data.categories) {
      if (existingKeys.has(`${c.group}:${c.name}`)) continue;
      trackEvent(env, "zero_based.category_added", {
        user_id:        user.id,
        // Preset group names pass through; user-typed groups become "custom".
        category_group: analyticsZeroBasedGroup(c.group),
        is_custom:      isCustomZeroBasedCategory(c.group, c.name),
      });
    }
    await flushBookmark(core);
    return NextResponse.json({ saved: true });
  } catch (err) {
    log.error("save_failed", { userId: user.id, err });
    return serverError();
  }
}
