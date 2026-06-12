/**
 * GET/POST /api/onboarding/method — the consumer budget-method picker.
 *
 * GET returns every method card (implemented + "coming soon"), flagged
 * available per the rollout gate, plus the coach's recommendation when the
 * client's coach allows choice. POST records the selection by creating the
 * budget_setup row (completed_at NULL) so the chosen method's flow picks it
 * up; the client then navigates to /app/onboarding/<method>.
 *
 * A selection is rejected when the client's method is already locked by a
 * coach (override, or coach default without client choice) — the picker UI
 * never shows in that case, but the API enforces it too.
 */

import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { getApiUser } from "@/lib/auth/api-user";
import { getEnvAsync } from "@/lib/cf-context";
import { apiError, unauthorized, badRequest, serverError } from "@/lib/api-error";
import { jsonPrivate } from "@/lib/http-cache";
import { auditAction } from "@/lib/audit";
import { logger } from "@/lib/log";
import { openWriteSession, flushBookmark } from "@/lib/db/server-session";
import { dbUpsertBudgetSetup } from "@/lib/budget-methods/setup";
import { resolveClientBudgetMethodDetailed } from "@/lib/budget-methods/resolve";
import { customAvailableForClient, getAvailableBudgetMethods } from "@/lib/budget-methods/availability";
import { BUDGET_METHODS, BUDGET_METHOD_INFO } from "@/lib/budget-methods/types";
import type { MethodPickerResponse } from "@/schemas/api/responses";

const log = logger.child({ module: "api.onboarding.method" });

export async function GET() {
  const user = await getApiUser();
  if (!user) return unauthorized();

  try {
    const env = await getEnvAsync();
    const [available, resolved, customForClient] = await Promise.all([
      getAvailableBudgetMethods(env),
      resolveClientBudgetMethodDetailed(env, user.id),
      customAvailableForClient(env, user.id),
    ]);
    const body: MethodPickerResponse = {
      methods: BUDGET_METHODS.map((method) => ({
        method,
        name:        BUDGET_METHOD_INFO[method].name,
        description: BUDGET_METHOD_INFO[method].description,
        goodFor:     BUDGET_METHOD_INFO[method].goodFor,
        // Custom is coach-defined: it also needs a connected coach with an
        // active template, not just the rollout flag.
        available:   method === "custom" ? customForClient : available.includes(method),
      })),
      coachRecommended: resolved.allowClientChoice ? resolved.coachDefault : null,
    };
    return jsonPrivate(body);
  } catch (err) {
    log.error("get_failed", { userId: user.id, err });
    return serverError();
  }
}

const postSchema = z.object({
  budgetMethod: z.enum(BUDGET_METHODS),
});

export async function POST(req: NextRequest) {
  const user = await getApiUser();
  if (!user) return unauthorized();

  let raw: unknown;
  try { raw = await req.json(); } catch { return badRequest("Invalid JSON"); }
  const parsed = postSchema.safeParse(raw);
  if (!parsed.success) return badRequest("Invalid body", parsed.error.flatten());

  const env = await getEnvAsync();
  try {
    const [available, resolved] = await Promise.all([
      getAvailableBudgetMethods(env),
      resolveClientBudgetMethodDetailed(env, user.id),
    ]);
    if (!available.includes(parsed.data.budgetMethod)) {
      return apiError(400, "That method isn't available yet", { code: "method_unavailable" });
    }
    if (parsed.data.budgetMethod === "custom" && !(await customAvailableForClient(env, user.id))) {
      return apiError(400, "The custom method requires a coach with a published framework", { code: "method_unavailable" });
    }
    if (!resolved.allowClientChoice) {
      return apiError(403, "Your coach has chosen your budgeting method", { code: "method_locked" });
    }
    if (resolved.setupComplete) {
      return apiError(409, "Budget setup is already complete", { code: "already_complete" });
    }

    const core = openWriteSession(env.DB_CORE);
    await dbUpsertBudgetSetup(core, user.id, { budgetMethod: parsed.data.budgetMethod });
    void auditAction({
      userId:       user.id,
      action:       "budget_setup.method.selected",
      resourceType: "budget_setup",
      success:      true,
      metadata:     { method: parsed.data.budgetMethod },
    });
    await flushBookmark(core);
    return NextResponse.json({ saved: true, budgetMethod: parsed.data.budgetMethod });
  } catch (err) {
    log.error("save_failed", { userId: user.id, err });
    return serverError();
  }
}
