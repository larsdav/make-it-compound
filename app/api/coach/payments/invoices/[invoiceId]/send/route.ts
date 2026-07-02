/**
 * POST /api/coach/payments/invoices/[invoiceId]/send — send or resend an
 * invoice (draft → sent + email + in-app/push notify). Coach/admin only,
 * scoped to the coach's own invoices. Mirrors `sendCoachInvoiceAction`.
 */

import { NextResponse } from "next/server";
import { getApiUser } from "@/lib/auth/api-user";
import { getEnvAsync } from "@/lib/cf-context";
import { unauthorized, apiError, serverError } from "@/lib/api-error";
import { dbSendCoachInvoice } from "@/lib/mutations/coach-payments";
import { coachCanUsePayments } from "@/lib/coach/payments-access";
import { COACH_PAYMENT_ERROR_CODES } from "@/lib/api/errors";
import { COACH_PAYMENT_ERROR_STATUS, COACH_PAYMENT_ERROR_COPY } from "@/lib/coach/payment-errors";
import { logger } from "@/lib/log";
import type { CoachInvoiceMutationResponse } from "@/schemas/api/responses";

const log = logger.child({ module: "api.coach.payments.invoices.send" });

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

export async function POST(
  _req: Request,
  ctx: { params: Promise<{ invoiceId: string }> },
) {
  const coach = await requireCoach();
  if (!coach) return unauthorized();

  // Plan-tier gate: sending a bill is a Pro-plan feature (v1).
  if (!(await coachCanUsePayments(coach.id))) {
    const code = COACH_PAYMENT_ERROR_CODES.paymentsNotOnPlan;
    return apiError(COACH_PAYMENT_ERROR_STATUS[code], COACH_PAYMENT_ERROR_COPY[code], { code });
  }

  const { invoiceId } = await ctx.params;

  try {
    const result = await dbSendCoachInvoice(coach.id, invoiceId);
    if (!result.ok) {
      return apiError(COACH_PAYMENT_ERROR_STATUS[result.code], COACH_PAYMENT_ERROR_COPY[result.code], { code: result.code });
    }
    return NextResponse.json({ invoice: result.data } satisfies CoachInvoiceMutationResponse);
  } catch (err) {
    log.error("send_invoice_failed", { coachId: coach.id, invoiceId, err });
    return serverError();
  }
}
