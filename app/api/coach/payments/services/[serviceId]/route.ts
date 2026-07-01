/**
 * DELETE /api/coach/payments/services/[serviceId] — archive (soft-delete) a
 * service. Invoices reference services for history, so this never hard-deletes.
 * Idempotent. Coach/admin only. Mirrors `archiveCoachServiceAction`.
 */

import { NextResponse } from "next/server";
import { getApiUser } from "@/lib/auth/api-user";
import { getEnvAsync } from "@/lib/cf-context";
import { unauthorized, apiError, serverError } from "@/lib/api-error";
import { dbArchiveCoachService } from "@/lib/mutations/coach-payments";
import { COACH_PAYMENT_ERROR_STATUS, COACH_PAYMENT_ERROR_COPY } from "@/lib/coach/payment-errors";
import { logger } from "@/lib/log";

const log = logger.child({ module: "api.coach.payments.services.archive" });

async function requireCoach(): Promise<{ id: string } | null> {
  const user = await getApiUser();
  if (!user) return null;
  const env = await getEnvAsync();
  const profile = await env.DB_CORE
    .prepare("SELECT role FROM profiles WHERE id = ? LIMIT 1")
    .bind(user.id)
    .first<{ role: string | null }>();
  if (profile?.role !== "coach" && profile?.role !== "admin") return null;
  return { id: user.id };
}

export async function DELETE(
  _req: Request,
  ctx: { params: Promise<{ serviceId: string }> },
) {
  const coach = await requireCoach();
  if (!coach) return unauthorized();
  const { serviceId } = await ctx.params;

  try {
    const result = await dbArchiveCoachService(coach.id, serviceId);
    if (!result.ok) {
      return apiError(COACH_PAYMENT_ERROR_STATUS[result.code], COACH_PAYMENT_ERROR_COPY[result.code], { code: result.code });
    }
    return NextResponse.json({ archived: true, id: serviceId });
  } catch (err) {
    log.error("archive_service_failed", { coachId: coach.id, serviceId, err });
    return serverError();
  }
}
