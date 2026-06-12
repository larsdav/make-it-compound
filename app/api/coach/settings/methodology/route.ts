/**
 * GET/POST /api/coach/settings/methodology — the coach's default budget
 * method for new clients + whether clients may choose their own.
 *
 * GET returns the saved settings (defaults when no row) plus the
 * flag-filtered list of methods currently open for new setup, so the
 * settings UI can disable unavailable options.
 *
 * POST upserts coach_settings. The default may only be set to an AVAILABLE
 * method (you can't default new clients onto a flag-disabled or
 * not-yet-implemented method). Changing the default does NOT cascade —
 * existing clients keep their method (resolution order in
 * lib/budget-methods/resolve.ts).
 */

import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { getApiUser } from "@/lib/auth/api-user";
import { getEnvAsync } from "@/lib/cf-context";
import { apiError, unauthorized, forbidden, badRequest, serverError } from "@/lib/api-error";
import { jsonPrivate } from "@/lib/http-cache";
import { auditAction } from "@/lib/audit";
import { logger } from "@/lib/log";
import { openWriteSession, flushBookmark } from "@/lib/db/server-session";
import { dbGetCoachSettings, dbUpsertCoachSettings } from "@/lib/budget-methods/coach-settings";
import { coachHasActiveCustomTemplate, getAvailableBudgetMethods } from "@/lib/budget-methods/availability";
import { BUDGET_METHODS } from "@/lib/budget-methods/types";
import type { CoachMethodologySettingsResponse } from "@/schemas/api/responses";

const log = logger.child({ module: "api.coach.settings.methodology" });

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

export async function GET() {
  const user = await getApiUser();
  if (!user) return unauthorized();
  const coach = await requireCoach();
  if (!coach) return forbidden();

  try {
    const env = await getEnvAsync();
    const [settings, available] = await Promise.all([
      dbGetCoachSettings(env.DB_CORE, coach.id),
      getAvailableBudgetMethods(env),
    ]);
    const body: CoachMethodologySettingsResponse = {
      defaultBudgetMethod: settings.defaultBudgetMethod,
      allowClientChoice:   settings.allowClientChoice,
      availableMethods:    available,
    };
    return jsonPrivate(body);
  } catch (err) {
    log.error("get_failed", { userId: user.id, err });
    return serverError();
  }
}

const postSchema = z.object({
  defaultBudgetMethod: z.enum(BUDGET_METHODS),
  allowClientChoice:   z.boolean(),
});

export async function POST(req: NextRequest) {
  const user = await getApiUser();
  if (!user) return unauthorized();
  const coach = await requireCoach();
  if (!coach) return forbidden();

  let raw: unknown;
  try { raw = await req.json(); } catch { return badRequest("Invalid JSON"); }
  const parsed = postSchema.safeParse(raw);
  if (!parsed.success) return badRequest("Invalid body", parsed.error.flatten());

  const env = await getEnvAsync();
  try {
    const available = await getAvailableBudgetMethods(env);
    if (!available.includes(parsed.data.defaultBudgetMethod)) {
      return apiError(400, "That method isn't available yet", { code: "method_unavailable" });
    }
    // Custom is coach-defined: an active template must exist before new
    // clients can be defaulted onto it.
    if (parsed.data.defaultBudgetMethod === "custom" && !(await coachHasActiveCustomTemplate(env, coach.id))) {
      return apiError(400, "Publish your custom framework before making it your default", { code: "method_unavailable" });
    }

    const core = openWriteSession(env.DB_CORE);
    await dbUpsertCoachSettings(core, coach.id, {
      defaultBudgetMethod: parsed.data.defaultBudgetMethod,
      allowClientChoice:   parsed.data.allowClientChoice,
    });
    void auditAction({
      userId:       coach.id,
      action:       "coach.settings.methodology.updated",
      resourceType: "coach_settings",
      resourceId:   coach.id,
      success:      true,
      metadata: {
        default_budget_method: parsed.data.defaultBudgetMethod,
        allow_client_choice:   parsed.data.allowClientChoice,
      },
    });
    await flushBookmark(core);
    return NextResponse.json({ saved: true });
  } catch (err) {
    log.error("save_failed", { userId: coach.id, err });
    return serverError();
  }
}
