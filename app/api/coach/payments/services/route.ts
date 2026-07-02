/**
 * Coach payment SERVICES (reusable offerings) REST mirror.
 *
 *   GET  /api/coach/payments/services  → the coach's active services
 *   POST /api/coach/payments/services  → create or update a service
 *
 * Mirrors the web Server Actions in
 * `app/(coach)/coach/payments/payments.actions.ts`; both call the shared
 * lib/mutations/coach-payments helpers. Coach/admin only.
 *
 * v1 is TRACK-ONLY (docs/coach-payments-v1-design.md). Stable error codes:
 * COACH_PAYMENT_ERROR_CODES (lib/api/errors.ts).
 */

import { NextResponse, type NextRequest } from "next/server";
import { getApiUser } from "@/lib/auth/api-user";
import { getEnvAsync } from "@/lib/cf-context";
import { validateBody } from "@/lib/validate";
import { unauthorized, apiError, serverError } from "@/lib/api-error";
import { dbListCoachServices, dbSaveCoachService } from "@/lib/mutations/coach-payments";
import { saveCoachServiceSchema } from "@/lib/coach/payment-schemas";
import { coachCanUsePayments } from "@/lib/coach/payments-access";
import { COACH_PAYMENT_ERROR_CODES } from "@/lib/api/errors";
import { COACH_PAYMENT_ERROR_STATUS, COACH_PAYMENT_ERROR_COPY } from "@/lib/coach/payment-errors";
import { logger } from "@/lib/log";
import type {
  CoachServicesResponse,
  CoachServiceResponse,
} from "@/schemas/api/responses";

const log = logger.child({ module: "api.coach.payments.services" });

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

export async function GET() {
  const coach = await requireCoach();
  if (!coach) return unauthorized();
  try {
    const services = await dbListCoachServices(coach.id);
    return NextResponse.json({ services } satisfies CoachServicesResponse);
  } catch (err) {
    log.error("list_services_failed", { coachId: coach.id, err });
    return serverError();
  }
}

export async function POST(req: NextRequest) {
  const coach = await requireCoach();
  if (!coach) return unauthorized();

  // Plan-tier gate: managing billable services is a Pro-plan feature (v1).
  if (!(await coachCanUsePayments(coach.id))) {
    const code = COACH_PAYMENT_ERROR_CODES.paymentsNotOnPlan;
    return apiError(COACH_PAYMENT_ERROR_STATUS[code], COACH_PAYMENT_ERROR_COPY[code], { code });
  }

  const parsed = await validateBody(req, saveCoachServiceSchema);
  if (!parsed.ok) return parsed.response;

  try {
    const result = await dbSaveCoachService({ coachId: coach.id, ...parsed.data });
    if (!result.ok) {
      return apiError(COACH_PAYMENT_ERROR_STATUS[result.code], COACH_PAYMENT_ERROR_COPY[result.code], { code: result.code });
    }
    const body: CoachServiceResponse = result.data;
    return NextResponse.json(body, { status: parsed.data.id ? 200 : 201 });
  } catch (err) {
    log.error("save_service_failed", { coachId: coach.id, err });
    return serverError();
  }
}
