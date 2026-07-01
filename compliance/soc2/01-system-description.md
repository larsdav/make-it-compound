# SOC 2 System Description

**Document:** SOC2-01 | Owner: David Larsen | Effective: 2026-07-01

A SOC 2 report describes the "system" under examination. This is that
description, grounded in the running architecture.

---

## 1. Services provided

Make It Compound is a SaaS personal-finance platform. Consumers connect bank
accounts (via Plaid) and use budgeting, goals, debts, net-worth, and optional
coaching features. A B2B "Compound for Coaches" tier lets coaches work with
clients. Billing is via Paddle as Merchant of Record.

## 2. System boundaries

**In scope:** the production web app, mobile app, `/api/*` REST surface,
background workers (main + consumer), Cloudflare Workflows, the six D1
databases, R2/KV/Queues/Vectorize/Workers AI, Supabase Auth, the CI/CD pipeline,
and the sub-processors that handle customer data. Card data is **out of scope**
(handled by Paddle as MoR). Matches the ISMS scope
([../iso27001/01](../iso27001/01-isms-scope-and-context.md)).

## 3. Components

- **Infrastructure:** Cloudflare (Workers, D1, R2, KV, Queues, Vectorize, WAF,
  edge); Supabase (auth). Fully serverless — no owned hosts.
- **Software:** Next.js (App Router) on Workers via OpenNext; Expo/React Native
  mobile; TypeScript strict throughout.
- **Data:** six domain-separated D1 DBs (core, ledger, audit, sessions, cache,
  notifs); sensitive fields AES-256-GCM encrypted; tamper-evident audit log.
- **People:** single founder-operator holding all roles (see ISMS
  [00 §6](../iso27001/00-information-security-policy.md)).
- **Procedures:** [RUNBOOK.md](../../RUNBOOK.md), [CLAUDE.md](../../CLAUDE.md)
  deploy procedure, the `specs/` behavioral contracts, and the ISMS documents.

## 4. Sub-service organizations (carved-out)

Cloudflare, Supabase, Plaid, Paddle, Resend, Sentry, RentCast, Sanity — each
under a DPA; physical + platform security is inherited (carve-out method). Full
register: [../iso27001/07](../iso27001/07-supplier-security-register.md).

## 5. Principal commitments & system requirements

- Confidentiality and integrity of customer financial data (encryption,
  access control, tamper-evident audit).
- Availability targets RPO ≤ 24h / RTO ≤ 4h
  ([../iso27001/13](../iso27001/13-business-continuity-and-dr-plan.md)).
- Data-subject rights: export + erasure
  ([../iso27001/06](../iso27001/06-records-of-processing-activities.md)).
- Breach notification per [SECURITY.md §5](../../SECURITY.md).

## 6. Relevant changes in the period

Paddle became the sole billing provider (Stripe removed); Sentry + RentCast
added as sub-processors; CI secret-scan + SAST wired to block production
deploys; this ISMS + SOC 2 documentation established.

| Version | Date | Author | Change |
|---|---|---|---|
| 1.0 | 2026-07-01 | D. Larsen | Initial issue. |
