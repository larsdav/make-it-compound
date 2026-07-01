# Threat Models

**Document:** ISMS-15 | **ISO 27001:2022:** A.5.8, A.8.25–A.8.27
**Owner:** David Larsen (Founder / Security Lead)
**Effective:** 2026-07-01 | **Last reviewed:** 2026-07-01
**Review cadence:** annually and when a new trust boundary is added.

---

## 1. Trust boundaries

1. **Untrusted client ↔ edge/app** — every request. Mitigations: server-derived
   identity, Zod validation on all `/api/*`, per-route auth (test-frozen), CSP
   with per-request nonce, CORS lock, Turnstile (fail-closed), rate limits.
2. **App ↔ D1 (six DBs)** — mitigations: parameterized + user-scoped queries,
   no RLS reliance (identity is server-derived), UUID IDs, segregation by data
   domain.
3. **App ↔ sub-processors (Plaid/Paddle/Supabase/Resend/Sentry/RentCast)** —
   mitigations: least data shared, encrypted tokens, signed webhooks, DPAs.
4. **Worker ↔ worker (main ↔ consumer)** — mitigations: scoped service bindings
   + shared secret (`JOBS_TRIGGER_SECRET`).
5. **Operator/admin ↔ system** — mitigations: admin double-gate (role + email),
   step-up MFA on destructive actions, session caps, tamper-evident audit.

## 2. STRIDE summary (per key asset)

| Threat | Example | Primary control |
|---|---|---|
| **Spoofing** | Forged identity / stolen session | Supabase auth + MFA; HMAC-signed session cookie; server-derived `user_id`. |
| **Tampering** | Alter another user's data; rewrite audit log | User-scoped writes; append-only hash-chained audit + R2 anchoring. |
| **Repudiation** | "I didn't do that" | Tamper-evident `audit_log` of all sensitive actions. |
| **Information disclosure** | DB leak; token theft; log leak | AES-256-GCM field encryption (fail-closed); log scrubbing; 404-not-403; decrypted values never logged. |
| **Denial of service** | Auth flooding; cost-abuse | Cloudflare WAF/DDoS; rate limits; per-household caps + cost alerts. |
| **Elevation of privilege** | Customer → admin/coach | Double-gated admin; coach cannot write client financial data; step-up MFA. |

## 3. Key attack scenarios & residual risk

- **IDOR / cross-user access** → server-derived identity + `detectUnauthorizedAccess`
  anomaly + per-route auth test. (R-01)
- **Audit tampering to hide activity** → append-only chain + daily verify + R2
  anchor (`head_missing`). (R-03)
- **Key exposure** → versioned rotation keeps data readable while re-keying;
  rotate-on-exposure runbook. (R-04)
- **Supply-chain (dep/secret)** → `npm audit` + Semgrep + gitleaks, all blocking
  `deploy-prod`. (R-06, R-07)

Threat models per product domain are additionally embedded in the `specs/`
behavioral contracts (each spec states its MUST-NOT invariants and the incident
that motivated them).

| Version | Date | Author | Change |
|---|---|---|---|
| 1.0 | 2026-07-01 | D. Larsen | Initial issue. |
