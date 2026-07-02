# Coach Payments — v1 Design Doc (BUILT 2026-07-01)

**Status:** v1 BUILT (track-only). The behavioral contract now lives in
[specs/coach-payments.md](../specs/coach-payments.md) — read that before changing
behavior; it's the source of truth per governance. This doc is retained as the
**design record**: the scope decisions, the rationale, the provider/payout
analysis (§3, §7), and the post-v1 roadmap (§10). Where this doc and the spec
disagree, the spec wins.

**One-line pitch:** the AdvicePay-for-coaches gap — give independent financial
coaches invoicing + payment collection from their clients, inside the platform
that already holds the client's full financial picture (budget, spending, goals).
No billing-only tool (HoneyBook, AdvicePay) can show payment status next to the
client's actual finances; that context is the moat.

---

## 0. Scope

**In (v1):**
- Coach defines reusable **services/packages** (one-off, package, recurring retainer).
- Coach issues an **invoice** to a connected client.
- Client receives an email, pays via a hosted payment page.
- Both sides see invoice status (draft → sent → paid / overdue / void).
- Coach sees a payments dashboard; the client-detail view shows outstanding
  balance **next to** the client's budget/spend context (the differentiator).

**Deferred (explicitly, with rationale — v2+):**
- Payout automation / coach earnings ledger / bank-account onboarding
  (needs a sub-merchant processor; see §7 — start manual/MoR).
- Platform revenue cut / application fees.
- 1099 / tax reporting.
- Refunds & partial payments beyond a manual "mark refunded".
- Dunning/retry sequences (v1 = one reminder email).
- Client-side "my invoices" as a first-class nav item (v1 folds into existing
  subscription screen + email link).

**Out (not this product):** enterprise/RIA custody-compliant fee collection
(that's AdvicePay's SEC Rule 206(4)-2 niche; our coaches are not SEC-registered
per the product owner, so we intentionally do NOT build the client-controls-
credentials architecture).

---

## 1. The load-bearing constraint: coaches are read-only over client data

RLS grants coaches `SELECT` on client tables only, via `is_coach_of()`; never
INSERT/UPDATE/DELETE. **Payments must not breach this.** The design keeps every
payment object **coach-owned**, keyed by `coach_id` as the writer, with
`client_user_id` only as a *reference* — exactly the `sponsored_seats` pattern
(coach writes, client reads status). The client never gains a write path into
coach tables, and the coach never gains a write path into client tables. An
invoice is the coach's object *addressed to* a client, not a mutation of the
client's records.

Corollary: the client "paying" does **not** write the invoice row. Payment state
is written by the **webhook** (service-role), same single-writer discipline as
`subscriptions`/`coach_subscriptions`. Client action → processor → webhook → D1.

---

## 2. Data model (compound-core, migration `0114_coach_payments.sql`)

Placed in `compound-core` alongside `coach_connections` / `sponsored_seats`
(same access pattern, gating-adjacent, low row volume). snake_case columns,
TEXT ids (`crypto.randomUUID()`), ISO-8601 TEXT timestamps, INTEGER cents,
INTEGER 0/1 booleans, TEXT+CHECK enums — matching existing conventions.

### `coach_services` — reusable offerings a coach defines
```
id                 TEXT PRIMARY KEY
coach_id           TEXT NOT NULL FK→profiles(id)
name               TEXT NOT NULL              -- "90-day program", "Monthly retainer"
description        TEXT
kind               TEXT NOT NULL CHECK IN ('one_off','package','recurring')
amount_cents       INTEGER NOT NULL           -- price per invoice/cycle
currency           TEXT NOT NULL DEFAULT 'USD'
recurring_interval TEXT CHECK IN ('month','year')  -- NULL unless kind='recurring'
archived_at        TEXT                       -- soft delete (never hard-delete; invoices reference it)
created_at         TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
updated_at         TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
```
Index: `idx_coach_services_coach` on (coach_id, archived_at).

### `coach_invoices` — an issued bill (coach-owned, client-referenced)
```
id                     TEXT PRIMARY KEY
coach_id               TEXT NOT NULL FK→profiles(id)
client_user_id         TEXT NOT NULL FK→profiles(id)
service_id             TEXT FK→coach_services(id)   -- nullable: ad-hoc line-item invoice
status                 TEXT NOT NULL DEFAULT 'draft'
                       CHECK IN ('draft','sent','paid','overdue','void','refunded')
amount_cents           INTEGER NOT NULL             -- snapshot at issue time (service price can change later)
currency               TEXT NOT NULL DEFAULT 'USD'
memo                   TEXT                         -- client-visible note
due_at                 TEXT                         -- ISO date; drives 'overdue'
issued_at              TEXT                         -- set on draft→sent
paid_at                TEXT
voided_at              TEXT
-- provider-opaque refs (NEVER a processor-specific name — abstraction rule):
billing_customer_ref   TEXT                         -- client's processor customer id
billing_payment_ref    TEXT UNIQUE                  -- processor transaction/checkout id
billing_subscription_ref TEXT                       -- set only for recurring invoices
created_at             TEXT NOT NULL DEFAULT (...)
updated_at             TEXT NOT NULL DEFAULT (...)
```
Indexes:
- `idx_coach_invoices_coach` on (coach_id, status)
- `idx_coach_invoices_client` on (client_user_id, status)   -- client's read projection
- unique on `billing_payment_ref` (webhook idempotency)

### `coach_invoice_line_items` — optional itemization (v1 can ship without; add if invoices need >1 line)
```
id           TEXT PRIMARY KEY
invoice_id   TEXT NOT NULL FK→coach_invoices(id)
description  TEXT NOT NULL
amount_cents INTEGER NOT NULL
created_at   TEXT NOT NULL DEFAULT (...)
```
> Decision: **defer line items** unless a coach needs multi-line invoices in v1.
> A single `amount_cents` + `memo` on the invoice covers the common case
> (one service → one bill). Keep the table in the migration commented, or omit.

**Migration header** (per convention):
```sql
-- Migration 0114 — coach payments (services + invoices).
-- Apply to: compound-core
```

---

## 3. Provider abstraction — extend, don't fork

`getBillingProvider()` / the `BillingProvider` interface already own all
processor interaction. Coach payments add **new capabilities to the same
interface**, so we never reach a processor SDK directly and stay single-provider-
swappable. New methods (Paddle impl, since Stripe is banned):

```ts
// one-off / package: a hosted payment page for a single charge
createInvoiceCheckout(input: {
  invoiceId: string;
  amountCents: number;
  currency: string;
  clientEmail: string;
  customerRef?: string;      // reuse if the client already has one
  memo?: string;
  returnUrl: string;
}): Promise<{ url: string; paymentRef: string }>;

// recurring retainer: a subscription the client owns, coach as reference only
createRetainerSubscription(input: {...}): Promise<{ url: string; subscriptionRef: string }>;
```

Inbound: extend `parseWebhook` → `CanonicalBillingEvent` with the existing
`payment_succeeded` / `payment_failed` variants, carrying the `billing_payment_ref`
so `/api/webhooks/paddle` can flip the matching `coach_invoices` row. **The
webhook is the ONLY writer of invoice payment state** (mirrors the
subscriptions single-writer rule). Idempotency key = eventId+eventType, same as
today; `billing_payment_ref UNIQUE` is the second guard.

> **Paddle reality check (blocker to resolve first):** Paddle is a Merchant-of-
> Record with **no Stripe-Connect-style sub-merchant/marketplace product** (we
> confirmed this — it isn't in the dashboard). So in v1 Paddle can collect the
> money but **cannot natively split/pay out to the coach**. Two honest paths:
>   1. **MoR passthrough (recommended v1):** money lands in the platform Paddle
>      account; coach payout is handled **manually/out-of-band** (or deferred
>      entirely — coach just uses in-app invoicing to *track*, collects via
>      their own PayPal link stored on the invoice). Ship the tracking + email +
>      status UX now; automate payout in v2.
>   2. **Braintree (PayPal Commerce Platform)** for real sub-merchant payouts —
>      a **second provider implementation** behind the same interface. Bigger
>      lift; do only if v1 validates demand.
> This choice is the biggest open decision in the doc — see §8 Q1.

---

## 4. API surface (mirror map — web Server Action + REST, both call `lib/mutations/`)

Per the parity contract, every consumer/coach-facing action gets a REST mirror
so mobile works. New routes under `/api/coach/payments/*`, auth via
`getApiUser()` → `role IN (coach,admin)` → `assertCoachAccess(coachId, clientId)`
(the existing active-connection gate). Gated on `coach_subscriptions.active`
like other coach routes.

| Action | Server Action | REST mirror | Shared helper |
|---|---|---|---|
| List/CRUD services | `saveCoachService` | `POST /api/coach/payments/services` | `lib/mutations/coach-payments.ts` |
| Issue invoice | `issueCoachInvoice` | `POST /api/coach/payments/invoices` | ” |
| Send/resend invoice email | `sendCoachInvoice` | `POST /api/coach/payments/invoices/[id]/send` | ” |
| Void invoice | `voidCoachInvoice` | `POST /api/coach/payments/invoices/[id]/void` | ” |
| List invoices (coach) | (page load) | `GET /api/coach/payments/invoices` | ” |
| **Client** pays | — | hosted processor page (link in email) | webhook writes back |
| **Client** views invoice | (subscription screen) | `GET /api/invoices/[id]` (client-scoped) | ” |

- Error shape: `{ error, code?, issues? }` via `apiError()`. New stable enum
  `COACH_PAYMENT_ERROR_CODES` (e.g. `not_connected_client`, `service_archived`,
  `invoice_not_draft`, `already_paid`, `payment_unavailable`) — **never rename**.
- Response shapes in `schemas/api/responses.ts` (`satisfies` server-side, mobile
  `import type`). E.g. `coachInvoiceSchema`, `coachInvoiceListResponseSchema`.

---

## 5. UI

**Coach (web `/coach`, mobile `mobile/app/(coach)/`):**
- New `/coach/payments` — services manager + invoice list (status filters).
  Skeleton in `skeletons/screens/` mirroring the list (5 invoice rows).
- **On the existing client-detail page** (`/coach/clients/[id]`): an
  "Outstanding" card in the right sidebar — invoice status **next to** the
  read-only budget/spend view. This is the differentiator; make it prominent.
- "Bill this client" button → pick service or ad-hoc amount → issue + send.

**Client:**
- Invoice email (Resend — already wired; new template) with a Pay button.
- A read-only invoice view; fold into the existing subscription/settings screen
  rather than a new nav item (v1). Shows amount, memo, coach name, Pay/Paid.
- **Mobile parity:** coach payments screens + client invoice view mirrored, or
  explicitly deferred in `mobile/docs/session-handoff.md`. Note the store rule:
  the mobile app currently sells/manages **no** subscription in-app and shows no
  purchase CTA (Apple/Google policy). A client **paying a coach** through the
  app may trip the same IAP review rules → **v1 mobile shows invoices read-only
  and routes payment to the web/hosted page**, exactly like the existing billing
  stance. Enforce in review.

---

## 6. Notifications, caching, analytics, audit

- **Notifications:** invoice sent → client (email + in-app + push via existing
  NotificationHub); paid → coach; overdue → both. Reuse notification-log types
  (add new ones like migration 0112 did).
- **Overdue transition:** a cron flips `sent`→`overdue` past `due_at` (or compute
  at read time — cheaper, no cron; prefer read-time derivation, store nothing).
- **Analytics:** `trackEvent()` dotted events — `coach.invoice_issued`,
  `coach.invoice_paid` — never PII, never awaited.
- **Audit:** invoice issue/void/paid are money events → append to `audit_log`
  (hash-chained, append-only). Coach access to client context already logged via
  `logCoachAccess()`.
- **Cache:** no new hot cache needed v1; coach payments list is a direct query.

---

## 7. Why not just do payouts now (the honest limitation)

Real coach payouts need a sub-merchant model. Stripe Connect is the standard —
**banned for us.** Paddle has no equivalent. Braintree/PayPal Commerce Platform
does, but it's a whole second provider integration. So v1 deliberately splits:

- **Ship now:** the invoicing *workflow* + context differentiator + payment
  *collection* (MoR or coach's own link). This is 80% of the user value and
  validates demand.
- **Ship later (v2), only if validated:** Braintree sub-merchant onboarding +
  automated payouts + earnings ledger (`coach_payouts` table the schema survey
  sketched) + optional platform fee.

This staging matches the research: coaches want to *stop juggling tools* and
*stop chasing invoices*, not a sophisticated billing engine. Tracking + one-click
collect + "paid" visibility beside the client's finances is the wedge.

---

## 8. Decisions (LOCKED 2026-07-01)

1. **Collection mechanism — TRACK-ONLY + coach's own link.** The invoice stores
   the coach's existing PayPal/Venmo link; Compound tracks status (sent → paid)
   but never processes money. `coach_invoices.billing_*_ref` columns stay NULL in
   v1 (kept in schema for the v2 upgrade). "Paid" is coach-marked in v1.
   Rationale: research says demand is unproven for financial coaches
   specifically; validate the *workflow + context differentiator* with ~1 wk of
   work instead of a 6-wk processor bet. Sidesteps the Paddle-can't-pay-out
   problem entirely. The differentiator (invoice status beside the client's
   budget/spend) is processor-independent.
2. **Service kinds — one-off + package + recurring, BUT recurring = reminders,
   not auto-charge.** Track-only can't run a real subscription lifecycle on the
   coach's own link, so a `recurring` service means **Compound auto-generates a
   fresh invoice each cycle and reminds the coach + client** to collect via the
   link. No processor auto-billing, no dunning. Real auto-charge retainers are a
   v2 item (needs a MoR/sub-merchant provider). See §7.
3. **Line items — single-amount only in v1** (`amount_cents` + `memo`). The
   `coach_invoice_line_items` table is omitted from migration 0114 (add later if
   multi-line demand appears).
4. **Platform cut — NONE in v1. Gate behind a coach plan tier** (mirrors the
   Compound Plus pattern). A transaction % would force the sub-merchant/Braintree
   integration; tier-gating gives predictable MRR and keeps us out of
   money-transmitter/marketplace territory. **RESOLVED (2026-07-01): payments
   folds into the existing PRO plan** — no new SKU (a new tier is a pricing
   project gating unproven demand; Pro already means "unlimited clients / serious
   practice", exactly the invoicing cohort, and it's reversible in v2 with real
   demand data). The gate is one helper, `coachCanUsePayments(coachId)`
   ([lib/coach/payments-access.ts](../lib/coach/payments-access.ts)): feature
   flag ON **and** `getCoachSubscriptionState().plan === 'pro'` with a live
   (active/trialing) sub. Enforced at every CREATE/SEND seam — the page (redirect
   → `/coach/settings/billing?upgrade=payments`), the REST routes + Server Actions
   (402 `payments_not_on_plan`), the client-panel "Bill client" affordance
   (`locked` → upsell), and the recurring generator (a downgrade quietly stops
   retainers). Read/terminal actions (list, mark-paid, void) are deliberately
   NOT gated so a downgraded coach can still close out existing invoices. Master
   kill-switch `COACH_PAYMENTS_ENABLED` (ship-dark lever) is checked in the same
   helper.
5. **Mobile — DEFERRED with a note.** Ship web-first; record the deferral in
   `mobile/docs/session-handoff.md` + add a rationale row to
   `mobile/docs/web-parity-gaps.md` per the parity contract. When mobile lands,
   invoices are read-only + payment routes to web (store IAP-safety, §5).

### Consequences of these decisions for the build
- **No `BillingProvider` changes in v1.** Track-only means no
  `createInvoiceCheckout` / no new webhook variants / no processor SDK work. The
  provider abstraction (§3) becomes a **v2** concern. Drop that scope from v1.
- **No payment webhook write-back in v1.** Invoice status is written by the
  coach action (mark-paid) or the recurring-invoice generator — still
  coach-owned, still respecting RLS, but no external processor writer. `audit_log`
  still records issue/paid/void.
- **Recurring generator** = a cron (or read-time materialization) that clones a
  `recurring` service into a new `sent` invoice each interval + fires the
  reminder notification. No lifecycle/dunning code.
- **Revised estimate: ~4–5 wks** (down from 6–7 — the processor + webhook chunks
  drop out; a small recurring-generator chunk is added).

### Recurring-series model (BUILT — lib/coach/payments-recurring.ts)

There is no separate "enrollment" table. A recurring SERIES is identified by the
`(coach_id, client_user_id, service_id)` triple and **seeded** when a coach
issues the first invoice from a `recurring` service to a client (normal issue
flow). The daily generator (`/api/jobs/recurring-invoices`, MAIN worker, invoked
from the consumer's 09:00 cron over `MAIN_APP`) then continues the chain:

- **Anchor = the latest invoice's `issued_at`** per triple (SQLite `MAX()`
  bare-column selection). Due when `last_issued_at + interval ≤ now`. Cloning the
  next invoice stamps a fresh `issued_at`, resetting the window — so a normal run
  is **idempotent within itself** (a second same-day run sees the new invoice as
  "last" and does nothing). No `next_run_at` column.
- Each new invoice **re-snapshots price/currency from the live service** at
  generation time (a mid-series price change takes effect on the next cycle);
  memo + pay link carry forward from the prior invoice.
- A series **STOPS** when: the service is archived (the coach's "end retainer"
  control), the coach↔client connection is no longer active, or the latest
  invoice was **voided** (explicit pause). All checked per run.
- Bounded `SERIES_CAP = 500` per run.
- **2026-07-01 hardening: the anchor's idempotency alone had two gaps, both now
  closed (production-readiness audit COACH-1/WORK-1).** (1) `dbIssueCoachInvoice`
  creates the clone as a DRAFT with `issued_at` NULL — only `dbSendCoachInvoice`
  stamps it — so a send failure left an orphan draft invisible to the anchor and
  the next run cloned ANOTHER invoice, one per day, until a send stuck; the
  generator now looks for that orphan draft first and RESUMES sending it instead
  of cloning. (2) two OVERLAPPING runs (cron double-fire, or a manual
  `/api/jobs/recurring-invoices` trigger racing the cron) both read the same
  anchor and both issued — the "idempotent" property only held for a single
  serialized run. A short-TTL KV advisory lock (`lock:coach-recurring-invoices`,
  600s, fail-open on a KV error) now makes a second concurrent run skip
  gracefully instead. Full behavior: `lib/coach/payments-recurring.ts` and
  `specs/coach-payments.md` §Flows.

---

## 9. Rough build estimate (v1 — track-only, no processor)

| Chunk | Effort |
|---|---|
| Migration + schema + Zod response shapes | 0.5 wk |
| `lib/mutations/coach-payments.ts` (services + invoices + mark-paid) | 1 wk |
| REST routes + Server Actions + `COACH_PAYMENT_ERROR_CODES` | 1 wk |
| Recurring-invoice generator (cron or read-time) + reminders | 0.5 wk |
| Coach UI (`/coach/payments` + client-detail "Outstanding" card) + skeletons | 1.5 wk |
| Client invoice email (Resend) + read-only view + Pay-via-link | 0.5 wk |
| Notifications + analytics + audit + tests | 0.5–1 wk |
| **Total** | **~4–5 wks** for v1 |

**Explicitly NOT in v1** (drops out under track-only): `BillingProvider`
extensions, `createInvoiceCheckout`, payment webhook write-back, sub-merchant
onboarding, payouts, mobile screens.

**v2 (only if v1 validates):** Braintree (PayPal Commerce Platform) sub-merchant
+ automated payouts + real auto-billing retainers + optional platform cut —
a further ~4–6 wks. Slots in behind the same `coach_invoices` model (the
`billing_*_ref` columns light up; provider abstraction §3 gets built then).

---

## 10. Post-v1 roadmap (Phase 2 = v1 gaps, Phase 3 = v2 real money)

v1 (§0–§9, LOCKED 2026-07-01) shipped track-only. The work below is **not built**
— captured here so it isn't rediscovered. Nothing here is committed; revisit
once v1 validates demand.

### Phase 2 — v1 gaps (still track-only, no processor)

These stay inside the track-only model — no money movement, no new provider — so
they're cheap follow-ups, not the v2 lift.

1. **Mobile screens.** The REST surface is already mobile-ready
   (`/api/coach/payments/*`, `GET /api/invoices[/[id]]`, shapes
   `coachService*`/`coachInvoice*`); only the RN screens are deferred (see the
   coach-payments row in [mobile/docs/web-parity-gaps.md](../mobile/docs/web-parity-gaps.md)).
   When mobile lands: coach invoicing UI mirrors web (practice-management bucket);
   the **client invoice view is READ-ONLY, pay routes OUT** to the coach's link
   (store IAP-safety, §5); and the web's top-of-dashboard outstanding-invoice
   prompt ([components/app/OutstandingInvoiceBanner.tsx](../components/app/OutstandingInvoiceBanner.tsx))
   gets a home-screen equivalent. Gate stays `coachCanUsePayments` server-side —
   mobile inherits it via the 402.
2. **Active-retainers visibility view.** A coach-facing list of live recurring
   series — which clients are on which recurring service, last-issued + next-due
   date (derived, `addInterval(last_issued_at)`), and a per-series "stop"
   (archive the service / void the last invoice, the existing stop conditions in
   [lib/coach/payments-recurring.ts](../lib/coach/payments-recurring.ts)). v1 has
   the generator but no UI to SEE the retainer roster; a coach currently infers
   it from the invoice list. No schema change (series = the existing
   coach/client/service triple); a read-only aggregation + a `/coach/payments`
   section.
3. **Refund affordance.** v1 has `status='refunded'` in the enum + `alreadyPaid`
   guards but no coach action to SET it — a paid invoice can't be marked refunded
   from the UI. Add a `dbRefundCoachInvoice` (paid → refunded, stamps a
   `refunded_at`, audit + track) + the button. Still a manual status stamp (real
   money moves out-of-band); NOT partial-refund math (that's Phase 3).

### Phase 3 — v2 real money (demand-gated)

The §7 payout limitation resolved: **Braintree / PayPal Commerce Platform
sub-merchant** so Compound processes the payment and the `billing_*_ref` columns
(NULL in v1) light up. Brings automated payouts, real processor auto-billing
retainers (not just generated reminders), partial payments/refunds, dunning, and
the optional platform cut. Provider abstraction (§3) gets built here. Slots in
behind the same `coach_invoices` model — v1's data model was designed for this
upgrade (see §7 + the v2 estimate above). ~4–6 wks.
