/**
 * POST /api/onboarding/custom/complete — custom setup, screen 5 finish.
 *
 * Body: { targets: [{ bucketId, targetValueCents }] } — the client's
 * personalized $ target per bucket (defaults to the coach's value on
 * targeted buckets, optional on untargeted ones).
 *
 * Validates against the coach's ACTIVE template, then in one write session:
 *   - snapshots the template into custom_method_client_setup (coach edits
 *     after this moment don't cascade — specs/budget-methods.md)
 *   - replaces custom_method_bucket_targets with the submitted targets
 *   - stamps budget_setup (method='custom', method_data {template_id,
 *     bucket_count}, completed_at)
 *
 * Allocation rule: when EVERY bucket is targeted (fixed or percentage) the
 * targets must sum to exactly the income (`allocation_mismatch`); when any
 * bucket is untargeted, a positive remainder is allowed (it reads as the
 * dashboard's "unallocated" virtual bucket) but over-allocation is not.
 * Coach notification fires on the FIRST completion only.
 */

import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { getApiUser } from "@/lib/auth/api-user";
import { getEnvAsync } from "@/lib/cf-context";
import { createAdminClient } from "@/lib/auth/admin";
import { apiError, unauthorized, badRequest, serverError } from "@/lib/api-error";
import { auditAction } from "@/lib/audit";
import { logger } from "@/lib/log";
import { openWriteSession, flushBookmark } from "@/lib/db/server-session";
import { dbGetBudgetSetup, dbUpsertBudgetSetup } from "@/lib/budget-methods/setup";
import { dbGetTemplateForCoach } from "@/lib/budget-methods/custom/templates";
import {
  buildTemplateSnapshot,
  dbReplaceBucketTargets,
  dbUpsertCustomClientSetup,
} from "@/lib/budget-methods/custom/setup";
import { recordMigrationCompletionIfAny } from "@/lib/budget-methods/migration";
import { trackBudgetSetupCompleted } from "@/lib/budget-methods/setup-analytics";
import { sendClientSetupCompletedEmail } from "@/lib/email";
import { requireBudgetOwner } from "@/lib/budget-methods/household";
import { markOnboardingComplete } from "@/lib/onboarding/complete";

const log = logger.child({ module: "api.onboarding.custom.complete" });

const bodySchema = z.object({
  targets: z.array(z.object({
    bucketId:         z.string().uuid(),
    targetValueCents: z.number().int().min(0).max(1_000_000_00),
  })).max(40),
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
    const connection = await core
      .prepare(
        `SELECT coach_id FROM coach_connections
         WHERE customer_id = ? AND status = 'active' LIMIT 1`,
      )
      .bind(user.id)
      .first<{ coach_id: string }>();
    if (!connection) {
      return apiError(409, "The custom method requires a connected coach", { code: "no_coach_template" });
    }
    const [template, setup] = await Promise.all([
      dbGetTemplateForCoach(core, connection.coach_id),
      dbGetBudgetSetup(core, user.id),
    ]);
    if (!template || !template.isActive) {
      return apiError(409, "Your coach hasn't published their custom framework yet", { code: "no_coach_template" });
    }
    if (!setup || setup.budgetMethod !== "custom") {
      return badRequest("Custom setup hasn't been started yet");
    }
    if (setup.monthlyIncomeCents === null) {
      return apiError(409, "Add your monthly income first", { code: "income_missing" });
    }

    const activeBuckets = template.buckets.filter((b) => !b.isArchived);
    const bucketById = new Map(activeBuckets.map((b) => [b.id, b]));
    const targetByBucket = new Map(parsed.data.targets.map((t) => [t.bucketId, t.targetValueCents]));

    for (const t of parsed.data.targets) {
      if (!bucketById.has(t.bucketId)) {
        return apiError(400, "One of the buckets no longer exists — reload and try again", { code: "targets_invalid" });
      }
    }
    // Every targeted (fixed/percentage) bucket needs a personalized target.
    for (const b of activeBuckets) {
      if (b.targetType !== "untargeted" && !targetByBucket.has(b.id)) {
        return apiError(400, `Set a target for "${b.name}"`, { code: "targets_invalid" });
      }
    }
    const allTargeted = activeBuckets.every((b) => b.targetType !== "untargeted");
    const assigned = [...targetByBucket.values()].reduce((sum, v) => sum + v, 0);
    if (allTargeted && assigned !== setup.monthlyIncomeCents) {
      return apiError(400, "Your bucket targets need to add up to exactly your income", { code: "allocation_mismatch" });
    }
    if (!allTargeted && assigned > setup.monthlyIncomeCents) {
      return apiError(400, "Your bucket targets can't add up to more than your income", { code: "allocation_mismatch" });
    }

    const alreadyComplete = !!setup.completedAt;
    const snapshot = buildTemplateSnapshot(template);
    await dbUpsertCustomClientSetup(core, user.id, template.id, snapshot);
    await dbReplaceBucketTargets(
      core,
      user.id,
      parsed.data.targets.map((t) => ({ bucketId: t.bucketId, targetValueCents: t.targetValueCents })),
    );
    await dbUpsertBudgetSetup(core, user.id, {
      budgetMethod: "custom",
      methodData:   { template_id: template.id, bucket_count: snapshot.buckets.length },
      ...(alreadyComplete ? {} : { completedAt: new Date().toISOString() }),
    });

    let migrationCompletion = false;
    if (!alreadyComplete) {
      migrationCompletion = await recordMigrationCompletionIfAny(core, env, user.id, "custom");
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
      metadata: {
        method:       "custom",
        template_id:  template.id,
        bucket_count: snapshot.buckets.length,
        repeat:       alreadyComplete,
        migration:    migrationCompletion,
      },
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
