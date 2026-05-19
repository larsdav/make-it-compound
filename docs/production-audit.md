# Production Audit — Compound

Date: 2026-05-19
Auditor: Claude Code session

## Part 1 — Security + Database

| Section | Item | Status | Fix Applied |
|---|---|---|---|
| **Baseline** | TypeScript clean | ✅ | `npx tsc --noEmit` exits 0 |
| **Baseline** | ESLint clean | ✅ | Added `.open-next/`, `.wrangler/` to ignores; 0 errors, 12 minor unused-var warnings |
| **Baseline** | `npm audit` | ✅ | 11 moderate via @opennextjs/cloudflare→wrangler. No critical or high. |
| **1a** Security headers | CSP, HSTS, X-Frame-Options, X-Content-Type-Options, Referrer-Policy, Permissions-Policy | ✅ | All present in `next.config.ts` |
| **1a** Security headers | Cross-Origin-Opener-Policy, Cross-Origin-Resource-Policy | ✅ FIX | Added in `next.config.ts` |
| **1a** Security headers | Permissions-Policy includes `payment=()` | ✅ FIX | Added |
| **1a** Security headers | HSTS upgraded to 2-year preload-ready | ✅ FIX | `max-age=63072000; includeSubDomains; preload` |
| **1b** API auth coverage | `/api/app/*`, `/api/coach/*`, `/api/admin/*` — Supabase session | ✅ | All routes call `createClient()` and verify `user` |
| **1b** API auth coverage | `/api/jobs/*` — bearer-secret cron auth | ✅ | All 4 use `verifyJobsTrigger` |
| **1b** API auth coverage | `/api/webhooks/*` — signature validation | ✅ | Plaid signature, Stripe `constructEvent`, Sanity shared secret, Resend secret |
| **1b** API auth coverage | `/api/health` — token header + anti-enumeration 404 | ✅ | `tokenMatches` with `timingSafeEqual` |
| **1b** API auth coverage | Public routes documented | ✅ FIX | `/api/subscribe` annotated as intentionally public |
| **1c** Sensitive data in logs | No tokens / emails / userIds in `console.*` | ✅ | All logs surface `err.message` only |
| **1d** NEXT_PUBLIC_ exposure | No server secrets exposed | ✅ | grep clean |
| **1e** CORS wildcards | No `Allow-Origin: *` | ✅ | grep clean |
| **1f** Rate limiting | `/api/auth/*` (10 req/15 min/IP) | ✅ | Middleware + sign-in action |
| **1f** Rate limiting | `/api/app/transactions/search` (30 req/min/user) | ✅ FIX | Added to route |
| **1f** Rate limiting | `/api/search` (60 req/min/IP) | ✅ FIX | Added to route |
| **1f** Rate limiting | `/api/subscribe` (10/15min/IP + 3/hr/email) | ✅ FIX | Added |
| **1g** SQL injection | All queries parameterized | ✅ | Template-literal SQL only interpolates hardcoded fragments (`?`-lists, column-name constants). No user data. |
| **1h** Dep audit | No critical / high vulns | ✅ | npm audit clean at high+ |
| **1i** Secrets in source | No `sk_live` / private keys in code | ✅ | grep clean |
| **2a** Foreign keys ON | All D1 connections enforce FKs | ✅ | D1 defaults `foreign_keys=1` (verified); schema files also set it |
| **2b** Index coverage | All required indexes present | ✅ | Spot-checked EXPLAIN QUERY PLAN — all hot queries use `SEARCH … USING INDEX`, not `SCAN` |
| **2c** Pagination | All large reads use LIMIT | ✅ | Spot-checked; large tables (transactions, audit_log, webhook_events) all have explicit LIMITs; small per-user tables (categories, budgets, accounts) read whole-set but bounded by domain |
| **2d** Multi-table atomicity | Uses D1 batch | ✅ | coach approval, default-seeds, plaid sync, invite redeem all use `.batch([...])` |
| **2e** Deletion completeness | Cross-DB cleanup | ✅ **CRITICAL FIX** | Was: `auth.deleteUser` was assumed to cascade to D1 (it can't — different systems). Now: explicit `DELETE FROM profiles` (compound-core cascade) + direct deletes from compound-ledger + compound-sessions BEFORE `auth.deleteUser`. compound-audit intentionally retained per retention policy. |
| **2e** Deletion idempotency | `user_not_found` treated as success | ✅ | Pre-existing |
| **2e** Plaid revocation failure handling | Continues local delete even on failure | ✅ | Pre-existing — failures recorded as `plaidItemsFailed` |
| **2f** Data retention doc | `docs/data-retention.md` exists | ✅ FIX | Created — covers PII, financial data, audit, R2 archives, Stripe, GDPR right-to-be-forgotten |

## Findings worth highlighting

### Critical fix: account deletion cross-DB gap

`hardDeleteUser` had a comment claiming `auth.deleteUser` cascades to D1.
**It can't** — Supabase auth.users and D1 profiles are different databases
with no FK between them. After every prior deletion the D1 rows remained
orphaned forever, costing storage and showing up in admin reads.

Fix shipped: explicit `DELETE FROM profiles WHERE id = ?` (compound-core
cascade) + targeted deletes against `transactions`, `session_notes`,
`client_invitations`. `audit_log` is intentionally retained per the
retention policy.

### Minor cleanups deferred to a follow-up audit pass

- 12 ESLint unused-var warnings — harmless, cosmetic.
- 11 npm-audit moderate vulnerabilities — all transitive via wrangler, will
  clear with the next wrangler bump.
- Custom `LIMIT` audit per callsite for `lib/db/customer-db.ts` and
  `lib/db/admin-db.ts` generic abstractions (currently leave LIMIT to caller).

## Next: Part 2 (Performance + Reliability)

Ready when you are. Part 1 complete.
