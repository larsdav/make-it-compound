/**
 * POST /api/budget-method/restore — un-archive a previously used setup
 * (Sprint 5 restore offer).
 *
 * Restore is a pure un-archive: the current (incomplete) setup is archived
 * as 'abandoned', the target row's archive stamp is cleared, and everything
 * keyed to user_id (fixed bills, sinking funds, categories, snapshots,
 * mappings) is live again because it was never deleted. Transactions from
 * the gap period stay mapped under the abandoned method (never auto-
 * remapped) and are flagged for review on the dashboard.
 *
 * Stable error codes (clients branch on them — never rename):
 *   404 `not_found`        — no such archived setup for this user
 *   403 `not_restorable`   — archived by a coach reset (or never completed);
 *                            restoring would bypass the coach's decision
 *   403 `setup_expired`    — archived more than 12 months ago (Gap 7); the
 *                            offer UI never shows these, so this only fires
 *                            on a direct/stale POST — "start fresh" is the
 *                            only path forward
 *   400 `method_mismatch`  — target method ≠ the active incomplete setup's
 *   409 `already_complete` — the new setup was already completed
 *   409 `stale_buckets`    — (custom only, Gap 11) the snapshot references
 *                            buckets the coach has since removed from the
 *                            live template; `issues` carries the stale bucket
 *                            names. Re-POST with { force: true } after the
 *                            user acknowledges — the restore then proceeds
 *                            (the snapshot is self-contained; stale buckets
 *                            keep working, they just differ from the coach's
 *                            current template).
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
import { restoreArchivedSetup } from "@/lib/budget-methods/method-change";
import { dbGetCustomClientSetup } from "@/lib/budget-methods/custom/setup";
import { validateSnapshotIntegrity } from "@/lib/budget-methods/custom/snapshot-validation";
import { enqueueVectorizeReindex } from "@/lib/budget-methods/reindex";
import type { BudgetMethodRestoreResponse } from "@/schemas/api/responses";
import { requireBudgetOwner } from "@/lib/budget-methods/household";

const log = logger.child({ module: "api.budget-method.restore" });

const bodySchema = z.object({
  archivedSetupId: z.string().uuid(),
  /** Acknowledge a `stale_buckets` warning and restore anyway. */
  force:           z.boolean().default(false),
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

  const env = await getEnvAsync();
  try {
    const core = openWriteSession(env.DB_CORE);

    // Gap 11: a custom restore brings back a SNAPSHOT the coach may have
    // since edited away from. Surface coach-removed buckets before
    // un-archiving; the user can acknowledge and force. restoreArchivedSetup
    // still enforces ownership/restorability — this gate only adds the
    // staleness check for rows it would accept anyway.
    let staleBucketNames: string[] = [];
    const target = await core
      .prepare(
        `SELECT budget_method FROM budget_setup
         WHERE id = ? AND user_id = ? AND archived_at IS NOT NULL LIMIT 1`,
      )
      .bind(parsed.data.archivedSetupId, user.id)
      .first<{ budget_method: string }>();
    if (target?.budget_method === "custom") {
      const clientSetup = await dbGetCustomClientSetup(core, user.id);
      if (clientSetup) {
        const integrity = await validateSnapshotIntegrity(core, clientSetup);
        staleBucketNames = integrity.staleBuckets.map((b) => b.name);
        if (!integrity.valid && !parsed.data.force) {
          return apiError(409, "Your coach has updated their template since you last used this setup", {
            code:   "stale_buckets",
            issues: staleBucketNames,
          });
        }
      }
    }

    const result = await restoreArchivedSetup(core, user.id, parsed.data.archivedSetupId);
    if (!result.ok) {
      switch (result.error) {
        case "not_found":
          return apiError(404, "We couldn't find that previous setup", { code: "not_found" });
        case "not_restorable":
          return apiError(403, "That setup can't be restored", { code: "not_restorable" });
        case "expired":
          return apiError(403, "That setup is more than 12 months old and can't be restored", { code: "setup_expired" });
        case "method_mismatch":
          return apiError(400, "That setup is for a different budget method", { code: "method_mismatch" });
        case "already_complete":
          return apiError(409, "Your new budget setup is already complete", { code: "already_complete" });
      }
    }

    // Re-stamp semantic-search metadata under the restored method — durable
    // queue job, full history, resumable cursor (Gap 11; best-effort).
    // Gap-period rows keep their old tags by design until re-walked — they're
    // flagged for review, never auto-remapped.
    void enqueueVectorizeReindex(env, user.id, "restore").catch((err) =>
      log.warn("embedding_reindex_enqueue_failed", { userId: user.id, err: String(err) }),
    );

    // gapStart is the archived setup's archive date (YYYY-MM-DD).
    const gapStartMs = Date.parse(result.gapStart);
    trackEvent(env, "method.restored", {
      user_id:             user.id,
      method:              result.budgetMethod,
      days_since_archived: Number.isFinite(gapStartMs)
        ? Math.max(0, Math.round((Date.now() - gapStartMs) / 86_400_000))
        : 0,
    });

    // A forced restore over coach-removed buckets gets its own audit action so
    // support can tell an acknowledged-divergence restore from a clean one.
    const restoredStale = staleBucketNames.length > 0;
    void auditAction({
      userId:       user.id,
      action:       restoredStale ? "budget_setup.restored_with_stale_buckets" : "budget_setup.restored",
      resourceType: "budget_setup",
      resourceId:   parsed.data.archivedSetupId,
      success:      true,
      metadata: {
        archived_setup_id: parsed.data.archivedSetupId,
        budget_method:     result.budgetMethod,
        gap_start:         result.gapStart,
        gap_end:           result.gapEnd,
        ...(restoredStale ? { stale_buckets: staleBucketNames } : {}),
      },
    });

    await flushBookmark(core);
    const body: BudgetMethodRestoreResponse = {
      restored:     true,
      budgetMethod: result.budgetMethod,
      gapStart:     result.gapStart,
      gapEnd:       result.gapEnd,
      redirectTo:   "/app",
    };
    return NextResponse.json(body);
  } catch (err) {
    log.error("restore_failed", { userId: user.id, err });
    return serverError();
  }
}
