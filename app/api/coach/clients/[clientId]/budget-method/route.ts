/**
 * POST /api/coach/clients/[clientId]/budget-method — per-client method
 * override on the coach connection.
 *
 * Body: { budgetMethod, forceReset? }.
 *
 * Sets coach_connections.budget_method (resolution order in
 * lib/budget-methods/resolve.ts). Changing the method does NOT touch the
 * client's existing budget_setup row unless forceReset is true — then the
 * setup is soft-reset (completed_at = NULL, method_data cleared, method
 * re-pointed) while fixed_bills / sinking_funds / zero_based_categories rows
 * are KEPT as useful raw data, and the client is emailed that their setup
 * needs redoing. This is the ONE sanctioned coach write to budget_setup
 * (specs/budget-methods.md) — it is explicit, audited, and emailed.
 *
 * Gate: real active coach connection only (admin bypass refused), matching
 * the other coach client routes.
 */

import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { getApiUser } from "@/lib/auth/api-user";
import { getEnvAsync } from "@/lib/cf-context";
import { apiError, unauthorized, notFound, badRequest, serverError } from "@/lib/api-error";
import { auditAction } from "@/lib/audit";
import { trackEvent } from "@/lib/analytics/events";
import { logger } from "@/lib/log";
import { openWriteSession, flushBookmark } from "@/lib/db/server-session";
import { assertCoachAccess, logCoachAccess } from "@/lib/coach/access";
import { dbGetBudgetSetup } from "@/lib/budget-methods/setup";
import { changeBudgetMethod } from "@/lib/budget-methods/method-change";
import { coachHasActiveCustomTemplate } from "@/lib/budget-methods/availability";
import { BUDGET_METHODS } from "@/lib/budget-methods/types";
import type { ClientBudgetMethodUpdateResponse } from "@/schemas/api/responses";

const log = logger.child({ module: "api.coach.client-budget-method" });

const bodySchema = z.object({
  budgetMethod: z.enum(BUDGET_METHODS),
  forceReset:   z.boolean().optional().default(false),
});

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
  const parsed = bodySchema.safeParse(raw);
  if (!parsed.success) return badRequest("Invalid body", parsed.error.flatten());
  const { budgetMethod, forceReset } = parsed.data;

  const env = await getEnvAsync();
  try {
    // Custom is coach-defined: the coach needs an active template first.
    if (budgetMethod === "custom" && !(await coachHasActiveCustomTemplate(env, user.id))) {
      return apiError(400, "Publish your custom framework before assigning it", { code: "method_unavailable" });
    }

    const core = openWriteSession(env.DB_CORE);
    const setup = await dbGetBudgetSetup(core, clientId);

    await core
      .prepare(
        `UPDATE coach_connections
         SET budget_method = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
         WHERE customer_id = ? AND coach_id = ? AND status = 'active'`,
      )
      .bind(budgetMethod, clientId, user.id)
      .run();

    let setupReset = false;
    if (forceReset && setup) {
      // Archive-and-replace (Sprint 5): the old setup row is archived with
      // reason 'coach_reset' (NOT client-restorable — restoring would bypass
      // the coach's decision), a history row is appended, and a fresh
      // incomplete row is created on the new method. The method's raw-data
      // tables are kept, as before.
      await changeBudgetMethod(core, clientId, budgetMethod, "coach", "coach_reset");
      setupReset = true;
      void notifyClientOfReset(clientId, user.id).catch((err) =>
        log.error("reset_email_failed", { clientId, err }),
      );
    }

    trackEvent(env, "coach.client_method_changed", {
      coach_id:    user.id,
      client_id:   clientId,
      from_method: setup?.budgetMethod ?? null,
      to_method:   budgetMethod,
      force_reset: setupReset,
    });
    if (setupReset) {
      // The override actually re-pointed the client's setup — record it in
      // the same method-change stream the client-initiated path feeds.
      trackEvent(env, "method.changed", {
        user_id:     clientId,
        from_method: setup?.budgetMethod ?? null,
        to_method:   budgetMethod,
        changed_by:  "coach",
        had_coach:   true,
      });
    }

    void auditAction({
      userId:       user.id,
      action:       "coach.client.budget_method.updated",
      resourceType: "coach_connection",
      resourceId:   clientId,
      success:      true,
      metadata: {
        budget_method:   budgetMethod,
        previous_method: setup?.budgetMethod ?? null,
        force_reset:     setupReset,
      },
    });
    void logCoachAccess({
      coachId:    user.id,
      customerId: clientId,
      action:     "budget_method.updated",
      metadata:   { budget_method: budgetMethod, force_reset: setupReset },
    });

    await flushBookmark(core);
    const body: ClientBudgetMethodUpdateResponse = { updated: true, setupReset, budgetMethod };
    return NextResponse.json(body);
  } catch (err) {
    log.error("update_failed", { userId: user.id, clientId, err });
    return serverError();
  }
}

async function notifyClientOfReset(clientId: string, coachId: string): Promise<void> {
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
  const { sendClientSetupResetEmail } = await import("@/lib/email");
  await sendClientSetupResetEmail({
    clientEmail: client.email,
    clientName:  client.full_name,
    coachName:   coach?.display_name ?? "Your coach",
  });
}
