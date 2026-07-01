/**
 * POST /api/coach/payments/invoices/[invoiceId]/paid — COACH-mark an invoice
 * paid (v1 track-only: the coach collected out-of-band and confirms here; no
 * processor writes this). Idempotent; a void/refunded invoice → 409
 * already_paid. Coach/admin only. Mirrors `markInvoicePaidAction`.
 */

import { NextResponse } from "next/server";
import { getApiUser } from "@/lib/auth/api-user";
import { getEnvAsync } from "@/lib/cf-context";
import { unauthorized, apiError, serverError } from "@/lib/api-error";
import { dbMarkInvoicePaid } from "@/lib/mutations/coach-payments";
import { COACH_PAYMENT_ERROR_STATUS, COACH_PAYMENT_ERROR_COPY } from "@/lib/coach/payment-errors";
import { logger } from "@/lib/log";
import type { CoachInvoiceMutationResponse } from "@/schemas/api/responses";

const log = logger.child({ module: "api.coach.payments.invoices.paid" });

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
  const { invoiceId } = await ctx.params;

  try {
    const result = await dbMarkInvoicePaid(coach.id, invoiceId);
    if (!result.ok) {
      return apiError(COACH_PAYMENT_ERROR_STATUS[result.code], COACH_PAYMENT_ERROR_COPY[result.code], { code: result.code });
    }
    return NextResponse.json({ invoice: result.data } satisfies CoachInvoiceMutationResponse);
  } catch (err) {
    log.error("mark_paid_failed", { coachId: coach.id, invoiceId, err });
    return serverError();
  }
}
