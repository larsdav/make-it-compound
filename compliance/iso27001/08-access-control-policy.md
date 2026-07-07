# Access Control Policy & Privileged Access Review

**Document:** ISMS-08 | **ISO 27001:2022:** A.5.15–A.5.18, A.8.2–A.8.5
**Owner:** David Larsen (Founder / Security Lead)
**Effective:** 2026-07-01 | **Last reviewed:** 2026-07-01
**Review cadence:** annually; access review at least annually (target quarterly).

---

## 1. Principles

- **Least privilege & need-to-know** — access is granted only where required.
- **Server-derived identity** — every D1 query filters by a `user_id` derived
  from the verified server-side session/JWT, never from a request body or URL.
  This is the single most important access rule
  ([specs/security.md](../../specs/security.md)).
- **Fail closed** — unauthorized access is denied; admin checks fail closed if
  either signal is missing.

## 2. Role model (A.5.16)

| Role | Stored | Access |
|---|---|---|
| `customer` (default) | `profiles.role` (compound-core) | Own data only, via `/app/*`. |
| `coach` | `profiles.role` | `/coach/*` + coach-scoped client data; **never writes client financial data**. |
| `admin` | `profiles.role` **AND** email = `ADMIN_EMAIL` | `/admin/*`; does NOT cross the `session_notes` privacy boundary. |

Role is read per authenticated request in `middleware.ts` (KV-cached ~60s).
Admin is **double-gated** — `role='admin'` alone is insufficient
([lib/auth/require-admin.ts](../../lib/auth/require-admin.ts), fails closed).

## 3. Route & API authorization (A.5.15, A.8.3)

- `middleware.ts` gates `/app/*`, `/coach/*`, `/admin/*` on every request:
  `/app/*` needs any authenticated user; `/coach/*` needs coach/admin;
  `/admin/*` needs the admin double-gate.
- **Enumerable surfaces return 404, not 403** (`/coach/*`, `/admin/*`,
  `/api/health`) so their existence can't be confirmed by an unauthorized caller.
- Every `/api/*` route enforces its own auth (`getApiUser()` /
  `requireAdmin()` / webhook signature / shared secret). This is **frozen by a
  test** —
  [__tests__/security/api-route-auth.test.ts](../../__tests__/security/api-route-auth.test.ts)
  fails CI on a new unauthenticated route unless explicitly allowlisted with a
  reason.

## 4. Authentication (A.5.17, A.8.5)

- Magic-link + password sign-in via Supabase Auth; passwords hashed by Supabase
  (no in-app hashing). In-app password policy
  ([lib/auth/password-policy.ts](../../lib/auth/password-policy.ts)): ≥ 11 chars,
  lower + upper + digit + symbol, max 256.
- **MFA (TOTP)**; **step-up** re-auth required for destructive actions
  (account deletion, MFA-factor removal, recovery-code regen, session
  revocation, data export, password change, and the admin orphaned-item
  revoke/dismiss actions — added 2026-07-01) within a **5-minute** window
  ([lib/mfa/step-up.ts](../../lib/mfa/step-up.ts)). New destructive actions MUST
  add the gate. TOTP enrollment is mandatory at login in production on both
  clients; a per-account `app_metadata.mfa_exempt` flag (service-role-only,
  operator-stamped — used for app-store-review/demo accounts, added
  2026-07-07) waives **forced enrollment only**: enrolled factors are still
  challenged, and the step-up gates fail closed (`mfa_not_enrolled`) for a
  factorless exempt account.
- **Sessions:** HMAC-signed `mic-activity` cookie; **idle 120 min / absolute
  12 h** ([lib/session-timeout.ts](../../lib/session-timeout.ts)). Since
  2026-07-01 the absolute cap is anchored to the verified JWT's earliest `amr`
  (auth-event) timestamp — deleting/corrupting the cookie cannot reset the
  ceiling; only a genuine re-authentication restarts the clock. Secrets
  (`SESSION_TIMEOUT_SECRET`, `STEP_UP_SECRET`) are hard-required in prod — the
  gates fail open without them, so env validation blocks boot.
- **Turnstile** on auth flows, **fails closed** if misconfigured.
- **Rate limits:** auth 10/IP/15min; magic-link 5/email/15min; coach
  connect-code 5 failed/hr/IP; coach apply 3/IP/day; Plaid refresh 5/min/IP.

## 5. Privileged access (A.8.2)

- The only standing privileged principals: the **admin** user and the
  **Cloudflare/Supabase/GitHub** platform accounts used to deploy.
- Deploy access is via the Cloudflare API token + GitHub Actions secrets — never
  in code, gitleaks-gated.
- Worker-to-worker calls use scoped service bindings + shared secrets
  (`JOBS_TRIGGER_SECRET`), not broad credentials.

## 6. Access provisioning, review & revocation (A.5.18)

- **Provision:** self-serve customer signup (gated by `SIGNUPS_ENABLED`); coach
  role granted via the reviewed coach-application/approval flow; admin set
  manually + email-gated.
- **Revoke:** account deletion revokes sessions globally; on suspected
  compromise, `auth.admin.signOut(uid, "global")` + secret rotation
  ([SECURITY.md §4.3/§6](../../SECURITY.md)).
- **Periodic review** (`⚠ GAP`): a privileged-access review (who holds admin /
  platform-console access, are they still needed) must be run and logged in
  [registers/access-review-log.md](registers/access-review-log.md). First review
  due within 90 days (R-14).
- **Offboarding** (when a second person exists): revoke app role, remove from
  Cloudflare/Supabase/GitHub, rotate any shared secret they held — checklist in
  the access-review register.

| Version | Date | Author | Change |
|---|---|---|---|
| 1.0 | 2026-07-01 | D. Larsen | Initial issue. |
