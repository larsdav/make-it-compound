/**
 * GET /api/planning/settings — the household's FIRE-plan settings (defaults
 *     when nothing is saved yet) + the caller's birth year.
 * PUT /api/planning/settings — patch-upsert. Any household member may edit
 *     (goals shared-resource rule); birthYear writes the CALLER's profile
 *     only. REST-only (no Server-Action twin, the receipts rule) — web and
 *     mobile both call this.
 *
 * Plus-gated (402 `plus_required`) — /app/plan is a Compound Plus surface.
 * Contract: specs/financial-planning.md §FIRE plan.
 */

import { NextResponse, type NextRequest } from "next/server";
import { getApiUser } from "@/lib/auth/api-user";
import { getEnvAsync } from "@/lib/cf-context";
import { apiError, unauthorized, badRequest, serverError } from "@/lib/api-error";
import { jsonPrivate } from "@/lib/http-cache";
import { logger } from "@/lib/log";
import { track } from "@/lib/analytics/track";
import { planningSettingsPutSchema } from "@/schemas/domain/planning";
import {
  getPlanningSettings,
  upsertPlanningSettings,
  setBirthYear,
} from "@/lib/planning/settings";
import { isPlusTier, PLUS_REQUIRED_CODE } from "@/lib/billing/tier";

const log = logger.child({ module: "api.planning.settings" });

export async function GET() {
  const user = await getApiUser();
  if (!user) return unauthorized();

  const env = await getEnvAsync();
  if (!(await isPlusTier(user.id, env))) {
    return apiError(402, "The FIRE plan is a Compound Plus feature.", { code: PLUS_REQUIRED_CODE });
  }

  try {
    const [settings, me] = await Promise.all([
      getPlanningSettings(user.id, env),
      env.DB_CORE
        .prepare(`SELECT birth_year FROM profiles WHERE id = ?`)
        .bind(user.id)
        .first<{ birth_year: number | null }>(),
    ]);
    return jsonPrivate({
      fireTargetCents:       settings.fireTargetCents,
      targetAge:             settings.targetAge,
      expectedRealReturnBps: settings.expectedRealReturnBps,
      swrBps:                settings.swrBps,
      waterfall:             settings.waterfall,
      birthYear:             me?.birth_year ?? null,
    });
  } catch (err) {
    log.error("planning_settings_read_failed", { userId: user.id, err });
    return serverError();
  }
}

export async function PUT(req: NextRequest) {
  const user = await getApiUser();
  if (!user) return unauthorized();

  const parsed = planningSettingsPutSchema.safeParse(await req.json().catch(() => ({})));
  if (!parsed.success) return badRequest("Invalid request", parsed.error.issues);
  const input = parsed.data;

  const env = await getEnvAsync();
  if (!(await isPlusTier(user.id, env))) {
    return apiError(402, "The FIRE plan is a Compound Plus feature.", { code: PLUS_REQUIRED_CODE });
  }

  try {
    const { birthYear, ...settingsPatch } = input;
    if (Object.keys(settingsPatch).length > 0) {
      await upsertPlanningSettings(user.id, env, settingsPatch);
    }
    if (birthYear !== undefined) {
      await setBirthYear(user.id, env, birthYear);
    }
    track(env, "plan_settings_updated", { userId: user.id });
    return NextResponse.json({ ok: true });
  } catch (err) {
    log.error("planning_settings_write_failed", { userId: user.id, err });
    return serverError();
  }
}
