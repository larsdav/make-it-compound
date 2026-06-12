/**
 * POST /api/coach/clients/[clientId]/nudge
 *
 * Coach-initiated SETUP nudge — emails a connected client who hasn't
 * finished their budget setup, deep-linking into the setup flow. Distinct
 * from the dashboard's activity nudge (app/(coach)/coach/actions.ts), which
 * targets clients who have gone quiet.
 *
 * Rate limit: 1 per client per 72h, KV-backed (`nudge:{clientId}`) so it
 * holds across edge isolates. Hitting the limit returns 200 with
 * `{ sent: false, reason: 'rate_limited' }` — a stable code the UI branches
 * on to show the "Nudge sent recently" disabled state.
 */

import { NextResponse } from "next/server";
import { getApiUser } from "@/lib/auth/api-user";
import { getEnvAsync } from "@/lib/cf-context";
import { createAdminClient } from "@/lib/auth/admin";
import { unauthorized, notFound, serverError, apiError } from "@/lib/api-error";
import { assertCoachAccess } from "@/lib/coach/access";
import { rateLimitKv } from "@/lib/rate-limit";
import { auditAction } from "@/lib/audit";
import { trackEvent } from "@/lib/analytics/events";
import { dbGetBudgetSetup } from "@/lib/budget-methods/setup";
import { sendClientSetupNudgeEmail } from "@/lib/email";
import { logger } from "@/lib/log";
import type { SetupNudgeResponse } from "@/schemas/api/responses";

const log = logger.child({ module: "api.coach.client-nudge" });

const NUDGE_WINDOW_MS = 72 * 60 * 60 * 1000;

export async function POST(
  _req: Request,
  ctx: { params: Promise<{ clientId: string }> },
) {
  const { clientId } = await ctx.params;
  const user = await getApiUser();
  if (!user) return unauthorized();

  const access = await assertCoachAccess(user.id, clientId);
  if (!access.ok || access.isAdminBypass) return notFound();

  try {
    const env = await getEnvAsync();

    // A client who already finished setup shouldn't get "finish your setup".
    const setup = await dbGetBudgetSetup(env.DB_CORE, clientId);
    if (setup?.completedAt) {
      return apiError(409, "This client has already completed their setup", { code: "already_complete" });
    }

    const rl = await rateLimitKv(env.KV_CACHE, `nudge:${clientId}`, 1, NUDGE_WINDOW_MS);
    if (!rl.allowed) {
      trackEvent(env, "coach.nudge_sent", {
        coach_id: user.id, client_id: clientId, rate_limited: true,
      });
      const body: SetupNudgeResponse = { sent: false, reason: "rate_limited" };
      return NextResponse.json(body);
    }

    const admin = createAdminClient();
    const [coachRow, clientProfile, clientAuth] = await Promise.all([
      env.DB_CORE
        .prepare("SELECT full_name FROM profiles WHERE id = ? LIMIT 1")
        .bind(user.id)
        .first<{ full_name: string | null }>(),
      env.DB_CORE
        .prepare("SELECT full_name FROM profiles WHERE id = ? LIMIT 1")
        .bind(clientId)
        .first<{ full_name: string | null }>(),
      admin.auth.admin.getUserById(clientId).catch(() => null),
    ]);

    const clientEmail = clientAuth?.data?.user?.email;
    if (!clientEmail) {
      log.error("client_email_unavailable", { coachId: user.id, clientId });
      return serverError("Client email unavailable");
    }

    await sendClientSetupNudgeEmail({
      clientEmail,
      clientName: clientProfile?.full_name ?? null,
      coachName:  coachRow?.full_name ?? "Your coach",
    });

    trackEvent(env, "coach.nudge_sent", {
      coach_id: user.id, client_id: clientId, rate_limited: false,
    });
    void auditAction({
      userId:       user.id,
      action:       "coach.setup_nudge_sent",
      resourceType: "client",
      resourceId:   clientId,
      success:      true,
    });

    const body: SetupNudgeResponse = { sent: true };
    return NextResponse.json(body);
  } catch (err) {
    log.error("nudge_failed", { coachId: user.id, clientId, err });
    return serverError();
  }
}
