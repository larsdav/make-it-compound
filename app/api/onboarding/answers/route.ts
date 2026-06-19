/**
 * POST /api/onboarding/answers — mobile mirror of the web wizard's profile
 * step survey (saveOnboardingAnswers Server Action).
 *
 * Body: { monthlyTakeHome, biggestStress, emergencyFundStatus }. Upserts
 * `onboarding_answers` (one row per user) and mirrors the income onto
 * `profiles.monthly_income_cents` via the shared dbSaveOnboardingAnswers
 * helper, so web and mobile write identical rows. The First-Insight engine and
 * weekly Budget Health Score read these answers.
 *
 * Name / household size / income are written separately via PATCH /api/profile;
 * this route only persists the two survey questions (+ income mirror).
 */

import { NextResponse, type NextRequest } from "next/server";
import { getApiUser } from "@/lib/auth/api-user";
import { getEnvAsync } from "@/lib/cf-context";
import { unauthorized, badRequest, serverError } from "@/lib/api-error";
import { auditAction } from "@/lib/audit";
import { logger } from "@/lib/log";
import { openWriteSession, flushBookmark } from "@/lib/db/server-session";
import { dbSaveOnboardingAnswers } from "@/lib/mutations";
import { onboardingAnswersSchema } from "@/schemas/domain/lifecycle";

const log = logger.child({ module: "api.onboarding.answers" });

export async function POST(req: NextRequest) {
  const user = await getApiUser();
  if (!user) return unauthorized();

  let raw: unknown;
  try { raw = await req.json(); } catch { return badRequest("Invalid JSON"); }
  const parsed = onboardingAnswersSchema.safeParse(raw);
  if (!parsed.success) return badRequest("Invalid body", parsed.error.flatten());

  const env  = await getEnvAsync();
  const core = openWriteSession(env.DB_CORE);
  try {
    await dbSaveOnboardingAnswers(core, user.id, parsed.data);
    await flushBookmark(core);
  } catch (err) {
    log.error("save_failed", { userId: user.id, err });
    return serverError();
  }

  void auditAction({
    userId:       user.id,
    action:       "onboarding.answers_saved",
    resourceType: "profile",
    resourceId:   user.id,
    success:      true,
    metadata: {
      biggest_stress:        parsed.data.biggestStress,
      emergency_fund_status: parsed.data.emergencyFundStatus,
    },
  });

  return NextResponse.json({ ok: true });
}
