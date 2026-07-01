# Secure Development & Change Management

**Document:** ISMS-10 | **ISO 27001:2022:** A.8.25–A.8.32
**Owner:** David Larsen (Founder / Security Lead)
**Effective:** 2026-07-01 | **Last reviewed:** 2026-07-01
**Review cadence:** annually and on any pipeline change.

---

## 1. Secure development lifecycle (A.8.25–A.8.28)

- **Specs-first.** Each domain has a behavioral contract in `specs/` with
  MUST/MUST NOT invariants; security invariants are first-class
  ([specs/security.md](../../specs/security.md)). Specs and code ship together.
- **Threat modelling** per domain — [15-threat-models.md](15-threat-models.md).
- **Secure coding:** TypeScript strict (no `any`, no undocumented
  `@ts-ignore`); parameterized, user-scoped D1 queries; all `/api/*` input
  Zod-validated (`validateBody`/`validateQuery`); user-facing errors are
  constants, never raw `err.message` or stack traces.
- **Application security requirements** are encoded as tests: the per-route auth
  test, encryption/auth suites, and Playwright protected-route e2e.

## 2. Change management pipeline (A.8.31, A.8.32)

All changes flow through pull requests and
[.github/workflows/ci.yml](../../.github/workflows/ci.yml). The following are
**blocking gates on `deploy-prod`** (and `deploy-dev`):

| Gate | Job | Purpose |
|---|---|---|
| Type safety | `typecheck` | Strict TS. |
| Lint | `lint` | Style/correctness rules. |
| Tests | `test` | Jest incl. security suites. |
| Dependency audit | `audit` | `npm audit` — no high/critical. |
| **Secret scan** | `secret-scan` | gitleaks (full history) + Stripe-key grep gate. |
| **SAST** | `sast` | Semgrep. |
| Build | `build` | OpenNext bundle. |

> **2026-07-01 correction:** `secret-scan` and `sast` were previously run but
> **not** in the deploy jobs' `needs:`, so they did not actually block a deploy.
> They are now in `needs:` for both `deploy-dev` and `deploy-prod`, matching the
> posture asserted in [SECURITY.md §8](../../SECURITY.md) and
> [00 §5.6/objective O7](00-information-security-policy.md).

## 3. Separation of environments (A.8.31)

- Separate **dev** and **prod** workers; per-env D1 (`-dev` suffix).
- Non-prod outbound messaging (email + push) is suppressed by
  `lib/prod-guard.ts` unless explicitly overridden — only prod reaches real
  inboxes/devices.
- Test data uses seeded synthetic users in a separate Supabase project (A.8.33);
  prod PII is never used in tests.

## 4. Migration & configuration discipline (A.8.9)

- All schema changes are numbered migrations applied to **every** env via
  `npm run migrate[:dev]` as step 0 of every deploy — schema never lags the
  worker (ad-hoc DDL caused a prod `no such column` incident; now forbidden).
- Configuration is code (`wrangler.jsonc`, `next.config.ts`); env is validated
  at boot by Zod (`schemas/env.ts`) which fails fast on missing required
  secrets (incl. prod-only conditional requirements).

## 5. Deployment (A.8.19)

- Deploys are immutable Worker bundles shipped by CI (or the documented manual
  procedure in [CLAUDE.md](../../CLAUDE.md)). No ad-hoc changes on running
  "servers" (there are none — serverless).
- Post-deploy health is verified by the external uptime monitor against
  `/api/health` (token-gated).

| Version | Date | Author | Change |
|---|---|---|---|
| 1.0 | 2026-07-01 | D. Larsen | Initial issue — records the secret-scan/sast gate fix. |
