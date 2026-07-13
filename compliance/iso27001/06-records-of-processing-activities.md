# Records of Processing Activities (RoPA) & Privacy

**Document:** ISMS-06 | **ISO 27001:2022:** Annex A.5.34 | **GDPR:** Art. 30
**Owner:** David Larsen (Founder / Security Lead + acting DPO function)
**Effective:** 2026-07-01 | **Last reviewed:** 2026-07-01
**Review cadence:** annually and on any new processing activity or sub-processor.

---

## 1. Controller

Make It Compound is the **data controller** for customer data. Sub-processors
(§4) act as **processors** under DPAs. Card data is processed by Paddle as
**Merchant of Record** — Paddle is the controller for payment-instrument data,
which never reaches our systems.

## 2. Records of processing (Art. 30)

| Processing activity | Data categories | Purpose | Lawful basis | Retention |
|---|---|---|---|---|
| Account & authentication | Email, name, auth identifiers, session metadata | Provide the service; sign-in | Contract | Until deletion |
| Bank connectivity & transactions | Bank connections, balances, transactions (tokens encrypted) | Core product function | Contract | 24 mo hot / archived; deleted on account deletion or disconnect |
| Budgeting / goals / net worth | Financial data, optional property address | Core product function | Contract | Until deletion |
| Coaching | Session notes (encrypted), coach↔client links | Coaching service | Contract | Until either party deletes |
| Billing | Billing email, subscription metadata (no card data) | Take payment | Contract / legal (tax) | Until deletion; Paddle retains invoices per tax law |
| Security & fraud logging | Audit events, IP, user-agent | Protect the service; detect abuse | Legitimate interest | **Retained** (tamper-evident); see [data-retention](../../docs/data-retention.md) |
| Error monitoring | Diagnostic events (may include user id, IP) | Reliability | Legitimate interest | Per Sentry retention; scrubbed of sensitive fields |
| Home valuation (AVM) | Property street address | Optional net-worth tracking | Consent (opt-in feature) | Until property removed / deletion |
| Marketing email | Email, subscription preferences | Newsletter / product updates (opt-in) | Consent | Until unsubscribe / deletion |
| Product analytics | Non-PII event blobs | Improve product | Legitimate interest | Aggregate |

## 3. Data-subject rights

| Right | How it is served |
|---|---|
| Access / portability | `/app/settings/data-export` → JSON/CSV across all six D1 DBs incl. decrypted masks + session notes (`processNextExport`, registry-driven). |
| Erasure | `AccountDeletionWorkflow` — see [../../specs/data-lifecycle-and-retention.md](../../specs/data-lifecycle-and-retention.md). Audit log retained under legitimate interest (documented exception). |
| Rectification | In-app profile edits. |
| Objection / restriction | AI opt-out flag (`profiles.ai_opt_out`); marketing opt-out; contact `hello@makeitcompound.com`. |
| Breach notification | [SECURITY.md §5](../../SECURITY.md) — DPA within 72h, affected users without undue delay. |

## 4. Sub-processors (the authoritative list)

Must stay in sync with the public page
([app/(main)/subprocessors/page.tsx](../../app/(main)/subprocessors/page.tsx))
and the supplier register ([07](07-supplier-security-register.md)). As of
2026-07-13:

| Sub-processor | Data processed | Location |
|---|---|---|
| Cloudflare | All app data at rest, request metadata, IPs | US / global edge |
| Supabase | Email, auth identifiers, session metadata | US |
| Plaid | Bank connections, balances, transactions (tokens encrypted before storage) | US |
| Paddle (MoR) | Billing email, subscription/payment metadata (card data at Paddle only) | UK & US |
| Resend | Recipient email, email content, delivery/engagement events | US |
| Sanity | Published marketing content only (no customer financial data) | US / EU |
| **Sentry** | Error/diagnostic events (may include user id, IP, request context; sensitive fields scrubbed) | US |
| **RentCast** | Property street address (only for opt-in home valuation) | US |
| **HubSpot** | Marketing-site live-chat: chat messages, visitor-supplied name/email, visitor cookie ids, page-visit context (no app/financial data — the widget never loads inside the product) | US |

> **2026-07-01 correction:** Sentry and RentCast were added to both this RoPA
> and the public sub-processor page; they had been active processors omitted
> from the published list.

## 5. Data minimization & privacy by design

- Only the Plaid `transactions` product is requested at Link time (no
  `identity`/`liabilities` by default) — enforced in `lib/plaid.ts`.
- Sensitive fields are field-encrypted before storage.
- AI surfaces honor the per-user opt-out before putting data in a prompt/embedding.
- The least data necessary is shared with each sub-processor.

| Version | Date | Author | Change |
|---|---|---|---|
| 1.0 | 2026-07-01 | D. Larsen | Initial issue — RoPA + sub-processor list corrected (Sentry, RentCast). |
| 1.1 | 2026-07-13 | D. Larsen | Added HubSpot (marketing-site live-chat widget). |
