# Supplier / Sub-processor Security Register

**Document:** ISMS-07 | **ISO 27001:2022:** Annex A.5.19–A.5.23
**Owner:** David Larsen (Founder / Security Lead)
**Effective:** 2026-07-01 | **Last reviewed:** 2026-07-01
**Review cadence:** annually per vendor, and on onboarding a new vendor.

---

## 1. Vendor security register

Every sub-processor that touches customer or personal data. This register must
stay in sync with the RoPA ([06](06-records-of-processing-activities.md) §4) and
the public page
([app/(main)/subprocessors/page.tsx](../../app/(main)/subprocessors/page.tsx)).

| Vendor | Service | Data shared | Criticality | Certifications (attested) | DPA |
|---|---|---|---|---|---|
| **Cloudflare** | Hosting, Workers, D1, R2, KV, Queues, Vectorize, WAF | All app data at rest, request metadata, IPs | Critical | SOC 2 Type II, ISO 27001 | Yes |
| **Supabase** | Auth / identity | Email, auth identifiers, session metadata | Critical | SOC 2 Type II | Yes |
| **Plaid** | Bank connectivity | Bank connections, balances, transactions | Critical | SOC 2 Type II, ISO 27001 | Yes (+ Plaid Developer Policy) |
| **Paddle** | Merchant of Record, billing | Billing email, subscription metadata (card data at Paddle) | Critical | PCI-DSS Level 1, SOC 2 | Yes |
| **Apple** | App Store billing (iOS IAP MoR — live 2026-08-01) | Store transaction/subscription metadata (payment instruments stay at Apple) | High | PCI-DSS (as MoR), ISO 27001 | Apple Developer Program License Agreement + Paid Applications Agreement |
| **Google Play** | Play Store billing (Android IAP MoR — integration in tree, dark until console setup) | Store purchase-token/subscription metadata (payment instruments stay at Google) | High | PCI-DSS (as MoR), ISO 27001, SOC 2/3 (Google Cloud) | Google Play Developer Distribution Agreement |
| **Resend** | Email delivery + audience | Recipient email, content, engagement events | High | SOC 2 | Yes |
| **Sentry** | Error monitoring | Diagnostic events (may include user id, IP; scrubbed) | Medium | SOC 2 Type II, ISO 27001 | Yes |
| **RentCast** | AVM (property valuation) | Property street address (opt-in only) | Low | (self-serve; posture reviewed) | Yes / ToS |
| **Sanity** | Marketing CMS | Published marketing content only | Low | SOC 2 | Yes |
| **HubSpot** | Live-chat widget (marketing site only — never inside the app) | Chat messages, visitor-supplied name/email, visitor cookie ids, page-visit context | Low | SOC 2 Type II, ISO 27001 | Yes (HubSpot DPA) |

## 2. Selection & onboarding requirements (A.5.19–A.5.21)

Before a vendor processes customer data:
1. Confirm a security posture (SOC 2 / ISO 27001 where available; otherwise a
   documented review of their security page + practices).
2. Sign a DPA covering GDPR Art. 28 processor obligations.
3. Share the **least data necessary** and encrypt sensitive fields before they
   leave our system where possible (e.g. Plaid tokens are encrypted at rest;
   Sentry payloads are scrubbed).
4. Add the vendor to this register, the RoPA, and the public sub-processor page
   **in the same change** (mirrors the docs-never-lag-code rule).

## 3. Supply-chain security (A.5.21)

- Application dependencies are pinned via lockfile; `npm audit` is a **blocking**
  CI gate; Semgrep SAST + gitleaks run on every change and gate `deploy-prod`.
- No outsourced development (A.8.30 N/A).

## 4. Review log (A.5.22) — evidence for the auditor

`⚠ GAP`: no annual vendor review has been logged yet. First review due within 90
days (tracked as R-14 in [03](03-risk-assessment-and-treatment.md)).

| Date | Vendor(s) reviewed | Findings | Reviewer |
|---|---|---|---|
| _pending_ | (first cycle) | — | Founder |

| Version | Date | Author | Change |
|---|---|---|---|
| 1.0 | 2026-07-01 | D. Larsen | Initial issue — Sentry + RentCast now registered. |
| 1.1 | 2026-07-13 | D. Larsen | Added HubSpot (marketing-site live-chat widget). |
