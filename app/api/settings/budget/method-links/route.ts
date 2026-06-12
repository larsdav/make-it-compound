/**
 * POST/DELETE /api/settings/budget/method-links — bucket → goal/debt links
 * (migration 0099) for the envelope + zero-based methods.
 *
 *   POST   { method, bucketId, targetKind, targetId, applyMode?,
 *            fixedAmountCents? } — create/replace the bucket's link (one
 *          active link per bucket). Targets must be MANUAL (no linked
 *          account — derived balances would double-count, same rule as
 *          /api/transaction-links). Creation back-applies the CURRENT
 *          MONTH's posted transactions already mapped into the bucket
 *          (best-effort; outcome returned as backAppliedCount/Cents).
 *   DELETE { method, bucketId } — deactivate the bucket's link. Already-
 *          applied ledger rows are NOT reversed (the spend happened while
 *          the link was the user's stated intent).
 *
 * Owner-only (Gap 2): linking a bucket to a goal/debt is method-defining.
 * Stable codes: owner_only (403), method_mismatch (409), bucket_not_found
 * (404), target_not_linkable (422), link_not_found (404).
 */

import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { getApiUser } from "@/lib/auth/api-user";
import { getEnvAsync } from "@/lib/cf-context";
import { apiError, unauthorized, badRequest, notFound, serverError } from "@/lib/api-error";
import { auditAction } from "@/lib/audit";
import { trackEvent } from "@/lib/analytics/events";
import { getHouseholdKey, sharedResourceWhere } from "@/lib/household";
import { logger } from "@/lib/log";
import { openWriteSession, flushBookmark, type D1Queryable } from "@/lib/db/server-session";
import { dbGetBudgetSetup } from "@/lib/budget-methods/setup";
import { dbUpsertBucketLink, dbDeactivateBucketLink, backApplyBucketLinkOnCreate } from "@/lib/budget-methods/target-links";
import { requireBudgetOwner } from "@/lib/budget-methods/household";
import type { MethodBucketLinkSaveResponse } from "@/schemas/api/responses";

const log = logger.child({ module: "api.settings.budget.method-links" });

const methodSchema = z.enum(["envelope", "zero_based"]);

const createSchema = z
  .object({
    method:           methodSchema,
    bucketId:         z.string().uuid(),
    targetKind:       z.enum(["debt", "goal"]),
    targetId:         z.string().uuid(),
    applyMode:        z.enum(["full", "fixed", "principal"]).default("full"),
    fixedAmountCents: z.number().int().min(1).max(10_000_000_00).nullable().optional(),
  })
  .refine((d) => d.applyMode !== "fixed" || (d.fixedAmountCents ?? 0) > 0, {
    message: "fixedAmountCents is required when applyMode is 'fixed'",
    path:    ["fixedAmountCents"],
  })
  .refine((d) => !(d.applyMode === "principal" && d.targetKind === "goal"), {
    message: "principal mode applies to debts only",
    path:    ["applyMode"],
  });

/** The bucket must exist, belong to the owner, and be active for its method. */
async function bucketIsActive(
  core:     D1Queryable,
  ownerId:  string,
  method:   "envelope" | "zero_based",
  bucketId: string,
): Promise<boolean> {
  const sql = method === "envelope"
    ? `SELECT id FROM envelope_buckets WHERE user_id = ? AND id = ? AND deleted_at IS NULL LIMIT 1`
    : `SELECT id FROM zero_based_categories WHERE user_id = ? AND id = ? AND deleted_at IS NULL LIMIT 1`;
  return !!(await core.prepare(sql).bind(ownerId, bucketId).first<{ id: string }>());
}

export async function POST(req: NextRequest) {
  const user = await getApiUser();
  if (!user) return unauthorized();
  const ownerGuard = await requireBudgetOwner(user.id);
  if (ownerGuard) return ownerGuard;

  let raw: unknown;
  try { raw = await req.json(); } catch { return badRequest("Invalid JSON"); }
  const parsed = createSchema.safeParse(raw);
  if (!parsed.success) return badRequest("Invalid body", parsed.error.flatten());
  const d = parsed.data;

  const env  = await getEnvAsync();
  const core = openWriteSession(env.DB_CORE);
  try {
    const setup = await dbGetBudgetSetup(core, user.id);
    if (!setup || setup.budgetMethod !== d.method) {
      return apiError(409, "Your budget method doesn't match this link", { code: "method_mismatch" });
    }
    if (!(await bucketIsActive(core, user.id, d.method, d.bucketId))) {
      return apiError(404, "That envelope or category no longer exists", { code: "bucket_not_found" });
    }

    // The target must exist in the caller's household scope AND be MANUAL —
    // account-linked targets derive their balance live, so auto-applying a
    // ledger row would double-count (same rule as /api/transaction-links).
    const { householdId } = await getHouseholdKey(user.id, env);
    const scope = sharedResourceWhere(householdId, user.id);
    const table = d.targetKind === "debt" ? "debts" : "goals";
    const target = await env.DB_CORE
      .prepare(`SELECT account_id FROM ${table} WHERE id = ? AND ${scope.sql} LIMIT 1`)
      .bind(d.targetId, ...scope.binds)
      .first<{ account_id: string | null }>();
    if (!target) return notFound();
    if (target.account_id) {
      return apiError(422, "This target is linked to an account and updates automatically — no link needed.", {
        code: "target_not_linkable",
      });
    }

    const fixedAmountCents = d.applyMode === "fixed" ? d.fixedAmountCents! : null;
    const id = await dbUpsertBucketLink(core, user.id, {
      method:           d.method,
      bucketId:         d.bucketId,
      targetKind:       d.targetKind,
      targetId:         d.targetId,
      applyMode:        d.applyMode,
      fixedAmountCents,
    });

    // The bucket's current-month spending counts toward the target right
    // away — without this, linking is invisible until the next mapping write.
    const backApplied = await backApplyBucketLinkOnCreate(env, core, user.id, {
      id, method: d.method, bucketId: d.bucketId, targetKind: d.targetKind,
      targetId: d.targetId, applyMode: d.applyMode, fixedAmountCents,
    });

    void auditAction({
      userId:       user.id,
      action:       "method_bucket_link.created",
      resourceType: "method_bucket_target_link",
      resourceId:   id,
      success:      true,
      metadata:     { method: d.method, bucketId: d.bucketId, targetKind: d.targetKind, targetId: d.targetId, applyMode: d.applyMode },
    });
    trackEvent(env, "bucket_link.created", {
      user_id: user.id, method: d.method, target_kind: d.targetKind, apply_mode: d.applyMode,
    });
    await flushBookmark(core);
    const body: MethodBucketLinkSaveResponse = {
      id,
      backAppliedCount: backApplied.appliedCount,
      backAppliedCents: backApplied.appliedCents,
    };
    return NextResponse.json(body, { status: 201 });
  } catch (err) {
    log.error("create_failed", { userId: user.id, err });
    return serverError();
  }
}

const deleteSchema = z.object({
  method:   methodSchema,
  bucketId: z.string().uuid(),
});

export async function DELETE(req: NextRequest) {
  const user = await getApiUser();
  if (!user) return unauthorized();
  const ownerGuard = await requireBudgetOwner(user.id);
  if (ownerGuard) return ownerGuard;

  let raw: unknown;
  try { raw = await req.json(); } catch { return badRequest("Invalid JSON"); }
  const parsed = deleteSchema.safeParse(raw);
  if (!parsed.success) return badRequest("Invalid body", parsed.error.flatten());

  const env  = await getEnvAsync();
  const core = openWriteSession(env.DB_CORE);
  try {
    const removed = await dbDeactivateBucketLink(core, user.id, parsed.data.method, parsed.data.bucketId);
    if (!removed) return apiError(404, "No link to remove", { code: "link_not_found" });

    void auditAction({
      userId:       user.id,
      action:       "method_bucket_link.removed",
      resourceType: "method_bucket_target_link",
      resourceId:   parsed.data.bucketId,
      success:      true,
      metadata:     { method: parsed.data.method },
    });
    trackEvent(env, "bucket_link.removed", {
      user_id: user.id, method: parsed.data.method,
    });
    await flushBookmark(core);
    return NextResponse.json({ removed: true });
  } catch (err) {
    log.error("delete_failed", { userId: user.id, err });
    return serverError();
  }
}
