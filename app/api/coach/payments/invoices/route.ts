/**
 * Coach INVOICES REST mirror.
 *
 *   GET  /api/coach/payments/invoices  → the coach's invoices (dashboard)
 *   POST /api/coach/payments/invoices  → issue an invoice (optionally send now)
 *
 * Mirrors the web Server Actions in
 * `app/(coach)/coach/payments/payments.actions.ts`. Coach/admin only; issue
 * additionally requires an active connection to the target client
 * (assertCoachAccess) — the mutation helper re-checks it too.
 *
 * v1 TRACK-ONLY (docs/coach-payments-v1-design.md). Stable error codes:
 * COACH_PAYMENT_ERROR_CODES.
 */

import { NextResponse, type NextRequest } from "next/server";
import { getApiUser } from "@/lib/auth/api-user";
import { getEnvAsync } from "@/lib/cf-context";
import { validateBody } from "@/lib/validate";
import { unauthorized, notFound, apiError, serverError } from "@/lib/api-error";
import { assertCoachAccess } from "@/lib/coach/access";
import { dbListCoachInvoices, dbIssueCoachInvoice, dbSendCoachInvoice } from "@/lib/mutations/coach-payments";
import { issueCoachInvoiceSchema } from "@/lib/coach/payment-schemas";
import { coachCanUsePayments } from "@/lib/coach/payments-access";
import { COACH_PAYMENT_ERROR_CODES } from "@/lib/api/errors";
import { COACH_PAYMENT_ERROR_STATUS, COACH_PAYMENT_ERROR_COPY } from "@/lib/coach/payment-errors";
import { logger } from "@/lib/log";
import type {
  CoachInvoicesResponse,
  CoachInvoiceMutationResponse,
} from "@/schemas/api/responses";

const log = logger.child({ module: "api.coach.payments.invoices" });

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
    const invoices = await dbListCoachInvoices(coach.id);
    return NextResponse.json({ invoices } satisfies CoachInvoicesResponse);
  } catch (err) {
    log.error("list_invoices_failed", { coachId: coach.id, err });
    return serverError();
  }
}

export async function POST(req: NextRequest) {
  const coach = await requireCoach();
  if (!coach) return unauthorized();

  // Plan-tier gate: issuing a bill is a Pro-plan feature (v1). Listing above is
  // deliberately ungated so a downgraded coach can still see existing invoices.
  if (!(await coachCanUsePayments(coach.id))) {
    const code = COACH_PAYMENT_ERROR_CODES.paymentsNotOnPlan;
    return apiError(COACH_PAYMENT_ERROR_STATUS[code], COACH_PAYMENT_ERROR_COPY[code], { code });
  }

  const parsed = await validateBody(req, issueCoachInvoiceSchema);
  if (!parsed.ok) return parsed.response;

  // Active-connection gate (admins can't issue — the money relationship is the
  // coach's). The mutation helper re-checks, but fail fast here with a 404.
  const access = await assertCoachAccess(coach.id, parsed.data.clientUserId);
  if (!access.ok || access.isAdminBypass) return notFound();

  try {
    const result = await dbIssueCoachInvoice({
      coachId:      coach.id,
      clientUserId: parsed.data.clientUserId,
      serviceId:    parsed.data.serviceId ?? null,
      amountCents:  parsed.data.amountCents,
      currency:     parsed.data.currency,
      memo:         parsed.data.memo ?? null,
      payLinkUrl:   parsed.data.payLinkUrl ?? null,
      dueAt:        parsed.data.dueAt ?? null,
    });
    if (!result.ok) {
      return apiError(COACH_PAYMENT_ERROR_STATUS[result.code], COACH_PAYMENT_ERROR_COPY[result.code], { code: result.code });
    }

    // Send-on-issue: draft → sent + email + notify. A send failure doesn't undo
    // the issued invoice — return the issued row and let the coach retry send.
    let invoice = result.data;
    if (parsed.data.send) {
      const sent = await dbSendCoachInvoice(coach.id, invoice.id);
      if (sent.ok) invoice = sent.data;
      else log.error("send_on_issue_failed", { coachId: coach.id, invoiceId: invoice.id, code: sent.code });
    }

    const body: CoachInvoiceMutationResponse = { invoice };
    return NextResponse.json(body, { status: 201 });
  } catch (err) {
    log.error("issue_invoice_failed", { coachId: coach.id, err });
    return serverError();
  }
}
