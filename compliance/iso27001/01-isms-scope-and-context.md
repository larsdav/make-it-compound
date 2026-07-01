# ISMS Scope & Context

**Document:** ISMS-01 | **ISO 27001:2022:** Clause 4 (4.1–4.3)
**Owner:** David Larsen (Founder / Security Lead)
**Effective:** 2026-07-01 | **Last reviewed:** 2026-07-01
**Review cadence:** at least annually, and after any material change to the platform.

> Every claim below is grounded in the running code/config. Where a control is a
> process gap, it is marked **`⚠ GAP`** — these documents do not pretend a
> control exists when it does not.

---

## 1. Organizational context (Clause 4.1)

Make It Compound ("Compound") is a SaaS personal-finance platform: consumers
connect their bank accounts (via Plaid), and the product categorizes
transactions, runs budgets/goals/debts, tracks net worth, and offers optional
coaching. There is a consumer product and a B2B "Compound for Coaches"
offering. It is operated by a very small team (currently one founder-operator).

**Internal issues relevant to the ISMS:**
- Single-operator team → concentration of knowledge and access; role separation
  is aspirational (see [00 §6](00-information-security-policy.md)). Compensating
  control: heavy automation of the security-critical paths (CI gates,
  tamper-evident audit, fail-closed encryption) so correctness does not depend
  on a human remembering.
- Entirely serverless/managed infrastructure (Cloudflare + Supabase) → no
  self-managed OS/hosts to patch, but strong dependence on sub-processor
  security posture (Clause 4.2, and [07](07-supplier-security-register.md)).

**External issues:**
- Handles **customer financial data** → high-value target; regulated-adjacent
  (FTC Safeguards Rule, GDPR/UK GDPR, US state privacy + breach laws).
- Depends on financial-data partners (Plaid) and a Merchant of Record (Paddle)
  whose contractual obligations flow into this ISMS.

## 2. Interested parties & their requirements (Clause 4.2)

| Interested party | Requirement relevant to the ISMS |
|---|---|
| **Customers (consumers + coaches)** | Confidentiality/integrity of financial data; availability of the service; ability to export and delete their data. |
| **Data subjects (EU/UK/US)** | GDPR/UK GDPR rights (access, erasure, portability); breach notification; lawful processing. |
| **Plaid** | Compliance with Plaid's Developer Policy — data minimization, encryption of tokens, deletion on disconnect. |
| **Paddle (Merchant of Record)** | Card data never touches our systems; correct subscription lifecycle handling. |
| **Cloudflare / Supabase (sub-processors)** | Correct, least-privilege use of their platforms; adherence to their AUPs. |
| **Regulators (FTC, EU DPAs, US state AGs)** | Safeguards Rule controls; breach notification within statutory windows. |
| **The founder / business** | Protect the brand and avoid a breach that ends the company. |

## 3. ISMS scope (Clause 4.3)

**In scope** — the Make It Compound production system and everything that
processes or protects customer data:

- **Applications:** the web app (Next.js App Router on Cloudflare Workers via
  OpenNext), the mobile app (`mobile/` — Expo/React Native), and the `/api/*`
  REST surface the mobile app consumes.
- **Backend workers:** the main worker and the consumer worker
  (`src/workers/`), their crons, queues, and Cloudflare Workflows
  (`PlaidOnboardingWorkflow`, `AccountDeletionWorkflow`), and the
  `NotificationHub` Durable Object.
- **Data stores:** the six Cloudflare D1 databases (compound-core, -ledger,
  -audit, -sessions, -cache, -notifs), R2 buckets (archives, exports, avatars,
  object-locked audit anchor/archive bucket), KV namespaces, Vectorize, and
  Workers AI.
- **Identity:** Supabase Auth (magic-link, sessions/JWT, MFA/TOTP).
- **The CI/CD pipeline** (`.github/workflows/ci.yml`) that gates and ships all
  changes.
- **Sub-processors** that handle customer/personal data:
  [07-supplier-security-register.md](07-supplier-security-register.md).
- **Personnel** with access to any of the above (currently the founder).

**Out of scope (with rationale):**
- **Card/payment data** — handled entirely by Paddle as Merchant of Record;
  card numbers never reach our systems, so PCI scope is confined to Paddle.
- **The marketing website's CMS content** (Sanity) — carries no customer
  financial data (published marketing content only).
- **Employee corporate IT** — there is effectively no corporate network at
  current scale; the operator uses managed devices and the same auth controls
  as any admin.

The scope statement is reviewed whenever a new data store, sub-processor, or
client surface is added.

## 4. The ISMS itself (Clause 4.4)

The ISMS is the set of documents in this directory plus the controls they
reference in code, CI, [SECURITY.md](../../SECURITY.md), and
[RUNBOOK.md](../../RUNBOOK.md). It is maintained "change-coupled" — a change
that alters a documented control updates the matching document in the same
change, mirroring the `specs/` governance rule in
[CLAUDE.md](../../CLAUDE.md).

| Version | Date | Author | Change |
|---|---|---|---|
| 1.0 | 2026-07-01 | D. Larsen | Initial issue. |
