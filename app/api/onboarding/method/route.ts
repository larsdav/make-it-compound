/**
 * GET/POST /api/onboarding/method — the consumer budget-method picker.
 *
 * GET returns every method card (all four methods are live — Sprint 5
 * removed the rollout flags; only custom gates on the coach's active
 * template), plus the coach's recommendation when the client's coach allows
 * choice. POST records the selection by creating the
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
import { trackEvent } from "@/lib/analytics/events";
import { logger } from "@/lib/log";
import { openWriteSession, flushBookmark } from "@/lib/db/server-session";
import { dbUpsertBudgetSetup } from "@/lib/budget-methods/setup";
import { resolveClientBudgetMethodDetailed } from "@/lib/budget-methods/resolve";
import { customAvailableForClient, customAvailabilityForClient } from "@/lib/budget-methods/availability";
import { BUDGET_METHODS, BUDGET_METHOD_INFO, METHOD_PICKER_ORDER } from "@/lib/budget-methods/types";
import type { MethodPickerResponse } from "@/schemas/api/responses";
import { requireBudgetOwner } from "@/lib/budget-methods/household";
import { recordTermsAcceptanceIfMissing } from "@/lib/onboarding/complete";

const log = logger.child({ module: "api.onboarding.method" });

export async function GET() {
  const user = await getApiUser();
  if (!user) return unauthorized();

  try {
    const env = await getEnvAsync();
    const [resolved, customForClient] = await Promise.all([
      resolveClientBudgetMethodDetailed(env, user.id),
      customAvailabilityForClient(env, user.id),
    ]);
    const body: MethodPickerResponse = {
      // Complexity low → high (PYF first) — both clients render in payload
      // order, so the ordering ships from here.
      methods: METHOD_PICKER_ORDER.map((method) => ({
        method,
        name:        BUDGET_METHOD_INFO[method].name,
        description: BUDGET_METHOD_INFO[method].description,
        goodFor:     BUDGET_METHOD_INFO[method].goodFor,
        // All methods are live (Sprint 5 removed the rollout flags); custom
        // alone still needs a connected coach with an active template. The
        // reason ('requires_coach' | 'no_coach_template') drives the locked
        // card's copy on both clients.
        available:         method === "custom" ? customForClient.available : true,
        unavailableReason: method === "custom" ? customForClient.reason : null,
      })),
      coachRecommended: resolved.allowClientChoice ? resolved.coachDefault : null,
    };
    // Funnel top: the picker payload was served. Migration-path users see
    // the /app/welcome-back interstitial instead (tracked there); here a
    // coach default in play means the user arrived via a coach invite.
    trackEvent(env, "onboarding.method_picker_viewed", {
      user_id: user.id,
      source:  resolved.coachDefault ? "coach_invite" : "new_signup",
    });
    return jsonPrivate(body);
  } catch (err) {
    log.error("get_failed", { userId: user.id, err });
    return serverError();
  }
}

const postSchema = z.object({
  budgetMethod: z.enum(BUDGET_METHODS),
  // Mobile records the welcome-step Terms checkbox here (no separate
  // accept-terms step) so onboarding can complete ATOMICALLY when the method
  // setup flow finishes — keeping onboarding_completed_at from lagging
  // budget_setup.completed_at. Web omits it (consent already recorded at the
  // Accounts step before the picker).
  acceptedTerms: z.boolean().optional(),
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
  const parsed = postSchema.safeParse(raw);
  if (!parsed.success) return badRequest("Invalid body", parsed.error.flatten());

  const env = await getEnvAsync();
  try {
    const resolved = await resolveClientBudgetMethodDetailed(env, user.id);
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
    // Record the Terms acceptance now (mobile's welcome-step checkbox) so the
    // method `complete` route can finish onboarding atomically. Idempotent +
    // best-effort — never blocks method selection.
    if (parsed.data.acceptedTerms) {
      try {
        await recordTermsAcceptanceIfMissing(core, user.id, {
          ip:
            req.headers.get("cf-connecting-ip") ??
            req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ??
            null,
          ua: req.headers.get("user-agent")?.slice(0, 512) ?? null,
          surface: "mobile_method_selection",
        });
      } catch (err) {
        log.error("terms_record_failed", { userId: user.id, err });
      }
    }
    void auditAction({
      userId:       user.id,
      action:       "budget_setup.method.selected",
      resourceType: "budget_setup",
      success:      true,
      metadata:     { method: parsed.data.budgetMethod },
    });
    trackEvent(env, "onboarding.method_selected", {
      user_id: user.id,
      method:  parsed.data.budgetMethod,
      source:  resolved.coachDefault ? "coach_invite" : "new_signup",
    });
    await flushBookmark(core);
    return NextResponse.json({ saved: true, budgetMethod: parsed.data.budgetMethod });
  } catch (err) {
    log.error("save_failed", { userId: user.id, err });
    return serverError();
  }
}
