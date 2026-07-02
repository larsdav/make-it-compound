"use server";

/**
 * Web Server Actions for coach payments (invoicing — v1 track-only). Mirror the
 * REST routes under `/api/coach/payments/*`; both call the shared
 * lib/mutations/coach-payments helpers so web and mobile never diverge.
 *
 * Auth: resolve the coach from the session, gate on role IN (coach, admin).
 * Issue additionally requires an active connection to the target client
 * (assertCoachAccess). User-facing copy per stable code is shared with the REST
 * routes via lib/coach/payment-errors.
 */

import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/auth/server";
import { getEnvAsync } from "@/lib/cf-context";
import { assertCoachAccess } from "@/lib/coach/access";
import {
  dbSaveCoachService,
  dbArchiveCoachService,
  dbIssueCoachInvoice,
  dbSendCoachInvoice,
  dbMarkInvoicePaid,
  dbVoidCoachInvoice,
} from "@/lib/mutations/coach-payments";
import {
  saveCoachServiceSchema,
  issueCoachInvoiceSchema,
  type SaveCoachServiceRequest,
  type IssueCoachInvoiceRequest,
} from "@/lib/coach/payment-schemas";
import { COACH_PAYMENT_ERROR_COPY } from "@/lib/coach/payment-errors";
import { coachCanUsePayments } from "@/lib/coach/payments-access";
import { COACH_PAYMENT_ERROR_CODES, type CoachPaymentErrorCode } from "@/lib/api/errors";
import type {
  CoachServiceResponse,
  CoachInvoiceResponse,
} from "@/schemas/api/responses";

type ActionResult<T> =
  | { ok: true; data: T }
  | { ok: false; error: string; code?: CoachPaymentErrorCode };

/** Resolve the signed-in coach (role coach|admin), or an error result. */
async function authedCoach(): Promise<{ ok: true; coachId: string } | { ok: false; error: string }> {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return { ok: false, error: "Not signed in" };
  const env = await getEnvAsync();
  const profile = await env.DB_CORE
    .prepare("SELECT role FROM profiles WHERE id = ? LIMIT 1")
    .bind(user.id)
    .first<{ role: string | null }>();
  if (profile?.role !== "coach" && profile?.role !== "admin") {
    return { ok: false, error: "Coaches only" };
  }
  return { ok: true, coachId: user.id };
}

const fail = (code: CoachPaymentErrorCode): { ok: false; error: string; code: CoachPaymentErrorCode } =>
  ({ ok: false, error: COACH_PAYMENT_ERROR_COPY[code], code });

/**
 * Resolve the coach AND enforce the Pro-plan/feature gate — for the actions
 * that CREATE or SEND a bill (save-service, issue, send). Cleanup actions
 * (mark-paid, void) use the plain `authedCoach()` so a downgraded coach can
 * still close out existing invoices.
 */
async function authedPaymentsCoach():
  Promise<{ ok: true; coachId: string } | { ok: false; error: string; code?: CoachPaymentErrorCode }> {
  const auth = await authedCoach();
  if (!auth.ok) return auth;
  if (!(await coachCanUsePayments(auth.coachId))) {
    return fail(COACH_PAYMENT_ERROR_CODES.paymentsNotOnPlan);
  }
  return auth;
}

// ── Services ─────────────────────────────────────────────────────────────────

export async function saveCoachServiceAction(
  input: SaveCoachServiceRequest,
): Promise<ActionResult<CoachServiceResponse>> {
  const parsed = saveCoachServiceSchema.safeParse(input);
  if (!parsed.success) return { ok: false, error: parsed.error.issues[0]?.message ?? "Invalid input" };

  const auth = await authedPaymentsCoach();
  if (!auth.ok) return auth;

  const result = await dbSaveCoachService({ coachId: auth.coachId, ...parsed.data });
  if (!result.ok) return fail(result.code);

  revalidatePath("/coach/payments");
  return { ok: true, data: result.data };
}

export async function archiveCoachServiceAction(
  input: { serviceId: string },
): Promise<ActionResult<{ id: string }>> {
  const auth = await authedCoach();
  if (!auth.ok) return auth;

  const result = await dbArchiveCoachService(auth.coachId, input.serviceId);
  if (!result.ok) return fail(result.code);

  revalidatePath("/coach/payments");
  return { ok: true, data: result.data };
}

// ── Invoices ─────────────────────────────────────────────────────────────────

export async function issueCoachInvoiceAction(
  input: IssueCoachInvoiceRequest,
): Promise<ActionResult<CoachInvoiceResponse>> {
  const parsed = issueCoachInvoiceSchema.safeParse(input);
  if (!parsed.success) return { ok: false, error: parsed.error.issues[0]?.message ?? "Invalid input" };

  const auth = await authedPaymentsCoach();
  if (!auth.ok) return auth;

  const access = await assertCoachAccess(auth.coachId, parsed.data.clientUserId);
  if (!access.ok || access.isAdminBypass) return fail("not_connected_client" as CoachPaymentErrorCode);

  const result = await dbIssueCoachInvoice({
    coachId:      auth.coachId,
    clientUserId: parsed.data.clientUserId,
    serviceId:    parsed.data.serviceId ?? null,
    amountCents:  parsed.data.amountCents,
    currency:     parsed.data.currency,
    memo:         parsed.data.memo ?? null,
    payLinkUrl:   parsed.data.payLinkUrl ?? null,
    dueAt:        parsed.data.dueAt ?? null,
  });
  if (!result.ok) return fail(result.code);

  let invoice = result.data;
  if (parsed.data.send) {
    const sent = await dbSendCoachInvoice(auth.coachId, invoice.id);
    if (sent.ok) invoice = sent.data; // a send failure leaves the invoice issued; coach can retry
  }

  revalidatePath("/coach/payments");
  revalidatePath(`/coach/clients/${parsed.data.clientUserId}`);
  return { ok: true, data: invoice };
}

export async function sendCoachInvoiceAction(
  input: { invoiceId: string },
): Promise<ActionResult<CoachInvoiceResponse>> {
  const auth = await authedPaymentsCoach();
  if (!auth.ok) return auth;

  const result = await dbSendCoachInvoice(auth.coachId, input.invoiceId);
  if (!result.ok) return fail(result.code);

  revalidatePath("/coach/payments");
  return { ok: true, data: result.data };
}

export async function markInvoicePaidAction(
  input: { invoiceId: string },
): Promise<ActionResult<CoachInvoiceResponse>> {
  const auth = await authedCoach();
  if (!auth.ok) return auth;

  const result = await dbMarkInvoicePaid(auth.coachId, input.invoiceId);
  if (!result.ok) return fail(result.code);

  revalidatePath("/coach/payments");
  return { ok: true, data: result.data };
}

export async function voidCoachInvoiceAction(
  input: { invoiceId: string },
): Promise<ActionResult<CoachInvoiceResponse>> {
  const auth = await authedCoach();
  if (!auth.ok) return auth;

  const result = await dbVoidCoachInvoice(auth.coachId, input.invoiceId);
  if (!result.ok) return fail(result.code);

  revalidatePath("/coach/payments");
  return { ok: true, data: result.data };
}
