/**
 * GET /api/onboarding/custom/template — custom setup, screens 3–4 data: the
 * client's coach's ACTIVE template framed for onboarding (name, description,
 * non-archived buckets with the coach's targets) plus resume state (saved
 * income + any already-saved personalized targets).
 *
 * 409 `no_coach_template` when the client has no active coach connection or
 * the coach has no active custom template — the flow can't proceed (stable
 * code; the page-level gate redirects to the method picker on the same
 * condition).
 */

import { getApiUser } from "@/lib/auth/api-user";
import { getEnvAsync } from "@/lib/cf-context";
import { apiError, unauthorized, serverError } from "@/lib/api-error";
import { jsonPrivate } from "@/lib/http-cache";
import { logger } from "@/lib/log";
import { dbGetBudgetSetup } from "@/lib/budget-methods/setup";
import { dbGetTemplateForCoach } from "@/lib/budget-methods/custom/templates";
import { dbGetBucketTargets } from "@/lib/budget-methods/custom/setup";
import { resolveProfileTakeHomeCents } from "@/lib/budget-methods/income";
import type { CustomSetupStateResponse } from "@/schemas/api/responses";

const log = logger.child({ module: "api.onboarding.custom.template" });

export async function GET() {
  const user = await getApiUser();
  if (!user) return unauthorized();

  try {
    const env = await getEnvAsync();
    const connection = await env.DB_CORE
      .prepare(
        `SELECT coach_id FROM coach_connections
         WHERE customer_id = ? AND status = 'active' LIMIT 1`,
      )
      .bind(user.id)
      .first<{ coach_id: string }>();
    if (!connection) {
      return apiError(409, "The custom method requires a connected coach", { code: "no_coach_template" });
    }

    const [template, setup, targets, coachProfile] = await Promise.all([
      dbGetTemplateForCoach(env.DB_CORE, connection.coach_id),
      dbGetBudgetSetup(env.DB_CORE, user.id),
      dbGetBucketTargets(env.DB_CORE, user.id),
      env.DB_CORE
        .prepare("SELECT display_name FROM coach_profiles WHERE id = ? LIMIT 1")
        .bind(connection.coach_id)
        .first<{ display_name: string | null }>(),
    ]);
    if (!template || !template.isActive) {
      return apiError(409, "Your coach hasn't published their custom framework yet", { code: "no_coach_template" });
    }

    // No setup row yet (fresh entry into the flow): prefill the income step
    // from the household-summed profile take-home when set; either way tell
    // the flow when income is profile-synced so the input renders read-only.
    const profileTakeHome = setup ? null : await resolveProfileTakeHomeCents(env.DB_CORE, user.id);

    const body: CustomSetupStateResponse = {
      templateName:        template.name,
      templateDescription: template.description,
      coachName:           coachProfile?.display_name ?? null,
      monthlyIncomeCents:      setup?.monthlyIncomeCents ?? profileTakeHome,
      incomeSyncedFromProfile: setup ? setup.incomeSource === "profile" : profileTakeHome !== null,
      buckets: template.buckets
        .filter((b) => !b.isArchived)
        .map((b) => ({
          id:                  b.id,
          name:                b.name,
          description:         b.description,
          targetType:          b.targetType,
          targetValue:         b.targetValue,
          exampleTransactions: b.exampleTransactions,
          colorRamp:           b.colorRamp,
          sortOrder:           b.sortOrder,
          archived:            false,
        })),
      existingTargets: [...targets].map(([bucketId, targetValueCents]) => ({ bucketId, targetValueCents })),
    };
    return jsonPrivate(body);
  } catch (err) {
    log.error("get_failed", { userId: user.id, err });
    return serverError();
  }
}
