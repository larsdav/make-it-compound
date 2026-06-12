/**
 * GET/POST /api/coach/settings/methodology/custom — the coach's custom-method
 * template (one active template per coach, Sprint 4).
 *
 * GET returns the template + buckets (null when not created yet).
 * POST upserts template + buckets atomically (one D1 batch). Bucket ids are
 * round-tripped so existing buckets keep their identity; buckets removed
 * from the payload are soft-archived when client mappings or personalized
 * targets reference them. Removing a bucket that clients actively use is a
 * two-step confirm (Gap 11): the first save returns 409 `buckets_in_use`
 * with per-bucket client counts in `issues`; re-POSTing with
 * `acknowledge_removals: true` proceeds (the buckets archive, clients keep
 * working off their snapshots and see the divergence banner).
 * Hard validation (2+ buckets, unique names, percentage sum ≤ 100, coherent
 * target values) rejects; soft issues (missing examples, similar names) come
 * back as `warnings`.
 *
 * Gate: coach/admin role.
 * Saving a template does NOT cascade onto existing clients — they keep their
 * setup snapshots (color_ramp excepted; it's read live, visual only).
 */

import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { getApiUser } from "@/lib/auth/api-user";
import { getEnvAsync } from "@/lib/cf-context";
import { apiError, unauthorized, forbidden, badRequest, serverError } from "@/lib/api-error";
import { jsonPrivate } from "@/lib/http-cache";
import { auditAction } from "@/lib/audit";
import { trackEvent } from "@/lib/analytics/events";
import { logger } from "@/lib/log";
import { openWriteSession, flushBookmark } from "@/lib/db/server-session";
import {
  customTemplateInputSchema,
  dbGetTemplateForCoach,
  dbUpsertTemplate,
  removedBucketsInUse,
  templateWarnings,
  validateTemplateInput,
  type CustomTemplateRow,
} from "@/lib/budget-methods/custom/templates";
import { markCoachOnboardingStep } from "@/lib/coach/onboarding";
import type { CoachCustomTemplateResponse } from "@/schemas/api/responses";

const log = logger.child({ module: "api.coach.settings.methodology.custom" });

const postBodySchema = customTemplateInputSchema.extend({
  /** Confirm removing buckets that clients actively use (Gap 11). */
  acknowledge_removals: z.boolean().default(false),
});

async function requireCoach(): Promise<{ id: string } | null> {
  const user = await getApiUser();
  if (!user) return null;
  const env = await getEnvAsync();
  const profile = await env.DB_CORE
    .prepare("SELECT role FROM profiles WHERE id = ? LIMIT 1")
    .bind(user.id)
    .first<{ role: string }>();
  if (profile?.role !== "coach" && profile?.role !== "admin") return null;
  return { id: user.id };
}

function toResponse(template: CustomTemplateRow | null, warnings?: string[]): CoachCustomTemplateResponse {
  return {
    template: template
      ? {
          id:          template.id,
          name:        template.name,
          description: template.description,
          isActive:    template.isActive,
          buckets: template.buckets.map((b) => ({
            id:                  b.id,
            name:                b.name,
            description:         b.description,
            targetType:          b.targetType,
            targetValue:         b.targetValue,
            exampleTransactions: b.exampleTransactions,
            colorRamp:           b.colorRamp,
            sortOrder:           b.sortOrder,
            archived:            b.isArchived,
          })),
        }
      : null,
    warnings,
  };
}

export async function GET() {
  const user = await getApiUser();
  if (!user) return unauthorized();
  const coach = await requireCoach();
  if (!coach) return forbidden();

  try {
    const env = await getEnvAsync();
    const template = await dbGetTemplateForCoach(env.DB_CORE, coach.id);
    return jsonPrivate(toResponse(template));
  } catch (err) {
    log.error("get_failed", { userId: user.id, err });
    return serverError();
  }
}

export async function POST(req: NextRequest) {
  const user = await getApiUser();
  if (!user) return unauthorized();
  const coach = await requireCoach();
  if (!coach) return forbidden();

  let raw: unknown;
  try { raw = await req.json(); } catch { return badRequest("Invalid JSON"); }
  const parsed = postBodySchema.safeParse(raw);
  if (!parsed.success) return badRequest("Invalid body", parsed.error.flatten());

  const issues = validateTemplateInput(parsed.data);
  if (issues.length > 0) {
    return apiError(400, issues[0]!.message, {
      code:   issues[0]!.code,
      issues: issues.map((i) => i.message),
    });
  }

  try {
    const env = await getEnvAsync();
    const core = openWriteSession(env.DB_CORE);

    // Removing buckets clients actively use needs an explicit confirm
    // (Gap 11) — surface who's affected before the save lands.
    const existing = await dbGetTemplateForCoach(core, coach.id);
    const inUse = await removedBucketsInUse(core, existing, parsed.data);
    if (inUse.length > 0 && !parsed.data.acknowledge_removals) {
      return apiError(409, "Some buckets you're removing are in use by clients", {
        code:   "buckets_in_use",
        issues: inUse.map((b) =>
          `${b.clientCount} client${b.clientCount === 1 ? " has" : "s have"} budget targets or transaction history for "${b.name}". Removing it will archive it for them — they may need to review their setup.`,
        ),
      });
    }

    const { templateId } = await dbUpsertTemplate(core, coach.id, parsed.data);
    // First template save completes the onboarding "create your custom
    // template" step (no-ops on every save after the first).
    void markCoachOnboardingStep(coach.id, "custom_template_created");
    if (existing) {
      trackEvent(env, "custom.template_updated", {
        coach_id:     coach.id,
        bucket_count: parsed.data.buckets.length,
      });
    } else {
      trackEvent(env, "custom.template_created", {
        coach_id:               coach.id,
        bucket_count:           parsed.data.buckets.length,
        has_percentage_targets: parsed.data.buckets.some((b) => b.target_type === "percentage"),
        has_fixed_targets:      parsed.data.buckets.some((b) => b.target_type === "fixed_amount"),
        has_untargeted_buckets: parsed.data.buckets.some((b) => b.target_type === "untargeted"),
      });
    }
    void auditAction({
      userId:       coach.id,
      action:       "coach.custom_method.updated",
      resourceType: "custom_method_template",
      resourceId:   templateId,
      success:      true,
      metadata: {
        bucket_count: parsed.data.buckets.length,
        is_active:    parsed.data.is_active,
        ...(inUse.length > 0
          ? { acknowledged_removals: inUse.map((b) => ({ name: b.name, client_count: b.clientCount })) }
          : {}),
      },
    });
    const saved = await dbGetTemplateForCoach(core, coach.id);
    await flushBookmark(core);
    return NextResponse.json(toResponse(saved, templateWarnings(parsed.data)));
  } catch (err) {
    log.error("save_failed", { userId: coach.id, err });
    return serverError();
  }
}
