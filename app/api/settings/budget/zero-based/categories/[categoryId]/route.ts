/**
 * PATCH/DELETE /api/settings/budget/zero-based/categories/[categoryId] —
 * post-setup zero-based category edit + soft delete (Gap 13).
 *
 * PATCH: partial update (name / categoryGroup / monthlyBudgetCents /
 * sortOrder) — auto-saved field edits from the editor.
 *
 * DELETE: soft delete (migration 0094) with the orphan-handling flow:
 *   • No transactions mapped THIS month → deletes immediately (past-month
 *     mappings are historical data and don't gate deletion).
 *   • Mapped this month and the body carries no decision → 409 with stable
 *     code `transactions_mapped` and the count, so the client renders the
 *     inline "what should happen to them?" confirmation.
 *   • { reassignTo: <categoryId> } → re-points this month's mappings, then
 *     deletes (codes: `same_category` when target = self, `not_found` when
 *     the target isn't an active category).
 *   • { orphan: true } → deletes and leaves the mappings in place; the spend
 *     aggregation now reads those transactions as unmapped, so the dashboard
 *     surfaces them for recategorization.
 */

import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { getApiUser } from "@/lib/auth/api-user";
import { getEnvAsync } from "@/lib/cf-context";
import { apiError, unauthorized, badRequest, notFound, serverError } from "@/lib/api-error";
import { auditAction } from "@/lib/audit";
import { logger } from "@/lib/log";
import { openWriteSession, flushBookmark } from "@/lib/db/server-session";
import { dbGetBudgetSetup } from "@/lib/budget-methods/setup";
import {
  dbListZeroBasedCategories,
  dbRemapMappings,
  dbSoftDeleteZeroBasedCategory,
  dbUpdateZeroBasedCategory,
  listCurrentMonthMappedTxnIds,
  refreshZeroBasedRollup,
} from "@/lib/budget-methods/zero-based/setup";
import { handleBucketRemap, dbDeactivateBucketLink } from "@/lib/budget-methods/target-links";
import { requireBudgetOwner } from "@/lib/budget-methods/household";
import type { ZeroBasedCategoryDeleteResponse } from "@/schemas/api/responses";

const log = logger.child({ module: "api.settings.budget.zero-based.category" });

const paramsSchema = z.object({ categoryId: z.string().uuid() });

const patchSchema = z.object({
  name:               z.string().trim().min(1).max(60).optional(),
  categoryGroup:      z.string().trim().min(1).max(40).optional(),
  monthlyBudgetCents: z.number().int().min(0).max(1_000_000_00).optional(),
  sortOrder:          z.number().int().min(0).max(10_000).optional(),
}).refine((p) => Object.values(p).some((v) => v !== undefined), {
  message: "At least one field is required",
});

export async function PATCH(
  req: NextRequest,
  ctx: { params: Promise<{ categoryId: string }> },
) {
  const user = await getApiUser();
  if (!user) return unauthorized();
  const ownerGuard = await requireBudgetOwner(user.id);
  if (ownerGuard) return ownerGuard;

  const params = paramsSchema.safeParse(await ctx.params);
  if (!params.success) return badRequest("Invalid category id");

  let raw: unknown;
  try { raw = await req.json(); } catch { return badRequest("Invalid JSON"); }
  const parsed = patchSchema.safeParse(raw);
  if (!parsed.success) return badRequest("Invalid body", parsed.error.flatten());

  const env  = await getEnvAsync();
  const core = openWriteSession(env.DB_CORE);
  try {
    const setup = await dbGetBudgetSetup(core, user.id);
    if (!setup || setup.budgetMethod !== "zero_based") {
      return apiError(409, "No zero-based budget to edit", { code: "method_mismatch" });
    }

    const updated = await dbUpdateZeroBasedCategory(core, user.id, params.data.categoryId, parsed.data);
    if (!updated) return notFound("Category not found");
    const rollup = await refreshZeroBasedRollup(core, user.id);

    void auditAction({
      userId:       user.id,
      action:       "budget_settings.zb_category_updated",
      resourceType: "budget_setup",
      resourceId:   params.data.categoryId,
      success:      true,
      metadata:     { fields: Object.keys(parsed.data) },
    });
    await flushBookmark(core);
    return NextResponse.json({ saved: true, incomeAssignedCents: rollup.incomeAssignedCents });
  } catch (err) {
    log.error("patch_failed", { userId: user.id, err });
    return serverError();
  }
}

const deleteSchema = z.object({
  reassignTo: z.string().uuid().optional(),
  orphan:     z.boolean().optional(),
});

export async function DELETE(
  req: NextRequest,
  ctx: { params: Promise<{ categoryId: string }> },
) {
  const user = await getApiUser();
  if (!user) return unauthorized();
  const ownerGuard = await requireBudgetOwner(user.id);
  if (ownerGuard) return ownerGuard;

  const params = paramsSchema.safeParse(await ctx.params);
  if (!params.success) return badRequest("Invalid category id");
  const categoryId = params.data.categoryId;

  // DELETE bodies are optional — absent body = no decision yet.
  let raw: unknown = {};
  try { raw = await req.json(); } catch { /* empty body is fine */ }
  const parsed = deleteSchema.safeParse(raw ?? {});
  if (!parsed.success) return badRequest("Invalid body", parsed.error.flatten());

  const env  = await getEnvAsync();
  const core = openWriteSession(env.DB_CORE);
  try {
    const setup = await dbGetBudgetSetup(core, user.id);
    if (!setup || setup.budgetMethod !== "zero_based") {
      return apiError(409, "No zero-based budget to edit", { code: "method_mismatch" });
    }
    const categories = await dbListZeroBasedCategories(core, user.id);
    if (!categories.some((c) => c.id === categoryId)) return notFound("Category not found");

    const now = new Date();
    const monthStart = `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, "0")}-01`;
    const mappedTxnIds = await listCurrentMonthMappedTxnIds(env, user.id, categoryId, monthStart);

    let remapped = 0;
    let orphaned = 0;
    let action: "budget_settings.zb_category_deleted"
      | "budget_settings.zb_category_deleted_with_remap"
      | "budget_settings.zb_category_deleted_orphaned" = "budget_settings.zb_category_deleted";

    if (mappedTxnIds.length > 0) {
      if (parsed.data.reassignTo !== undefined) {
        if (parsed.data.reassignTo === categoryId) {
          return apiError(400, "Pick a different category to move transactions to", { code: "same_category" });
        }
        if (!categories.some((c) => c.id === parsed.data.reassignTo)) {
          return notFound("Target category not found");
        }
        remapped = await dbRemapMappings(core, user.id, mappedTxnIds, parsed.data.reassignTo);
        // Bucket→target links (migration 0099): moving mappings between
        // buckets reverses the deleted bucket's auto-applied debt/goal rows
        // and applies the target bucket's link. Batched — one up-front
        // link/apply probe skips the per-transaction round-trips entirely
        // when the owner has no links and no prior applies. Best-effort.
        await handleBucketRemap(env, core, user.id, {
          method:         "zero_based",
          transactionIds: mappedTxnIds,
          priorBucketId:  categoryId,
          newBucketId:    parsed.data.reassignTo,
        });
        action = "budget_settings.zb_category_deleted_with_remap";
      } else if (parsed.data.orphan === true) {
        orphaned = mappedTxnIds.length;
        action = "budget_settings.zb_category_deleted_orphaned";
      } else {
        // No decision yet — the client renders the inline confirmation panel.
        return apiError(409, "Transactions this month are assigned to this category", {
          code:  "transactions_mapped",
          extra: { count: mappedTxnIds.length },
        });
      }
    }

    const deleted = await dbSoftDeleteZeroBasedCategory(core, user.id, categoryId);
    if (!deleted) return notFound("Category not found");
    // A deleted bucket can't receive new mappings — retire its target link.
    // Already-applied ledger rows stay (the spend happened under the link);
    // restores do NOT reactivate the link.
    await dbDeactivateBucketLink(core, user.id, "zero_based", categoryId);
    await refreshZeroBasedRollup(core, user.id);

    void auditAction({
      userId:       user.id,
      action,
      resourceType: "budget_setup",
      resourceId:   categoryId,
      success:      true,
      metadata: {
        fromCategory:         categoryId,
        toCategory:           parsed.data.reassignTo ?? null,
        transactionsRemapped: remapped,
        transactionsOrphaned: orphaned,
      },
    });
    await flushBookmark(core);
    const body: ZeroBasedCategoryDeleteResponse = {
      deleted:              true,
      transactionsRemapped: remapped,
      transactionsOrphaned: orphaned,
    };
    return NextResponse.json(body);
  } catch (err) {
    log.error("delete_failed", { userId: user.id, err });
    return serverError();
  }
}
