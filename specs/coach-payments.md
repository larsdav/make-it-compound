# Coach Payments (invoicing) — behavioral spec

**Status:** BUILT (v1, track-only) — shipped 2026-07-01. The design record +
rationale + post-v1 roadmap live in
[docs/coach-payments-v1-design.md](../docs/coach-payments-v1-design.md); this
spec is the behavioral contract for what's built.

## Purpose

Give an independent financial coach in-app **invoicing** for their connected
clients, shown next to the client's actual financial picture (budget, spend,
goals) — the context no billing-only tool (AdvicePay, HoneyBook) has. **v1 is
TRACK-ONLY:** Compound tracks invoice status (draft → sent → paid / overdue /
void / refunded); the coach collects the money **out-of-band via their own
payment link** (PayPal/Venmo/etc.). Compound never processes money in v1. A
`recurring` service is a retainer template: Compound **auto-generates a fresh
invoice each cycle and reminds**, it does not run a processor subscription.

## Invariants (MUST / MUST NOT)

1. **Coach-owned, client-referenced — RLS boundary is load-bearing.** Every
   payment object is keyed by `coach_id` as the **writer**; `client_user_id` is
   only a reference (the `sponsored_seats` pattern). The client MUST NOT gain a
   write path into `coach_services`/`coach_invoices`, and the coach MUST NOT gain
   a write path into client tables. "Paying" never writes the invoice row.

2. **Single-writer for invoice state.** In v1, invoice `status` is written ONLY
   by a coach action (`dbMarkInvoicePaid`/`dbVoidCoachInvoice`) or the recurring
   generator. There is NO external processor/webhook writer. `billing_customer_ref`
   / `billing_payment_ref` / `billing_subscription_ref` MUST stay NULL in v1
   (reserved for the v2 sub-merchant upgrade).

3. **Compound never processes money in v1.** No `BillingProvider` call, no
   checkout, no payment webhook. The invoice carries the coach's own
   `pay_link_url`; "paid" is coach-marked.

4. **Amount is snapshotted at issue.** `coach_invoices.amount_cents` is copied
   from the service at issue time. A later service-price change MUST NOT rewrite
   an already-issued invoice. (Recurring re-snapshots per cycle — see Flows.)

5. **`overdue` is derived at read time, never stored.** A `sent` invoice with
   `due_at < now` reads as `overdue`; the stored status stays `sent`. No cron, no
   column. Only `draft`/`sent`/`paid`/`void`/`refunded` are ever persisted. The
   comparison is by INSTANT (`new Date(due_at).getTime() < Date.now()`), never a
   lexical ISO-string compare — `due_at` may carry a numeric UTC offset
   (`issueCoachInvoiceSchema` permits `datetime({ offset: true })`, stored
   verbatim), so a string compare against a `Z` now-string would not be
   chronological; parsing both to epoch ms is offset-correct.

6. **Services soft-delete, never hard-delete.** Archiving sets `archived_at`
   (invoices reference the service for history). Archive is idempotent.

7. **Stable error codes are the mobile contract.** `COACH_PAYMENT_ERROR_CODES`
   (`not_connected_client`, `service_archived`, `invoice_not_draft`,
   `already_paid`, `invoice_not_found`, `invalid_recurring`,
   `payments_not_on_plan`) MUST NOT be renamed. Status + copy come from the
   shared maps in `lib/coach/payment-errors.ts`.

8. **Plan-tier gate = Pro (v1).** CREATING or SENDING a bill requires
   `coachCanUsePayments(coachId)` — the feature flag ON **and** an
   active/trialing subscription on the `pro` plan. Enforced at EVERY create/send
   seam: the page, the REST routes, the Server Actions, the client-detail "Bill
   client" affordance, and the recurring generator. **Read + terminal actions
   (list, mark-paid, void) MUST NOT be gated** so a downgraded coach can still
   close out existing invoices.

9. **Issue re-checks the active connection.** Issuing is a money event; the
   mutation MUST re-verify an `active` `coach_connections` row for
   (coach, client) even though the caller already gated — defence in depth →
   `not_connected_client`.

10. **Every issue/paid/void is a money event → audit + analytics.** Append to
    `audit_log` (append-only, hash-chained) via `auditAction`, and `track()` the
    `coach_invoice_*` event. Never PII, never awaited on the hot path.

11. **Web ↔ mobile parity.** Every Server Action has a REST mirror; both call the
    shared `lib/mutations/coach-payments.ts` helper. The CLIENT side is mirrored
    on mobile (2026-07-01): dashboard `OutstandingInvoiceBanner` + read-only
    `ClientInvoicesCard` on settings → Subscription, with payment routing OUT to
    the coach's own link (store IAP-safety — the app never collects money and
    shows no in-app payment UI). COACH-side invoicing screens remain web-only
    with a rationale row in `mobile/docs/web-parity-gaps.md` (desktop
    practice-management bucket).

## Data model (compound-core, migration `0114_coach_payments.sql`)

- **`coach_services`** — reusable offerings. `kind IN (one_off, package,
  recurring)`; `recurring_interval IN (month, year)` and MUST be non-NULL iff
  `kind='recurring'` (CHECK + validated in the helper → `invalid_recurring`).
  `amount_cents`, `currency` (default USD), `archived_at` (soft delete). Index
  `(coach_id, archived_at)`.
- **`coach_invoices`** — an issued bill. `status IN (draft, sent, paid, overdue,
  void, refunded)` (stored status excludes `overdue` — derived). `service_id`
  nullable (ad-hoc amount invoice). `amount_cents` = snapshot. `memo`,
  `pay_link_url`, `due_at`, `issued_at`, `paid_at`, `voided_at`. The three
  `billing_*_ref` columns exist but stay NULL in v1. Indexes `(coach_id,
  status)`, `(client_user_id, status)`.
- **No `coach_invoice_line_items`** in v1 (single amount + memo). **No enrollment
  table** — a recurring series is the `(coach_id, client_user_id, service_id)`
  triple, anchored on the latest invoice's `issued_at`.

## Flows

- **Save service** — validate recurring↔interval pairing (both directions) →
  `invalid_recurring` before DB; UPDATE scoped `WHERE id=? AND coach_id=? AND
  archived_at IS NULL` (0 changes → `service_archived`) else INSERT; audit
  `coach.service_saved`.
- **Issue invoice** — gate (Pro) → re-check active connection → snapshot
  amount/currency from service (reject archived → `service_archived`; no
  service+no amount → `invalid_recurring` guard) → INSERT `status='draft'` →
  audit `coach.invoice_issued` + `track('coach_invoice_issued', value:cents)`.
- **Send / resend** — gate (Pro) → guard `draft|sent` (else `invoice_not_draft`)
  → on first send stamp `issued_at` (COALESCE) + `status='sent'` + audit
  `coach.invoice_sent` → look up client email → `sendCoachInvoiceEmail`
  (best-effort) → `notify` (in-app + push, type `coach_invoice`,
  `actionUrl` always the INTERNAL `/app/settings/billing` — never the coach's
  external pay link, since both the web bell and the mobile push handler
  route it through their own in-app router). **The in-app/push notification
  is deduped once-ever per invoice** (`dedupeId: coach_invoice:<invoiceId>`,
  2026-07-01 NOTIF-3 fix): without a deterministic id, `notify()`'s
  unread-duplicate mode would suppress a NEW cycle's distinct invoice while
  last cycle's `coach_invoice` notification was still unread. A manual
  **resend** re-fires only the EMAIL reminder — the bell/push never
  double-posts for the same invoice id.
- **Mark paid** — (NOT plan-gated) idempotent on already-`paid`; `void`/`refunded`
  → `already_paid`; else `draft|sent` → `paid` + `paid_at` + audit
  `coach.invoice_paid` + track.
- **Void** — (NOT plan-gated) idempotent on already-`void`; `paid`/`refunded` →
  `already_paid`; else → `void` + `voided_at` + audit `coach.invoice_voided`.
- **Recurring generation** (`runRecurringInvoiceGenerator`, MAIN worker via
  `/api/jobs/recurring-invoices`, invoked from the consumer's 09:00 cron over
  `MAIN_APP`): master kill-switch off → no-op. Else acquire the cross-run KV
  lock (below); query the latest invoice per (coach, client, recurring,
  non-archived service) via `MAX(i.issued_at)` GROUP BY. Per series: skip if
  last status `void`; skip if `addInterval(last_issued_at, interval) > now`
  (the interval math is calendar-correct + month-end SAFE — it parks on the 1st
  before bumping the month/year, then CLAMPS the day to the target month's last
  valid day, so a day-29–31 anchor never overflows a shorter month and skips a
  whole billing cycle: Jan 31 +1mo = Feb 28/29, Mar 31 +1mo = Apr 30, Feb 29
  +1yr = Feb 28);
  skip if coach not Pro (memoized per coach, re-checked every run via
  `coachCanUsePayments` — not just the kill-switch); skip if connection
  inactive; else **check for an orphan draft first** (below) and resume it if
  found, otherwise `dbIssueCoachInvoice` (memo + pay link carried forward,
  **no amountCents** → re-snapshots live price) → `dbSendCoachInvoice`.
  Idempotent (the new invoice's fresh `issued_at` resets the window).
  `SERIES_CAP=500`. Result now reports a `resumed` count alongside
  `generated`/`failed` (and `skipped:true` when the run lock was held).
  - **Orphan-draft resume (2026-07-01, COACH-1/WORK-1).** `dbIssueCoachInvoice`
    creates the clone as a **draft with `issued_at` NULL**; only
    `dbSendCoachInvoice` stamps `issued_at`, and its error is otherwise
    swallowed. A send failure (D1 blip, crash between issue and send)
    therefore used to leave an orphan draft invisible to the `MAX(issued_at)`
    anchor — the series looked due again the next day and cloned ANOTHER
    invoice, one per day, until a send stuck. The generator now looks first
    for the newest `status='draft' AND issued_at IS NULL` invoice on the same
    (coach, client, service) triple created AFTER the anchor's `last_issued_at`,
    and retries SENDING that draft instead of cloning — retried daily until a
    send succeeds, never cloning while such a draft exists.
  - **Cross-run KV advisory lock (2026-07-01, COACH-1/WORK-1).** Two
    overlapping runs (cron double-fire, or a manual
    `/api/jobs/recurring-invoices` trigger racing the daily cron) would both
    read the same anchors and both issue. `RUN_LOCK_KEY =
    "lock:coach-recurring-invoices"` in `KV_CACHE`, held for
    `RUN_LOCK_TTL_SECONDS = 600` (comfortably above a full `SERIES_CAP` run,
    the crash backstop if a worker dies mid-run) — a second run finding the
    key held returns `{ skipped: true }` immediately (logged), rather than
    re-reading anchors. Released on completion (success or throw, in a
    `finally`) so a legitimate later trigger isn't blocked for the full TTL.
    **Fails OPEN on a KV error** (get/put throws) — a cache blip must not
    silently stop all retainer billing; the orphan-draft resume above blunts
    an unlocked overlap that does occur. Advisory only (KV get→put isn't
    atomic) — collapses the realistic seconds-apart double-fire, not a
    theoretical same-millisecond race.
- **Client discoverability** — the CLIENT invoice projection
  (`dbListClientInvoices`) EXCLUDES `draft` (coach WIP / an orphan draft from a
  failed recurring send) and `void` (coach-cancelled) via `status NOT IN
  ('draft','void')`, so a client only ever sees issued/terminal states
  (`sent`/`overdue`/`paid`/`refunded`); the COACH list (`dbListCoachInvoices`)
  stays UNFILTERED (a coach must see their own drafts + voids). This complements
  the single-writer boundary (invariant 2) — the client neither writes invoice
  state nor discovers a bill the coach hasn't committed to sending. A
  `sent`/`overdue` invoice surfaces (a) on
  the dashboard via `OutstandingInvoiceBanner` (not dismissible), (b) in
  settings/billing via `ClientInvoicesCard` (read-only, `sent`→"Due", Pay links
  out), (c) the send notification + email. All three reach MOBILE too
  (2026-07-01): the banner + card have RN mirrors (same names, banner on the
  home screen, card folded into settings → Subscription), and the
  `coach_invoice` notification routes there on tap — the `/app/settings/billing`
  actionUrl and the `coach_invoice` type both map to
  `/(app)/settings/subscription` in `mobile/lib/push.ts`, and the type is on the
  `coach-activity` Android channel (lockstep with `androidChannelForType` in
  `lib/notifications/push.ts`).

## Edge cases & rationale

- **Why track-only:** unproven demand for financial-coach invoicing + Paddle
  (MoR) has no sub-merchant/payout product → validate the workflow + context
  differentiator cheaply; real money is Phase 3. (design §7–§8)
- **Downgrade quietly stops retainers:** the generator's per-coach Pro check
  means a coach dropping from Pro generates no new invoices — no orphaned
  billing — while still being able to mark existing ones paid/void.
- **Admin bypass** viewing a client sees the invoice panel READ-ONLY (no billing
  action), distinct from a non-Pro coach who sees a `locked` upsell.
- **Recurring stop conditions** (all per-run): feature killed, coach not Pro,
  service archived, connection inactive, last invoice voided.
- **Refunded status** exists in the enum but has NO coach action to set it in v1
  (Phase 2 item — `dbRefundCoachInvoice`).

## Implemented by

- `lib/mutations/coach-payments.ts` — the shared write/read path (services,
  invoices, mark-paid, void, client reads).
- `lib/coach/payments-access.ts` — `coachCanUsePayments` (Pro gate) +
  `coachPaymentsFeatureEnabled` (kill-switch).
- `lib/coach/payments-recurring.ts` — the recurring-series generator.
- `lib/coach/payment-errors.ts` — status + copy maps; `lib/api/errors.ts` —
  `COACH_PAYMENT_ERROR_CODES`. `lib/coach/payment-schemas.ts` — request Zod.
- `lib/email.ts` `sendCoachInvoiceEmail`; `notify` type `coach_invoice`;
  `lib/audit.ts` `coach.service_*`/`coach.invoice_*`; `lib/analytics/track.ts`
  `coach_invoice_*`.
- Routes: `app/api/coach/payments/{services,services/[serviceId],invoices,
  invoices/[invoiceId]/{send,paid,void}}/route.ts`; client
  `app/api/invoices/{route,[invoiceId]/route}.ts`; job
  `app/api/jobs/recurring-invoices/route.ts` (cron in
  `src/workers/queue-consumer.ts`).
- Web: `app/(coach)/coach/payments/*` (page, actions, forms, lists),
  `components/coach/OutstandingInvoicesPanel.tsx`,
  `app/(app)/app/settings/billing/ClientInvoicesCard.tsx`,
  `components/app/OutstandingInvoiceBanner.tsx`. Response shapes:
  `schemas/api/responses.ts` (`coachService*`/`coachInvoice*`).
- Mobile (client side, 2026-07-01):
  `mobile/components/{OutstandingInvoiceBanner,ClientInvoicesCard}.tsx`
  (mounted on the dashboard + settings/subscription), `api.invoices.list` in
  `mobile/lib/api.ts` (`queryKeys.myInvoices`), `coach_invoice` routing +
  channel in `mobile/lib/push.ts`; types re-exported via
  `packages/shared/types/coach.ts`.
- Migration: `src/db/migrations/0114_coach_payments.sql` (compound-core).

## Tests

- `__tests__/lib/mutations/coach-payments.test.ts` — save/issue/send/paid/void
  guards + idempotency, connection gate, amount snapshot, read-time overdue,
  client scoping.
- `__tests__/lib/coach/payments-recurring.test.ts` — due generation, idempotency
  anchor, voided/inactive/interval math, kill-switch no-op, Pro-gate skip,
  one-lookup-per-coach.
- `__tests__/lib/coach/payments-access.test.ts` — flag parsing + Pro-plan gate.
- `__tests__/lib/coach/payment-contracts.test.ts` — error-map completeness +
  request-schema refinements (the mobile-contract guard).
- Mobile: `mobile/__tests__/lib/push.test.ts` (+ `push-foreground.test.ts`) pin
  the `coach_invoice` tap routing and Android channel.
