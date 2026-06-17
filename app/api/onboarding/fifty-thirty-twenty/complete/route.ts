/**
 * POST /api/onboarding/fifty-thirty-twenty/complete — 50/30/20 setup,
 * screen 5 finish.
 *
 * Stamps budget_setup.completed_at (idempotent) after verifying the setup is
 * coherent: income saved and percentages sum to exactly 100 (stable code
 * `percentages_invalid` mirrors the percentages route; `income_missing`
 * mirrors zero-based). Coach notification fires on the FIRST completion
 * only, same contract as the other methods' complete routes.
 */

import { NextResponse } from "next/server";
import { getApiUser } from "@/lib/auth/api-user";
import { getEnvAsync } from "@/lib/cf-context";
import { createAdminClient } from "@/lib/auth/admin";
import { apiError, unauthorized, badRequest, serverError } from "@/lib/api-error";
import { auditAction } from "@/lib/audit";
import { logger } from "@/lib/log";
import { openWriteSession, flushBookmark } from "@/lib/db/server-session";
import { dbGetBudgetSetup } from "@/lib/budget-methods/setup";
import { recordMigrationCompletionIfAny } from "@/lib/budget-methods/migration";
import { trackBudgetSetupCompleted } from "@/lib/budget-methods/setup-analytics";
import { sendClientSetupCompletedEmail } from "@/lib/email";
import { requireBudgetOwner } from "@/lib/budget-methods/household";
import { markOnboardingComplete } from "@/lib/onboarding/complete";

const log = logger.child({ module: "api.onboarding.fifty-thirty-twenty.complete" });

export async function POST() {
  const user = await getApiUser();
  if (!user) return unauthorized();
  // Household partners follow the owner's budget and can't modify its setup
  // (Gap 2) — stable code `owner_only`.
  const ownerGuard = await requireBudgetOwner(user.id);
  if (ownerGuard) return ownerGuard;

  const env  = await getEnvAsync();
  const core = openWriteSession(env.DB_CORE);
  try {
    const setup = await dbGetBudgetSetup(core, user.id);
    if (!setup || setup.budgetMethod !== "fifty_thirty_twenty") {
      return badRequest("50/30/20 setup hasn't been started yet");
    }
    if (setup.monthlyIncomeCents === null) {
      return apiError(409, "Add your monthly income first", { code: "income_missing" });
    }
    const md = setup.fiftyThirtyTwentyData;
    if (md.needs_target_pct + md.wants_target_pct + md.savings_target_pct !== 100) {
      return apiError(400, "Percentages must add up to exactly 100", { code: "percentages_invalid" });
    }

    const alreadyComplete = !!setup.completedAt;
    let migrationCompletion = false;
    if (!alreadyComplete) {
      await core
        .prepare(
          // NOTE: always filter archived_at IS NULL — archived rows are
          // historical setups from method changes and must not be touched
          `UPDATE budget_setup
           SET completed_at = strftime('%Y-%m-%dT%H:%M:%fZ','now'),
               updated_at   = strftime('%Y-%m-%dT%H:%M:%fZ','now')
           WHERE user_id = ? AND archived_at IS NULL`,
        )
        .bind(user.id)
        .run();
      migrationCompletion = await recordMigrationCompletionIfAny(core, env, user.id, "fifty_thirty_twenty");
      void trackBudgetSetupCompleted(env, core, user.id, setup, migrationCompletion);
      void notifyCoach(user.id).catch((err) =>
        log.error("coach_notify_failed", { userId: user.id, err }),
      );
    }

    // Finishing budget setup also finishes ACCOUNT onboarding for a new user,
    // so profiles.onboarding_completed_at can't lag budget_setup.completed_at
    // (the drift that trapped a user mid-setup — 2026-06-17). Idempotent +
    // best-effort: no-op when onboarding is already done or no Terms acceptance
    // is on file yet (recorded at method selection); a failure never blocks
    // budget completion. Web no-ops here (onboarding done at the Accounts step).
    try {
      await markOnboardingComplete(core, env, user.id, { source: "budget_setup_complete", userEmail: user.email });
    } catch (err) {
      log.error("onboarding_autocomplete_failed", { userId: user.id, err });
    }

    void auditAction({
      userId:       user.id,
      action:       "budget_setup.completed",
      resourceType: "budget_setup",
      resourceId:   setup.id,
      success:      true,
      metadata:     { method: "fifty_thirty_twenty", repeat: alreadyComplete, migration: migrationCompletion },
    });
    await flushBookmark(core);
    return NextResponse.json({ completed: true });
  } catch (err) {
    log.error("complete_failed", { userId: user.id, err });
    return serverError();
  }
}

async function notifyCoach(clientId: string): Promise<void> {
  const env = await getEnvAsync();
  const connection = await env.DB_CORE
    .prepare(
      `SELECT coach_id FROM coach_connections
       WHERE customer_id = ? AND status = 'active' LIMIT 1`,
    )
    .bind(clientId)
    .first<{ coach_id: string }>();
  if (!connection) return;

  const [clientProfile, coachProfile] = await Promise.all([
    env.DB_CORE
      .prepare("SELECT full_name FROM profiles WHERE id = ? LIMIT 1")
      .bind(clientId)
      .first<{ full_name: string | null }>(),
    env.DB_CORE
      .prepare("SELECT email FROM coach_profiles WHERE id = ? LIMIT 1")
      .bind(connection.coach_id)
      .first<{ email: string | null }>(),
  ]);

  let coachEmail = coachProfile?.email ?? null;
  if (!coachEmail) {
    const admin = createAdminClient();
    const authUser = await admin.auth.admin.getUserById(connection.coach_id).catch(() => null);
    coachEmail = authUser?.data?.user?.email ?? null;
  }
  if (!coachEmail) {
    log.warn("coach_email_unavailable", { coachId: connection.coach_id });
    return;
  }

  await sendClientSetupCompletedEmail({
    coachEmail,
    clientName: clientProfile?.full_name ?? null,
    clientId,
  });
}
