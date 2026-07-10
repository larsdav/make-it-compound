/**
 * Coach payments — shared write path (invoicing, v1 TRACK-ONLY).
 *
 * The single write path behind BOTH the web Server Actions
 * (`app/(coach)/.../payments.actions.ts`) and the REST mirrors
 * (`/api/coach/payments/*`). Per the web↔mobile parity contract, both clients
 * call through here so the side effects (notify + audit + analytics) can never
 * diverge.
 *
 * v1 does NOT process money (LOCKED decisions — docs/coach-payments-v1-design.md
 * §8). Compound only TRACKS invoice status (draft → sent → paid / void); the
 * coach collects out-of-band via their own payment link (`pay_link_url`). So:
 *   • "paid" is COACH-marked here (`dbMarkInvoicePaid`), not a webhook write.
 *   • `coach_invoices.billing_*_ref` stay NULL (reserved for the v2 sub-merchant
 *     upgrade — Braintree/PayPal Commerce Platform).
 *   • a `recurring` service means Compound auto-GENERATES a fresh invoice each
 *     cycle + reminds (see the generator in lib/coach/payments-recurring.ts),
 *     never processor auto-billing.
 *
 * RLS boundary (load-bearing): coaches are read-only over CLIENT data. These
 * objects are COACH-OWNED and client-REFERENCED (the sponsored_seats pattern) —
 * keyed by `coach_id` as the writer, `client_user_id` only a reference. The
 * client never gains a write path here; status is written by the coach action.
 *
 * Authorization is the CALLER's job — the action/route asserts the active
 * coach_connections row (`assertCoachAccess`) + coach role BEFORE calling in.
 * Issue additionally RE-checks the connection here (defence in depth for a
 * money event); the other mutations scope every query by `coach_id` so a coach
 * can only ever touch their own rows.
 *
 * Behavioral contract (when built): specs/coach-payments.md — this ships
 * change-coupled with docs/coach-payments-v1-design.md per governance.
 */

import { getEnvAsync } from "@/lib/cf-context";
import { auditAction } from "@/lib/audit";
import { track } from "@/lib/analytics/track";
import { notify } from "@/lib/notifications";
import { sendCoachInvoiceEmail } from "@/lib/email";
import { COACH_PAYMENT_ERROR_CODES, type CoachPaymentErrorCode } from "@/lib/api/errors";
import type {
  CoachServiceResponse,
  CoachInvoiceResponse,
} from "@/schemas/api/responses";
import { formatCurrency } from "@/packages/shared/utils/currency";
import { logger } from "@/lib/log";

const log = logger.child({ module: "mutations.coach-payments" });

// ── Result envelope ──────────────────────────────────────────────────────────

export type CoachPaymentResult<T> =
  | { ok: true; data: T }
  | { ok: false; code: CoachPaymentErrorCode };

const err = (code: CoachPaymentErrorCode): { ok: false; code: CoachPaymentErrorCode } =>
  ({ ok: false, code });

// ── Row shapes + row→wire mappers ────────────────────────────────────────────

interface ServiceRow {
  id: string;
  name: string;
  description: string | null;
  kind: "one_off" | "package" | "recurring";
  amount_cents: number;
  currency: string;
  recurring_interval: "month" | "year" | null;
  archived_at: string | null;
  created_at: string;
}

interface InvoiceRow {
  id: string;
  coach_id: string;
  client_user_id: string;
  service_id: string | null;
  status: "draft" | "sent" | "paid" | "overdue" | "void" | "refunded";
  amount_cents: number;
  currency: string;
  memo: string | null;
  pay_link_url: string | null;
  due_at: string | null;
  issued_at: string | null;
  paid_at: string | null;
  created_at: string;
  coach_name?: string | null;
  client_name?: string | null;
}

const SERVICE_COLS =
  "id, name, description, kind, amount_cents, currency, recurring_interval, archived_at, created_at";

const INVOICE_COLS =
  "id, coach_id, client_user_id, service_id, status, amount_cents, currency, memo, " +
  "pay_link_url, due_at, issued_at, paid_at, created_at";

function toService(r: ServiceRow): CoachServiceResponse {
  return {
    id:                r.id,
    name:              r.name,
    description:       r.description,
    kind:              r.kind,
    amountCents:       r.amount_cents,
    currency:          r.currency,
    recurringInterval: r.recurring_interval,
    archivedAt:        r.archived_at,
    createdAt:         r.created_at,
  };
}

/**
 * Map a raw invoice row to the wire shape, deriving `status='overdue'` at READ
 * time (design §6: no cron — a `sent` invoice past its `due_at` reads as
 * overdue; nothing is stored). The stored status is only ever
 * draft/sent/paid/void/refunded.
 */
function toInvoice(r: InvoiceRow): CoachInvoiceResponse {
  // Compare INSTANTS, not strings: due_at may carry a numeric UTC offset
  // (issueCoachInvoiceSchema permits `datetime({ offset: true })`, stored
  // verbatim), and a lexical compare against a 'Z' now-string is not
  // chronological for offset dates (e.g. '…T18:00+05:00' > '…T14:00Z' though
  // 13:00Z < 14:00Z). Parsing both to epoch ms is offset-correct.
  const overdue =
    r.status === "sent" && r.due_at != null && new Date(r.due_at).getTime() < Date.now();
  return {
    id:           r.id,
    coachId:      r.coach_id,
    clientUserId: r.client_user_id,
    serviceId:    r.service_id,
    status:       overdue ? "overdue" : r.status,
    amountCents:  r.amount_cents,
    currency:     r.currency,
    memo:         r.memo,
    payLinkUrl:   r.pay_link_url,
    dueAt:        r.due_at,
    issuedAt:     r.issued_at,
    paidAt:       r.paid_at,
    coachName:    r.coach_name ?? null,
    clientName:   r.client_name ?? null,
    createdAt:    r.created_at,
  };
}

/** Format integer cents in the invoice's currency — the shared cross-platform
 *  helper (packages/shared/utils/currency) already degrades gracefully on an
 *  unknown currency code instead of throwing. */
const formatMoney = (cents: number, currency: string): string =>
  formatCurrency(cents, { currency });

// ── Services ─────────────────────────────────────────────────────────────────

export interface SaveCoachServiceInput {
  /** Present → update that service (must belong to the coach); absent → create. */
  id?: string;
  coachId: string;
  name: string;
  description?: string | null;
  kind: "one_off" | "package" | "recurring";
  amountCents: number;
  currency?: string;
  /** Required iff kind='recurring'; must be null otherwise (mirrors the CHECK). */
  recurringInterval?: "month" | "year" | null;
}

/**
 * Create or update a reusable service. Enforces the recurring↔interval pairing
 * before touching the DB (the migration's CHECK is the backstop) so a bad
 * payload returns a stable `invalid_recurring` code instead of a raw SQL error.
 */
export async function dbSaveCoachService(
  input: SaveCoachServiceInput,
): Promise<CoachPaymentResult<CoachServiceResponse>> {
  const interval = input.kind === "recurring" ? input.recurringInterval ?? null : null;
  if (input.kind === "recurring" && interval == null) {
    return err(COACH_PAYMENT_ERROR_CODES.invalidRecurring);
  }
  if (input.kind !== "recurring" && input.recurringInterval != null) {
    return err(COACH_PAYMENT_ERROR_CODES.invalidRecurring);
  }

  const env = await getEnvAsync();
  const currency = input.currency ?? "USD";

  if (input.id) {
    const res = await env.DB_CORE
      .prepare(
        `UPDATE coach_services
            SET name = ?, description = ?, kind = ?, amount_cents = ?,
                currency = ?, recurring_interval = ?,
                updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
          WHERE id = ? AND coach_id = ? AND archived_at IS NULL`,
      )
      .bind(
        input.name, input.description ?? null, input.kind, input.amountCents,
        currency, interval, input.id, input.coachId,
      )
      .run();
    if ((res.meta?.changes ?? 0) === 0) return err(COACH_PAYMENT_ERROR_CODES.serviceArchived);
  } else {
    const id = crypto.randomUUID();
    await env.DB_CORE
      .prepare(
        `INSERT INTO coach_services
           (id, coach_id, name, description, kind, amount_cents, currency, recurring_interval)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(
        id, input.coachId, input.name, input.description ?? null, input.kind,
        input.amountCents, currency, interval,
      )
      .run();
    input = { ...input, id };
  }

  const row = await env.DB_CORE
    .prepare(`SELECT ${SERVICE_COLS} FROM coach_services WHERE id = ? AND coach_id = ?`)
    .bind(input.id, input.coachId)
    .first<ServiceRow>();
  if (!row) return err(COACH_PAYMENT_ERROR_CODES.serviceArchived);

  await auditAction({
    userId: input.coachId,
    action: "coach.service_saved",
    resourceType: "coach_service",
    resourceId: row.id,
    metadata: { kind: row.kind, amountCents: row.amount_cents },
  }).catch(() => {});

  return { ok: true, data: toService(row) };
}

/** List a coach's active (non-archived) services, newest first. */
export async function dbListCoachServices(coachId: string): Promise<CoachServiceResponse[]> {
  const env = await getEnvAsync();
  const { results } = await env.DB_CORE
    .prepare(
      `SELECT ${SERVICE_COLS} FROM coach_services
        WHERE coach_id = ? AND archived_at IS NULL
        ORDER BY created_at DESC`,
    )
    .bind(coachId)
    .all<ServiceRow>();
  return (results ?? []).map(toService);
}

/**
 * Soft-delete a service (never hard-delete — invoices reference it for
 * history). Idempotent: archiving an already-archived/absent row is a no-op
 * that still returns success.
 */
export async function dbArchiveCoachService(
  coachId: string,
  serviceId: string,
): Promise<CoachPaymentResult<{ id: string }>> {
  const env = await getEnvAsync();
  const res = await env.DB_CORE
    .prepare(
      `UPDATE coach_services
          SET archived_at = strftime('%Y-%m-%dT%H:%M:%fZ','now'),
              updated_at  = strftime('%Y-%m-%dT%H:%M:%fZ','now')
        WHERE id = ? AND coach_id = ? AND archived_at IS NULL`,
    )
    .bind(serviceId, coachId)
    .run();
  if ((res.meta?.changes ?? 0) > 0) {
    await auditAction({
      userId: coachId,
      action: "coach.service_archived",
      resourceType: "coach_service",
      resourceId: serviceId,
    }).catch(() => {});
  }
  return { ok: true, data: { id: serviceId } };
}

// ── Invoices ─────────────────────────────────────────────────────────────────

export interface IssueCoachInvoiceInput {
  coachId: string;
  clientUserId: string;
  /** Optional saved service to copy amount/currency from (must be non-archived). */
  serviceId?: string | null;
  /** Amount SNAPSHOT. Required when no serviceId; overrides the service price when both given. */
  amountCents?: number;
  currency?: string;
  memo?: string | null;
  /** The coach's own out-of-band collection link (PayPal/Venmo/etc.). */
  payLinkUrl?: string | null;
  /** ISO date; drives read-time 'overdue'. */
  dueAt?: string | null;
}

/**
 * Issue a DRAFT invoice to a connected client. Re-verifies the active
 * connection (money event, defence in depth). Copies price/currency from the
 * service when given, but always snapshots `amount_cents` onto the invoice so a
 * later service-price change never rewrites an issued bill.
 */
export async function dbIssueCoachInvoice(
  input: IssueCoachInvoiceInput,
): Promise<CoachPaymentResult<CoachInvoiceResponse>> {
  const env = await getEnvAsync();

  // Defence in depth: the row is coach-owned + client-referenced, so a stray
  // clientUserId would create an invoice addressed to a non-client. Require a
  // live connection.
  const connection = await env.DB_CORE
    .prepare(
      `SELECT id FROM coach_connections
        WHERE coach_id = ? AND customer_id = ? AND status = 'active' LIMIT 1`,
    )
    .bind(input.coachId, input.clientUserId)
    .first<{ id: string }>();
  if (!connection) return err(COACH_PAYMENT_ERROR_CODES.notConnectedClient);

  let amountCents = input.amountCents;
  let currency = input.currency ?? "USD";

  if (input.serviceId) {
    const svc = await env.DB_CORE
      .prepare(
        `SELECT amount_cents, currency, archived_at FROM coach_services
          WHERE id = ? AND coach_id = ? LIMIT 1`,
      )
      .bind(input.serviceId, input.coachId)
      .first<{ amount_cents: number; currency: string; archived_at: string | null }>();
    if (!svc) return err(COACH_PAYMENT_ERROR_CODES.serviceArchived);
    if (svc.archived_at != null) return err(COACH_PAYMENT_ERROR_CODES.serviceArchived);
    amountCents ??= svc.amount_cents;
    if (input.currency == null) currency = svc.currency;
  }

  if (amountCents == null || amountCents < 0) {
    // No service and no explicit amount — nothing to bill. Reuse the recurring
    // guard's slot? No: this is an amount problem. Surface as notFound-adjacent
    // via serviceArchived would be wrong; a bad amount is a validation error the
    // route catches before calling in, but guard defensively here.
    return err(COACH_PAYMENT_ERROR_CODES.invalidRecurring);
  }

  const id = crypto.randomUUID();
  await env.DB_CORE
    .prepare(
      `INSERT INTO coach_invoices
         (id, coach_id, client_user_id, service_id, status, amount_cents, currency, memo, pay_link_url, due_at)
       VALUES (?, ?, ?, ?, 'draft', ?, ?, ?, ?, ?)`,
    )
    .bind(
      id, input.coachId, input.clientUserId, input.serviceId ?? null,
      amountCents, currency, input.memo ?? null, input.payLinkUrl ?? null, input.dueAt ?? null,
    )
    .run();

  await auditAction({
    userId: input.coachId,
    action: "coach.invoice_issued",
    resourceType: "coach_invoice",
    resourceId: id,
    metadata: { clientUserId: input.clientUserId, amountCents, currency },
  }).catch(() => {});
  track(env, "coach_invoice_issued", { userId: input.clientUserId, coachId: input.coachId, value: amountCents });

  const row = await loadInvoice(input.coachId, id);
  return row ? { ok: true, data: toInvoice(row) } : err(COACH_PAYMENT_ERROR_CODES.invoiceNotFound);
}

/**
 * Send (or resend) a draft/sent invoice: stamp `issued_at` + status='sent' on
 * first send, then email the client (best-effort) and drop an in-app + push
 * notification. Resending a `sent` invoice re-fires the EMAIL reminder without
 * re-stamping; the in-app/push notification is deterministic-id deduped to
 * once per invoice (`coach_invoice:<invoiceId>`), so each cycle's recurring
 * invoice notifies even while last cycle's is unread, and a resend never
 * duplicates the bell. A paid/void/refunded invoice can't be sent
 * (`invoice_not_draft`).
 */
export async function dbSendCoachInvoice(
  coachId: string,
  invoiceId: string,
): Promise<CoachPaymentResult<CoachInvoiceResponse>> {
  const env = await getEnvAsync();
  const existing = await loadInvoice(coachId, invoiceId);
  if (!existing) return err(COACH_PAYMENT_ERROR_CODES.invoiceNotFound);
  if (existing.status !== "draft" && existing.status !== "sent") {
    return err(COACH_PAYMENT_ERROR_CODES.invoiceNotDraft);
  }

  if (existing.status === "draft") {
    await env.DB_CORE
      .prepare(
        `UPDATE coach_invoices
            SET status = 'sent',
                issued_at = COALESCE(issued_at, strftime('%Y-%m-%dT%H:%M:%fZ','now')),
                updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
          WHERE id = ? AND coach_id = ? AND status = 'draft'`,
      )
      .bind(invoiceId, coachId)
      .run();
    await auditAction({
      userId: coachId,
      action: "coach.invoice_sent",
      resourceType: "coach_invoice",
      resourceId: invoiceId,
    }).catch(() => {});
  }

  const row = await loadInvoice(coachId, invoiceId, /* withNames */ true);
  if (!row) return err(COACH_PAYMENT_ERROR_CODES.invoiceNotFound);

  // Client email (best-effort). The client's email lives on their auth record;
  // resolve it from profiles for the send.
  const client = await env.DB_CORE
    .prepare("SELECT email FROM profiles WHERE id = ? LIMIT 1")
    .bind(row.client_user_id)
    .first<{ email: string | null }>();
  if (client?.email) {
    await sendCoachInvoiceEmail({
      to:         client.email,
      coachName:  row.coach_name ?? "Your coach",
      amount:     formatMoney(row.amount_cents, row.currency),
      memo:       row.memo,
      payLinkUrl: row.pay_link_url,
      invoiceId:  row.id,
    }).catch((e) => log.error("invoice_email_failed", { invoiceId, err: e }));
  }

  // In-app + push. notify() is internally try/caught + waitUntil-wrapped.
  // actionUrl stays an INTERNAL route — the web bell router.push()es it and
  // the mobile push handler maps it onto the mobile router, so an external
  // pay-link URL would break both; the billing screen lists the invoice with
  // its pay link. The deterministic dedupeId keys the notification to THIS
  // invoice: without it, notify()'s unread-duplicate mode suppresses a new
  // month's distinct invoice while last month's `coach_invoice` row is still
  // unread (audit NOTIF-3). Once-ever per invoice also means a manual resend
  // re-fires the email but never double-posts the bell/push.
  await notify({
    userId:   row.client_user_id,
    type:     "coach_invoice",
    title:    `Invoice from ${row.coach_name ?? "your coach"}`,
    body:     `${formatMoney(row.amount_cents, row.currency)}${row.memo ? ` — ${row.memo}` : ""}`,
    actionUrl: `/app/settings/billing`,
    dedupeId: `coach_invoice:${invoiceId}`,
  }).catch((e) => log.error("invoice_notify_failed", { invoiceId, err: e }));

  return { ok: true, data: toInvoice(row) };
}

/**
 * COACH-marks an invoice paid (v1 track-only: no processor writes this — the
 * coach collected out-of-band and confirms here). Only a sent/overdue/draft
 * invoice can be marked paid; a void/refunded one returns `already_paid`, and
 * re-marking a `paid` invoice is idempotent success.
 */
export async function dbMarkInvoicePaid(
  coachId: string,
  invoiceId: string,
): Promise<CoachPaymentResult<CoachInvoiceResponse>> {
  const env = await getEnvAsync();
  const existing = await loadInvoice(coachId, invoiceId);
  if (!existing) return err(COACH_PAYMENT_ERROR_CODES.invoiceNotFound);
  if (existing.status === "paid") {
    return { ok: true, data: toInvoice(existing) }; // idempotent
  }
  if (existing.status === "void" || existing.status === "refunded") {
    return err(COACH_PAYMENT_ERROR_CODES.alreadyPaid);
  }

  await env.DB_CORE
    .prepare(
      `UPDATE coach_invoices
          SET status = 'paid',
              paid_at = strftime('%Y-%m-%dT%H:%M:%fZ','now'),
              updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
        WHERE id = ? AND coach_id = ? AND status IN ('draft','sent')`,
    )
    .bind(invoiceId, coachId)
    .run();

  await auditAction({
    userId: coachId,
    action: "coach.invoice_paid",
    resourceType: "coach_invoice",
    resourceId: invoiceId,
    metadata: { amountCents: existing.amount_cents },
  }).catch(() => {});
  track(env, "coach_invoice_paid", { userId: existing.client_user_id, coachId, value: existing.amount_cents });

  const row = await loadInvoice(coachId, invoiceId);
  return row ? { ok: true, data: toInvoice(row) } : err(COACH_PAYMENT_ERROR_CODES.invoiceNotFound);
}

/**
 * Void an invoice (coach cancels a bill). A paid invoice can't be voided
 * (`already_paid` — refund it instead, a v1 manual note); re-voiding is
 * idempotent success.
 */
export async function dbVoidCoachInvoice(
  coachId: string,
  invoiceId: string,
): Promise<CoachPaymentResult<CoachInvoiceResponse>> {
  const env = await getEnvAsync();
  const existing = await loadInvoice(coachId, invoiceId);
  if (!existing) return err(COACH_PAYMENT_ERROR_CODES.invoiceNotFound);
  if (existing.status === "void") {
    return { ok: true, data: toInvoice(existing) }; // idempotent
  }
  if (existing.status === "paid" || existing.status === "refunded") {
    return err(COACH_PAYMENT_ERROR_CODES.alreadyPaid);
  }

  await env.DB_CORE
    .prepare(
      `UPDATE coach_invoices
          SET status = 'void',
              voided_at = strftime('%Y-%m-%dT%H:%M:%fZ','now'),
              updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
        WHERE id = ? AND coach_id = ? AND status IN ('draft','sent')`,
    )
    .bind(invoiceId, coachId)
    .run();

  await auditAction({
    userId: coachId,
    action: "coach.invoice_voided",
    resourceType: "coach_invoice",
    resourceId: invoiceId,
  }).catch(() => {});
  track(env, "coach_invoice_voided", { userId: existing.client_user_id, coachId });

  const row = await loadInvoice(coachId, invoiceId);
  return row ? { ok: true, data: toInvoice(row) } : err(COACH_PAYMENT_ERROR_CODES.invoiceNotFound);
}

// ── Reads ────────────────────────────────────────────────────────────────────

/**
 * A coach's invoices (dashboard), newest first, with client names. Pass
 * `clientUserId` to scope to one client (the client-detail "Outstanding" card).
 */
export async function dbListCoachInvoices(
  coachId: string,
  clientUserId?: string,
): Promise<CoachInvoiceResponse[]> {
  const env = await getEnvAsync();
  const cols = INVOICE_COLS.split(", ").map((c) => `i.${c}`).join(", ");
  const clientClause = clientUserId ? " AND i.client_user_id = ?" : "";
  const stmt = env.DB_CORE.prepare(
    `SELECT ${cols},
            cp.display_name AS coach_name,
            p.full_name     AS client_name
       FROM coach_invoices i
       LEFT JOIN coach_profiles cp ON cp.id = i.coach_id
       LEFT JOIN profiles p        ON p.id  = i.client_user_id
      WHERE i.coach_id = ?${clientClause}
      ORDER BY i.created_at DESC`,
  );
  const bound = clientUserId ? stmt.bind(coachId, clientUserId) : stmt.bind(coachId);
  const { results } = await bound.all<InvoiceRow>();
  return (results ?? []).map(toInvoice);
}

/**
 * A single invoice scoped to the CLIENT (their read projection — the
 * settings/subscription screen + the REST `GET /api/invoices/[id]`). Returns
 * null when the id isn't the client's, so a caller 404s rather than leaking.
 */
export async function dbGetClientInvoice(
  clientUserId: string,
  invoiceId: string,
): Promise<CoachInvoiceResponse | null> {
  const env = await getEnvAsync();
  const row = await env.DB_CORE
    .prepare(
      `SELECT ${INVOICE_COLS.split(", ").map((c) => `i.${c}`).join(", ")},
              cp.display_name AS coach_name
         FROM coach_invoices i
         LEFT JOIN coach_profiles cp ON cp.id = i.coach_id
        WHERE i.id = ? AND i.client_user_id = ? LIMIT 1`,
    )
    .bind(invoiceId, clientUserId)
    .first<InvoiceRow>();
  return row ? toInvoice(row) : null;
}

/**
 * Client's own invoice list (settings screen + dashboard banner), newest first.
 *
 * Excludes `draft` (coach work-in-progress the coach hasn't committed to
 * sending — e.g. an orphan draft from a recurring send that failed) and `void`
 * (a bill the coach cancelled) so the client only ever sees issued/terminal
 * states (sent/overdue/paid/refunded), per the spec's client-discoverability
 * contract (specs/coach-payments.md §Client discoverability + invariant 5).
 * The COACH list (`dbListCoachInvoices`) stays unfiltered — a coach must see
 * their own drafts and voids.
 *
 * `statuses` (optional): narrow to a caller-given status set ON TOP of the
 * draft/void exclusion above — e.g. the dashboard's OutstandingInvoiceBanner
 * only ever renders sent/overdue invoices, so it can pass ['sent','overdue']
 * instead of fetching the client's full paid/refunded history on every
 * dashboard load. Note `'overdue'` is never a STORED status — `toInvoice`
 * derives it at read time from a `'sent'` row past its `due_at` — so
 * including it in the list is harmless (it matches no row) while keeping the
 * caller's intent self-documenting; the real narrowing comes from `'sent'`
 * being present. Omit (or pass an empty array) for the full history (the
 * settings screen's ClientInvoicesCard, the REST mirror `GET /api/invoices`).
 */
export async function dbListClientInvoices(
  clientUserId: string,
  statuses?: CoachInvoiceResponse["status"][],
): Promise<CoachInvoiceResponse[]> {
  const env = await getEnvAsync();
  const statusFilter = statuses && statuses.length > 0
    ? ` AND i.status IN (${statuses.map(() => "?").join(",")})`
    : "";
  const { results } = await env.DB_CORE
    .prepare(
      `SELECT ${INVOICE_COLS.split(", ").map((c) => `i.${c}`).join(", ")},
              cp.display_name AS coach_name
         FROM coach_invoices i
         LEFT JOIN coach_profiles cp ON cp.id = i.coach_id
        WHERE i.client_user_id = ? AND i.status NOT IN ('draft', 'void')${statusFilter}
        ORDER BY i.created_at DESC`,
    )
    .bind(clientUserId, ...(statuses ?? []))
    .all<InvoiceRow>();
  return (results ?? []).map(toInvoice);
}

/** Load one invoice scoped to a coach; optionally join the display names. */
async function loadInvoice(
  coachId: string,
  invoiceId: string,
  withNames = false,
): Promise<InvoiceRow | null> {
  const env = await getEnvAsync();
  if (!withNames) {
    return env.DB_CORE
      .prepare(`SELECT ${INVOICE_COLS} FROM coach_invoices WHERE id = ? AND coach_id = ? LIMIT 1`)
      .bind(invoiceId, coachId)
      .first<InvoiceRow>();
  }
  return env.DB_CORE
    .prepare(
      `SELECT ${INVOICE_COLS.split(", ").map((c) => `i.${c}`).join(", ")},
              cp.display_name AS coach_name,
              p.full_name     AS client_name
         FROM coach_invoices i
         LEFT JOIN coach_profiles cp ON cp.id = i.coach_id
         LEFT JOIN profiles p        ON p.id  = i.client_user_id
        WHERE i.id = ? AND i.coach_id = ? LIMIT 1`,
    )
    .bind(invoiceId, coachId)
    .first<InvoiceRow>();
}
