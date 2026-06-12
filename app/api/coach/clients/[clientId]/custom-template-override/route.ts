/**
 * POST /api/coach/clients/[clientId]/custom-template-override — per-client
 * customization of the custom-method template (Sprint 4).
 *
 * Body: the full template + buckets shape (same validation as the global
 * template endpoint). The write rewrites custom_method_client_setup.
 * template_snapshot for THIS client only — the coach's global template is
 * untouched. Buckets removed from the payload that have mappings stay in the
 * snapshot as archived ("Archived bucket" label); the client's personalized
 * targets survive for buckets whose target definition didn't change and are
 * cleared where the coach changed it (so the coach's new target takes
 * effect).
 *
 * Side effects (both fire-and-forget): the client's last 30 days of
 * non-manual mappings are recategorized against the new buckets
 * (source='override-recat'), and the client is emailed that their coach
 * updated their setup. Audit log carries the bucket-level diff.
 *
 * Gate: real active coach connection only (admin bypass refused), and the
 * client must already be on the custom method.
 */

import { NextResponse, type NextRequest } from "next/server";
import { getApiUser } from "@/lib/auth/api-user";
import { getEnvAsync } from "@/lib/cf-context";
import { apiError, unauthorized, notFound, badRequest, serverError } from "@/lib/api-error";
import { auditAction } from "@/lib/audit";
import { trackEvent } from "@/lib/analytics/events";
import { logger } from "@/lib/log";
import { openWriteSession, flushBookmark } from "@/lib/db/server-session";
import { assertCoachAccess, logCoachAccess } from "@/lib/coach/access";
import { dbUpsertBudgetSetup } from "@/lib/budget-methods/setup";
import {
  customTemplateInputSchema,
  validateTemplateInput,
} from "@/lib/budget-methods/custom/templates";
import {
  dbGetCustomClientSetup,
  dbUpsertCustomClientSetup,
  templateSnapshotSchema,
  type SnapshotBucket,
  type TemplateSnapshot,
} from "@/lib/budget-methods/custom/setup";
import { recategorizeRecentTransactions } from "@/lib/budget-methods/custom/recategorize";
import type { CustomTemplateOverrideResponse } from "@/schemas/api/responses";

const log = logger.child({ module: "api.coach.custom-template-override" });

export async function POST(
  req: NextRequest,
  ctx: { params: Promise<{ clientId: string }> },
) {
  const { clientId } = await ctx.params;
  const user = await getApiUser();
  if (!user) return unauthorized();

  const access = await assertCoachAccess(user.id, clientId);
  if (!access.ok || access.isAdminBypass) return notFound();

  let raw: unknown;
  try { raw = await req.json(); } catch { return badRequest("Invalid JSON"); }
  const parsed = customTemplateInputSchema.safeParse(raw);
  if (!parsed.success) return badRequest("Invalid body", parsed.error.flatten());
  const issues = validateTemplateInput(parsed.data);
  if (issues.length > 0) {
    return apiError(400, issues[0]!.message, {
      code:   issues[0]!.code,
      issues: issues.map((i) => i.message),
    });
  }

  const env  = await getEnvAsync();
  const core = openWriteSession(env.DB_CORE);
  try {
    const existing = await dbGetCustomClientSetup(core, clientId);
    if (!existing) {
      return apiError(409, "This client hasn't completed custom setup yet", { code: "setup_not_found" });
    }

    const oldById = new Map(existing.snapshot.buckets.map((b) => [b.id, b]));
    const incomingIds = new Set(parsed.data.buckets.map((b) => b.id).filter((id): id is string => !!id));

    const nextBuckets: SnapshotBucket[] = parsed.data.buckets.map((b, i) => ({
      id:                   b.id ?? crypto.randomUUID(),
      name:                 b.name,
      description:          b.description?.trim() || null,
      target_type:          b.target_type,
      target_value:         b.target_type === "untargeted" ? null : b.target_value ?? null,
      example_transactions: b.example_transactions,
      color_ramp:           b.color_ramp,
      sort_order:           i,
      archived:             false,
      // Buckets the override ADDS exist only in this snapshot — mark them so
      // the stale-bucket check never compares them against the live template.
      origin:               (b.id && oldById.get(b.id)?.origin) || "override",
    }));

    // Removed buckets with mappings stay in the snapshot as archived so
    // historical transaction labels keep resolving.
    const removed = existing.snapshot.buckets.filter((b) => !incomingIds.has(b.id) && !b.archived);
    if (removed.length > 0) {
      const ph = removed.map(() => "?").join(",");
      const { results } = await core
        .prepare(
          `SELECT DISTINCT bucket_id FROM custom_method_mappings
           WHERE user_id = ? AND bucket_id IN (${ph})`,
        )
        .bind(clientId, ...removed.map((b) => b.id))
        .all<{ bucket_id: string }>();
      const withMappings = new Set((results ?? []).map((r) => r.bucket_id));
      for (const b of removed) {
        if (withMappings.has(b.id)) nextBuckets.push({ ...b, archived: true });
      }
    }
    // Previously-archived buckets carry forward unchanged.
    for (const b of existing.snapshot.buckets) {
      if (b.archived && !incomingIds.has(b.id)) nextBuckets.push(b);
    }

    const snapshot: TemplateSnapshot = templateSnapshotSchema.parse({
      template_id: existing.templateId,
      name:        parsed.data.name,
      description: parsed.data.description.trim() || null,
      buckets:     nextBuckets,
      snapshot_at: new Date().toISOString(),
    });

    await dbUpsertCustomClientSetup(core, clientId, existing.templateId, snapshot);

    // Clear the client's personalized targets where the coach changed the
    // bucket's target definition — the new coach target takes effect; the
    // rest of the client's personal targets survive.
    const changedTargetIds = nextBuckets
      .filter((b) => {
        const old = oldById.get(b.id);
        return old && (old.target_type !== b.target_type || old.target_value !== b.target_value);
      })
      .map((b) => b.id);
    if (changedTargetIds.length > 0) {
      const ph = changedTargetIds.map(() => "?").join(",");
      await core
        .prepare(`DELETE FROM custom_method_bucket_targets WHERE user_id = ? AND bucket_id IN (${ph})`)
        .bind(clientId, ...changedTargetIds)
        .run();
    }

    await dbUpsertBudgetSetup(core, clientId, {
      budgetMethod: "custom",
      methodData:   { template_id: existing.templateId, bucket_count: nextBuckets.filter((b) => !b.archived).length },
    });

    const activeIds = new Set(nextBuckets.filter((b) => !b.archived).map((b) => b.id));
    void auditAction({
      userId:       user.id,
      action:       "coach.custom_method.client_override",
      resourceType: "custom_method_client_setup",
      resourceId:   clientId,
      success:      true,
      metadata: {
        added_buckets:    nextBuckets.filter((b) => !b.archived && !oldById.has(b.id)).map((b) => b.name),
        removed_buckets:  existing.snapshot.buckets.filter((b) => !b.archived && !activeIds.has(b.id)).map((b) => b.name),
        targets_cleared:  changedTargetIds.length,
        bucket_count:     activeIds.size,
      },
    });
    void logCoachAccess({
      coachId:    user.id,
      customerId: clientId,
      action:     "custom_template.overridden",
      metadata:   { bucket_count: activeIds.size },
    });

    trackEvent(env, "custom.client_override_applied", {
      coach_id:  user.id,
      client_id: clientId,
    });
    await flushBookmark(core);

    // Background: re-judge the last 30 days against the new buckets, then
    // tell the client their coach updated their setup.
    void recategorizeRecentTransactions(env, clientId).catch((err) =>
      log.error("recategorize_failed", { clientId, err }),
    );
    void notifyClient(clientId, user.id).catch((err) =>
      log.error("client_notify_failed", { clientId, err }),
    );

    const body: CustomTemplateOverrideResponse = { saved: true, recategorizing: true };
    return NextResponse.json(body);
  } catch (err) {
    log.error("override_failed", { userId: user.id, clientId, err });
    return serverError();
  }
}

async function notifyClient(clientId: string, coachId: string): Promise<void> {
  const env = await getEnvAsync();
  const [client, coach] = await Promise.all([
    env.DB_CORE
      .prepare("SELECT full_name, email FROM profiles WHERE id = ? LIMIT 1")
      .bind(clientId)
      .first<{ full_name: string | null; email: string | null }>(),
    env.DB_CORE
      .prepare("SELECT display_name FROM coach_profiles WHERE id = ? LIMIT 1")
      .bind(coachId)
      .first<{ display_name: string }>(),
  ]);
  if (!client?.email) {
    log.warn("client_email_unavailable", { clientId });
    return;
  }
  const { sendClientTemplateUpdatedEmail } = await import("@/lib/email");
  await sendClientTemplateUpdatedEmail({
    clientEmail: client.email,
    clientName:  client.full_name,
    coachName:   coach?.display_name ?? "Your coach",
  });
}
