/**
 * /api/budget/targets — category sinking-fund targets (migration 0059).
 *
 *   GET    — every target in the viewer's scope, with progress computed
 *            server-side: "saved so far" = the category's CURRENT-month
 *            rollover carry, the same source as the web budget page's
 *            targets panel (lib/category-targets.ts does the math).
 *   PUT    — create or update the target for a category (one per scope).
 *            Body: { categoryId, targetCents, targetDate?, note? }.
 *   DELETE — remove a category's target. Query: ?categoryId=<uuid>.
 *
 * REST mirror of the `setCategoryTarget` / `removeCategoryTarget` Server
 * Actions (2026-06-12 parity fix) — both call the shared helpers in
 * lib/mutations/category-targets.ts. Household-scoped like the rest of the
 * budget surface (partners can manage targets; they're envelope data, not
 * method-defining writes).
 */

import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { getApiUser } from "@/lib/auth/api-user";
import { getEnvAsync } from "@/lib/cf-context";
import { getHouseholdKey, sharedResourceWhere } from "@/lib/household";
import { unauthorized, badRequest, serverError } from "@/lib/api-error";
import { jsonPrivate } from "@/lib/http-cache";
import { auditAction } from "@/lib/audit";
import { loadCategoryTargets, computeTargetProgress } from "@/lib/category-targets";
import { dbSetCategoryTarget, dbRemoveCategoryTarget } from "@/lib/mutations";
import { openWriteSession, flushBookmark } from "@/lib/db/server-session";
import { logger } from "@/lib/log";
import type { CategoryTargetsResponse } from "@/schemas/api/responses";

const log = logger.child({ module: "api.budget.targets" });

function currentMonthIso(): string {
  const d = new Date();
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}-01`;
}

export async function GET(_req: NextRequest) {
  const user = await getApiUser();
  if (!user) return unauthorized();

  const env = await getEnvAsync();
  try {
    const { householdId } = await getHouseholdKey(user.id, env);
    const scope = sharedResourceWhere(householdId, user.id);

    const [targets, rolloverRes] = await Promise.all([
      loadCategoryTargets(env.DB_CORE, scope.sql, scope.binds),
      env.DB_CORE
        .prepare(
          `SELECT category_id, rollover_cents FROM budgets
           WHERE ${scope.sql} AND month = ?`,
        )
        .bind(...scope.binds, currentMonthIso())
        .all<{ category_id: string; rollover_cents: number | null }>(),
    ]);

    const savedByCat = new Map(
      (rolloverRes.results ?? []).map((r) => [r.category_id, Math.max(0, r.rollover_cents ?? 0)]),
    );

    const now = new Date();
    const body: CategoryTargetsResponse = {
      targets: targets.map((t) => {
        const saved = savedByCat.get(t.categoryId) ?? 0;
        const p = computeTargetProgress(t.targetCents, saved, t.targetDate, now);
        return {
          categoryId:  t.categoryId,
          targetCents: t.targetCents,
          targetDate:  t.targetDate,
          note:        t.note,
          savedCents:            p.savedCents,
          remainingCents:        p.remainingCents,
          pctComplete:           p.pctComplete,
          monthsLeft:            p.monthsLeft,
          suggestedMonthlyCents: p.suggestedMonthlyCents,
          status:                p.status,
        };
      }),
    };
    return jsonPrivate(body);
  } catch (err) {
    log.error("get_failed", { userId: user.id, err });
    return serverError();
  }
}

// Same bounds as the web action's categoryTargetSchema.
const putSchema = z.object({
  categoryId:  z.string().uuid(),
  targetCents: z.number().int().positive().max(100_000_000_00),
  targetDate:  z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
  note:        z.string().max(140).nullable().optional(),
});

export async function PUT(req: NextRequest) {
  const user = await getApiUser();
  if (!user) return unauthorized();

  let raw: unknown;
  try { raw = await req.json(); } catch { return badRequest("Invalid JSON"); }
  const parsed = putSchema.safeParse(raw);
  if (!parsed.success) return badRequest("Invalid body", parsed.error.flatten());

  const env = await getEnvAsync();
  const core = openWriteSession(env.DB_CORE);
  try {
    const { householdId } = await getHouseholdKey(user.id, env);
    await dbSetCategoryTarget(core, user.id, householdId, {
      categoryId:  parsed.data.categoryId,
      targetCents: parsed.data.targetCents,
      targetDate:  parsed.data.targetDate ?? null,
      note:        parsed.data.note ?? null,
    });
  } catch (err) {
    log.error("put_failed", { userId: user.id, categoryId: parsed.data.categoryId, err });
    return serverError();
  }

  void auditAction({
    userId:       user.id,
    action:       "budget.target_set",
    resourceType: "category_target",
    resourceId:   parsed.data.categoryId,
    success:      true,
    metadata:     { target_cents: parsed.data.targetCents, target_date: parsed.data.targetDate ?? null },
  });
  await flushBookmark(core);
  return NextResponse.json({ ok: true });
}

export async function DELETE(req: NextRequest) {
  const user = await getApiUser();
  if (!user) return unauthorized();

  const categoryId = new URL(req.url).searchParams.get("categoryId");
  if (!categoryId || !z.string().uuid().safeParse(categoryId).success) {
    return badRequest("categoryId query param required");
  }

  const env = await getEnvAsync();
  const core = openWriteSession(env.DB_CORE);
  try {
    const { householdId } = await getHouseholdKey(user.id, env);
    await dbRemoveCategoryTarget(core, user.id, householdId, categoryId);
  } catch (err) {
    log.error("delete_failed", { userId: user.id, categoryId, err });
    return serverError();
  }

  void auditAction({
    userId:       user.id,
    action:       "budget.target_removed",
    resourceType: "category_target",
    resourceId:   categoryId,
    success:      true,
  });
  await flushBookmark(core);
  return NextResponse.json({ ok: true });
}
