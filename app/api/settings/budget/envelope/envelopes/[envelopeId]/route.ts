/**
 * PATCH/DELETE /api/settings/budget/envelope/envelopes/[envelopeId] —
 * post-setup edits to one envelope (Gap-13-style).
 *
 *   PATCH  { name?, color?, monthlyFundingCents? } — a funding change affects
 *          FUTURE months only: the current month's envelope_ledger snapshot
 *          is frozen by contract and deliberately not touched.
 *   DELETE soft delete (`deleted_at`) — ledger history and transaction
 *          mappings are kept ("Archived envelope"); spend mapped to an
 *          archived envelope resurfaces as unmapped for review. Envelopes
 *          are never hard-deleted post-setup.
 *
 * Both recompute the method_data rollup. Stable codes: method_mismatch (409),
 * envelope_not_found (404), owner_only (403).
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
import {
  dbSoftDeleteEnvelope,
  dbUpdateEnvelope,
  refreshEnvelopeRollup,
} from "@/lib/budget-methods/envelope/setup";
import { CUSTOM_COLOR_RAMPS } from "@/lib/budget-methods/types";
import { dbDeactivateBucketLink } from "@/lib/budget-methods/target-links";
import { requireBudgetOwner } from "@/lib/budget-methods/household";

const log = logger.child({ module: "api.settings.budget.envelope" });

const patchSchema = z.object({
  name:                z.string().trim().min(1).max(60).optional(),
  color:               z.enum(CUSTOM_COLOR_RAMPS).nullable().optional(),
  monthlyFundingCents: z.number().int().min(0).max(1_000_000_00).optional(),
});

async function guard(userId: string) {
  const env  = await getEnvAsync();
  const core = openWriteSession(env.DB_CORE);
  const setup = await dbGetBudgetSetup(core, userId);
  if (!setup || setup.budgetMethod !== "envelope") {
    return { error: apiError(409, "No envelope budget to edit", { code: "method_mismatch" }) } as const;
  }
  return { core, setup } as const;
}

export async function PATCH(
  req: NextRequest,
  ctx: { params: Promise<{ envelopeId: string }> },
) {
  const { envelopeId } = await ctx.params;
  const user = await getApiUser();
  if (!user) return unauthorized();
  const ownerGuard = await requireBudgetOwner(user.id);
  if (ownerGuard) return ownerGuard;

  let raw: unknown;
  try { raw = await req.json(); } catch { return badRequest("Invalid JSON"); }
  const parsed = patchSchema.safeParse(raw);
  if (!parsed.success) return badRequest("Invalid body", parsed.error.flatten());
  if (Object.keys(parsed.data).length === 0) return badRequest("Nothing to update");

  try {
    const g = await guard(user.id);
    if ("error" in g) return g.error;

    const updated = await dbUpdateEnvelope(g.core, user.id, envelopeId, parsed.data);
    if (!updated) {
      return apiError(404, "That envelope no longer exists", { code: "envelope_not_found" });
    }
    await refreshEnvelopeRollup(g.core, user.id, g.setup.monthlyIncomeCents);

    void auditAction({
      userId:       user.id,
      action:       "budget_settings.envelope_updated",
      resourceType: "budget_setup",
      success:      true,
      metadata:     { envelopeId, fields: Object.keys(parsed.data) },
    });
    await flushBookmark(g.core);
    return NextResponse.json({ saved: true });
  } catch (err) {
    log.error("update_failed", { userId: user.id, envelopeId, err });
    return serverError();
  }
}

export async function DELETE(
  _req: NextRequest,
  ctx: { params: Promise<{ envelopeId: string }> },
) {
  const { envelopeId } = await ctx.params;
  const user = await getApiUser();
  if (!user) return unauthorized();
  const ownerGuard = await requireBudgetOwner(user.id);
  if (ownerGuard) return ownerGuard;

  try {
    const g = await guard(user.id);
    if ("error" in g) return g.error;

    const deleted = await dbSoftDeleteEnvelope(g.core, user.id, envelopeId);
    if (!deleted) {
      return apiError(404, "That envelope no longer exists", { code: "envelope_not_found" });
    }
    // An archived envelope can't receive new mappings — retire its goal/debt
    // link (migration 0099). Already-applied ledger rows stay; un-archiving
    // does NOT reactivate the link.
    await dbDeactivateBucketLink(g.core, user.id, "envelope", envelopeId);
    await refreshEnvelopeRollup(g.core, user.id, g.setup.monthlyIncomeCents);

    void auditAction({
      userId:       user.id,
      action:       "budget_settings.envelope_archived",
      resourceType: "budget_setup",
      success:      true,
      metadata:     { envelopeId },
    });
    await flushBookmark(g.core);
    return NextResponse.json({ deleted: true });
  } catch (err) {
    log.error("archive_failed", { userId: user.id, envelopeId, err });
    return serverError();
  }
}
