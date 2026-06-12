/**
 * POST /api/budget-method/change — customer-initiated budget method change
 * (Sprint 5).
 *
 * Archives the current setup (reason 'method_change' — never deletes; the
 * method's raw-data tables are untouched), appends budget_method_history,
 * and creates a fresh incomplete setup row on the new method, atomically.
 * If the client is coached: the coach connection gets the "method changed —
 * review recommended" flag and the coach is emailed (fire-and-forget).
 *
 * Gates:
 *   • coach with allow_client_choice OFF → 403 `coach_controls_method`
 *     (stable code — clients branch on it). A flip to OFF after a completed
 *     change never reverts it; only NEW attempts are blocked.
 *   • same method as the active setup → 400 `same_method`.
 *   • custom requires a coach with an active template → 400
 *     `method_unavailable`.
 *
 * Response includes `hasPriorSetupForNewMethod`: when the client previously
 * COMPLETED a setup on the new method (archived by a client change), the
 * client is routed to the restore-offer interstitial instead of straight
 * into onboarding.
 */

import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { getApiUser } from "@/lib/auth/api-user";
import { getEnvAsync } from "@/lib/cf-context";
import { apiError, unauthorized, badRequest, serverError, rateLimited } from "@/lib/api-error";
import { auditAction } from "@/lib/audit";
import { trackEvent } from "@/lib/analytics/events";
import { logger } from "@/lib/log";
import { openWriteSession, flushBookmark } from "@/lib/db/server-session";
import { changeBudgetMethod, flagMethodChangeForCoachStmt } from "@/lib/budget-methods/method-change";
import { enqueueVectorizeReindex } from "@/lib/budget-methods/reindex";
import { resolveClientBudgetMethodDetailed } from "@/lib/budget-methods/resolve";
import { customAvailableForClient } from "@/lib/budget-methods/availability";
import {
  BUDGET_METHODS,
  BUDGET_METHOD_INFO,
  METHOD_ONBOARDING_PATH,
  type BudgetMethod,
} from "@/lib/budget-methods/types";
import type { BudgetMethodChangeResponse } from "@/schemas/api/responses";
import { requireBudgetOwner } from "@/lib/budget-methods/household";
import { rateLimit } from "@/lib/rate-limit";

const log = logger.child({ module: "api.budget-method.change" });

const bodySchema = z.object({
  budgetMethod: z.enum(BUDGET_METHODS),
});

export async function POST(req: NextRequest) {
  const user = await getApiUser();
  if (!user) return unauthorized();
  // Household partners follow the owner's budget and can't modify its setup
  // (Gap 2) — stable code `owner_only`.
  const ownerGuard = await requireBudgetOwner(user.id);
  if (ownerGuard) return ownerGuard;

  // A method change archives a setup + appends history + notifies the coach —
  // cap churn (each change is also a full re-onboarding for the user).
  const rl = rateLimit(`method-change:${user.id}`, 5, 60 * 60 * 1000);
  if (!rl.allowed) {
    const retryAfter = Math.max(1, Math.ceil((rl.resetAt - Date.now()) / 1000));
    return rateLimited(retryAfter, "Too many method changes — try again later.");
  }

  let raw: unknown;
  try { raw = await req.json(); } catch { return badRequest("Invalid JSON"); }
  const parsed = bodySchema.safeParse(raw);
  if (!parsed.success) return badRequest("Invalid body", parsed.error.flatten());
  const newMethod = parsed.data.budgetMethod;

  const env = await getEnvAsync();
  try {
    const [resolved, connection] = await Promise.all([
      resolveClientBudgetMethodDetailed(env, user.id),
      env.DB_CORE
        .prepare(
          `SELECT coach_id FROM coach_connections
           WHERE customer_id = ? AND status = 'active' LIMIT 1`,
        )
        .bind(user.id)
        .first<{ coach_id: string }>(),
    ]);

    if (connection && !resolved.allowClientChoice) {
      // Expected behavior, not an error (no Sentry) — but audited so support
      // can see a client repeatedly trying to change a coach-managed method.
      void auditAction({
        userId:       user.id,
        action:       "method_change.blocked_by_coach",
        resourceType: "budget_setup",
        success:      false,
        metadata:     { coach_id: connection.coach_id, requested_method: newMethod },
      });
      return apiError(403, "Your coach manages your budget method", { code: "coach_controls_method" });
    }
    if (newMethod === "custom" && !(await customAvailableForClient(env, user.id))) {
      return apiError(400, "The custom method requires a coach with a published framework", { code: "method_unavailable" });
    }

    const core = openWriteSession(env.DB_CORE);
    // The active setup's own method is what the client is switching FROM —
    // changeBudgetMethod re-reads it inside the session; pre-check here for
    // the friendly error before any writes.
    const current = await core
      .prepare(
        `SELECT budget_method FROM budget_setup
         WHERE user_id = ? AND archived_at IS NULL LIMIT 1`,
      )
      .bind(user.id)
      .first<{ budget_method: BudgetMethod }>();
    if (current?.budget_method === newMethod) {
      return apiError(400, "That's already your budget method", { code: "same_method" });
    }

    const result = await changeBudgetMethod(core, user.id, newMethod, "user", "method_change");
    if (connection) {
      await flagMethodChangeForCoachStmt(core, user.id).run();
      void notifyCoachOfMethodChange(user.id, connection.coach_id, result.fromMethod, newMethod).catch((err) =>
        log.error("coach_email_failed", { userId: user.id, err }),
      );
    }

    // Re-stamp semantic-search metadata under the NEW method — durable queue
    // job that walks the user's full history in batches with a resumable
    // cursor (Gap 11; best-effort: a queue outage must never fail the change).
    void enqueueVectorizeReindex(env, user.id, "method_change").catch((err) =>
      log.warn("embedding_reindex_enqueue_failed", { userId: user.id, err: String(err) }),
    );

    trackEvent(env, "method.changed", {
      user_id:     user.id,
      from_method: result.fromMethod,
      to_method:   newMethod,
      changed_by:  "user",
      had_coach:   !!connection,
    });
    // PYF on-ramp thesis (Sprint 6): graduating off Pay Yourself First is the
    // key retention signal — months_on_pyf comes from the archived setup row.
    // Don't remove without discussion (CLAUDE.md rule).
    if (result.fromMethod === "pay_yourself_first" && result.archivedSetupId) {
      const archived = await core
        .prepare("SELECT created_at FROM budget_setup WHERE id = ? AND user_id = ? LIMIT 1")
        .bind(result.archivedSetupId, user.id)
        .first<{ created_at: string }>();
      const startedMs = archived ? Date.parse(archived.created_at) : NaN;
      trackEvent(env, "pyf.method_upgraded", {
        user_id:     user.id,
        upgraded_to: newMethod,
        months_on_pyf: Number.isFinite(startedMs)
          ? Math.max(0, Math.round(((Date.now() - startedMs) / 86_400_000 / 30.44) * 10) / 10)
          : 0,
      });
    }
    if (result.hasPriorSetupForNewMethod) {
      // The client is about to be routed to the restore-offer interstitial —
      // record the offer with the age of the setup being offered back.
      // Declines have no server seam (pure client navigation); derive them
      // in queries as restore_offered − restored.
      const prior = await core
        .prepare(
          `SELECT archived_at FROM budget_setup
           WHERE user_id = ? AND budget_method = ? AND archived_at IS NOT NULL
             AND archived_reason = 'method_change' AND completed_at IS NOT NULL
           ORDER BY archived_at DESC LIMIT 1`,
        )
        .bind(user.id, newMethod)
        .first<{ archived_at: string }>();
      const archivedMs = prior ? Date.parse(prior.archived_at) : NaN;
      trackEvent(env, "method.restore_offered", {
        user_id:             user.id,
        method:              newMethod,
        days_since_archived: Number.isFinite(archivedMs)
          ? Math.max(0, Math.round((Date.now() - archivedMs) / 86_400_000))
          : 0,
      });
    }

    void auditAction({
      userId:       user.id,
      action:       "budget_setup.method_changed",
      resourceType: "budget_setup",
      resourceId:   result.newSetupId,
      success:      true,
      metadata: {
        from_method:       result.fromMethod,
        to_method:         newMethod,
        archived_setup_id: result.archivedSetupId,
      },
    });

    await flushBookmark(core);
    const onboardingPath = METHOD_ONBOARDING_PATH[newMethod];
    const body: BudgetMethodChangeResponse = {
      archivedSetupId:           result.archivedSetupId,
      newSetupId:                result.newSetupId,
      hasPriorSetupForNewMethod: result.hasPriorSetupForNewMethod,
      redirectTo: result.hasPriorSetupForNewMethod
        ? `${onboardingPath}/restore-offer`
        : onboardingPath,
    };
    return NextResponse.json(body);
  } catch (err) {
    log.error("change_failed", { userId: user.id, err });
    return serverError();
  }
}

async function notifyCoachOfMethodChange(
  clientId: string,
  coachId: string,
  fromMethod: BudgetMethod | null,
  toMethod: BudgetMethod,
): Promise<void> {
  const env = await getEnvAsync();
  const [client, coach, coachProfile] = await Promise.all([
    env.DB_CORE
      .prepare("SELECT full_name FROM profiles WHERE id = ? LIMIT 1")
      .bind(clientId)
      .first<{ full_name: string | null }>(),
    env.DB_CORE
      .prepare("SELECT full_name, email FROM profiles WHERE id = ? LIMIT 1")
      .bind(coachId)
      .first<{ full_name: string | null; email: string | null }>(),
    env.DB_CORE
      .prepare("SELECT display_name FROM coach_profiles WHERE id = ? LIMIT 1")
      .bind(coachId)
      .first<{ display_name: string | null }>(),
  ]);
  if (!coach?.email) {
    log.warn("coach_email_unavailable", { coachId });
    return;
  }
  const { sendClientMethodChangedEmail } = await import("@/lib/email");
  await sendClientMethodChangedEmail({
    coachEmail:     coach.email,
    coachName:      coachProfile?.display_name ?? coach.full_name,
    clientName:     client?.full_name ?? null,
    clientId,
    fromMethodName: fromMethod ? BUDGET_METHOD_INFO[fromMethod].name : null,
    toMethodName:   BUDGET_METHOD_INFO[toMethod].name,
  });
}
