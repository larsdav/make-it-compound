# Security

This document is the canonical reference for Make It Compound's security posture: what's implemented, how the boundaries work, and what to do when something goes wrong.

If you find a vulnerability, **stop reading and email `security@makeitcompound.com`** (or `hello@makeitcompound.com` if that mailbox doesn't exist yet). Please don't open a public issue.

---

## 1. Security measures implemented

### Always-on guarantees

- **Row Level Security enabled on every Postgres table.** No exceptions. Policies use `auth.uid()`, never a request parameter.
- **Service-role key only on the server.** Never reachable from the browser bundle — the `lib/supabase/admin.ts` client throws if instantiated client-side (`createServerClient` from `@supabase/ssr` is used everywhere else).
- **All secrets in env vars, validated by Zod at startup.** Missing required vars = the app fails fast at boot. See [schemas/env.ts](schemas/env.ts).
- **`userId` always read from the session server-side.** Server actions resolve `auth.uid()` and pass it to lib helpers; routes never trust user identifiers from the request body or URL.
- **All IDs are UUIDs.** No sequential integers in user-visible paths.
- **HTTPS everywhere.** Cloudflare Pages redirects HTTP → HTTPS. HSTS configured at the Cloudflare edge.
- **CORS locked.** Same-origin only.

### Authentication & sessions

- **Magic-link only** (no passwords). Email ownership is verified at every sign-in.
- **TOTP MFA** layered on top via `auth.mfa`. Enrollment lands users on `/auth/mfa/enroll` after first sign-in.
- **Session length** — Supabase defaults: 1 h access JWT, 30 d refresh, rotating on each use.
- **Magic-link generation rate-limited** to 5 per email per 15 min (Supabase Auth setting).
- **Auth endpoints rate-limited** to 10 attempts per IP per 15 min via Cloudflare WAF.
- **`auth.admin.signOut(uid, "global")`** invalidates every session server-side. Used by account deletion + (optionally) admin lockout.

### Authorization layers

The same access decision is checked at three points (defense in depth):

1. **`middleware.ts`** — auth gate + subscription gate.
2. **Each route group's `layout.tsx`** — role check (e.g., `(coach)` requires role = coach/admin + approved profile + active subscription).
3. **Server Components + Server Actions** — fine-grained resource ownership checks (e.g., `assertCoachAccess(coachId, customerId)`).

Unauthorized access to `/coach/*` and `/admin/*` returns **404, never 403**, so routes can't be enumerated.

### Encryption (see §2 for the long version)

- **AES-256-GCM** field-level encryption for Plaid access tokens, Plaid cursors, account masks, and coaching notes (legacy + session notes).
- **Decrypted values never logged.** Logging helpers explicitly scrub sensitive fields.
- **`DATA_ENCRYPTION_KEY` env var.** 32-byte hex. Different per environment.

### API surface

- **Every protected endpoint validates the session first.**
- **Zod-validated request bodies.** No raw `req.json()` consumption.
- **Stripped responses.** Only the columns the UI needs.
- **Generic error responses.** No stack traces, no internal field names, no DB error messages.
- **Request body size limits.** Default Next.js limits + per-route stricter limits where relevant.
- **Anti-enumeration health check.** `/api/health` is gated by `x-health-token`; unauthorized callers get 404.

### Rate limiting

| Surface | Limit | Scope |
|---|---|---|
| Magic-link generation | 5 / 15 min | per email |
| Auth POSTs | 10 / 15 min | per IP (Cloudflare WAF) |
| Coach-code lookups | 5 failed / hour | per IP |
| Coach application | 3 / day | per IP |
| Plaid `/api/plaid/refresh-balance` | 5 / min | per IP |

In-process rate limiter (`lib/rate-limit.ts`) for app-level limits; Cloudflare WAF for edge limits.

### Audit logging

Every sensitive event writes a row to `audit_log`:

- Auth events (`auth.login`, `auth.login_failed`, `auth.logout`, MFA enroll/remove)
- Financial reads + writes (`account.read`, `transaction.create`, etc.)
- Plaid connection / disconnect / sync
- Profile + settings changes
- Onboarding milestones
- Account deletion lifecycle
- Subscription events
- Coach connection / disconnection
- Admin actions (prefixed `admin.` or `ADMIN_`)

Schema: `id, user_id, action, resource_type, resource_id, ip_address, user_agent, success, metadata (jsonb), created_at`. Partitioned by month, archived after 90 days, purged after 7 years.

Coach-side data access is logged separately to `coach_access_log` — admins viewing customer data via the coach surfaces are recorded with an `ADMIN_` prefix on the action so the customer's transparency log clearly distinguishes coach access from admin oversight.

### Anomaly detection

`lib/anomaly.ts` watches for:

- 10+ failed login attempts from one IP in 10 min → alert admin
- Single user reads 1000+ records in 60 s → alert admin
- Plaid webhook fails signature validation → log + alert
- Attempted access to another user's resource → log + alert

Alerts go to `ADMIN_ALERT_EMAIL`. The detection runs inside the audit-log write path so there's no separate scheduled scan.

### Plaid item hygiene

- Plaid Items get **automatically revoked** on `customer.subscription.deleted` (Stripe webhook) and on `hardDeleteUser` (account erase). Both call `revokeAllUserPlaidItems(userId, reason)`.
- **Daily orphan detection** flags Plaid Items belonging to cancelled-subscription users in `plaid_orphaned_items`. Admin reviews and confirms manually — we never auto-revoke based on detection alone.
- **Item health webhooks** flip `plaid_items.status='needs_reauth'` on `ITEM_LOGIN_REQUIRED`, `PENDING_EXPIRATION`, `USER_PERMISSION_REVOKED`.

### Webhook signatures

Every inbound webhook verifies its signature **before** any DB write:

| Source | Method |
|---|---|
| Plaid | Plaid-Verification JWT via `jose` (the verification key is fetched + cached) |
| Stripe | `stripe.webhooks.constructEvent` with `STRIPE_WEBHOOK_SECRET` |
| Resend | Svix-format HMAC-SHA256 over `${svix-id}.${svix-timestamp}.${body}`, constant-time compare, ±5 min replay window |

Failed signature verification → 400 with no body.

### Security headers

Configured in `next.config.ts`:

```
X-Content-Type-Options:      nosniff
X-Frame-Options:             DENY
X-XSS-Protection:            1; mode=block
Referrer-Policy:             strict-origin-when-cross-origin
Permissions-Policy:          camera=(), microphone=(), geolocation=()
Cache-Control (/api/*):      private, no-store, no-cache, must-revalidate, max-age=0
```

HSTS is set at the Cloudflare edge (Cloudflare → SSL/TLS → Edge Certificates → Always Use HTTPS + HSTS).

A Content-Security-Policy is **not yet set** — flagged in [GO_LIVE.md](GO_LIVE.md). Once the third-party origin list is finalized (Plaid, Stripe, Cloudflare beacons, Sanity CDN, Resend tracking pixels) a strict CSP can ship without breakage.

---

## 2. Encryption — how it works, where the keys are

### Algorithm

**AES-256-GCM** via Node's built-in `crypto.createCipheriv` / `createDecipheriv` in `lib/encryption.ts`. GCM gives us authenticated encryption (confidentiality + integrity in one primitive). No external library, no key-derivation peculiarities.

### Ciphertext format

Stored values are colon-delimited hex strings:

```
enc:v1:<iv_hex>:<auth_tag_hex>:<ciphertext_hex>
```

- `enc:v1:` — prefix lets us detect ciphertext on read AND lets a future v2 ship alongside v1 without breaking existing rows.
- IV — 96-bit (12 bytes), random per-encryption. **Never reused**.
- Auth tag — 128-bit, GCM-generated.
- Ciphertext — raw AES-GCM output.

### Key derivation

The env var `DATA_ENCRYPTION_KEY` is a 32-byte hex value. It's run through **scrypt** with a per-domain salt to produce four distinct derived keys:

| Domain | Salt suffix | Used for |
|---|---|---|
| `plaid_access_token` | `make-it-compound:plaid_access_token` | Plaid Item access tokens (long-lived bank credentials) |
| `plaid_cursor` | `make-it-compound:plaid_cursor` | `/transactions/sync` cursor — encrypted because it leaks transaction-count metadata otherwise |
| `account_mask` | `make-it-compound:account_mask` | Last-4 digits shown in UI |
| `coaching_notes` | `make-it-compound:coaching_notes` | Coach session notes + legacy admin coaching notes |

Domain separation means a compromise of one key usage doesn't compromise the others.

scrypt parameters: `N=16384`, `r=8`, `p=1`. Intentionally low for the per-field, per-request workload — the entropy comes from `DATA_ENCRYPTION_KEY`, not scrypt cost.

### Where the keys live

| Key | Storage | Who has access |
|---|---|---|
| `DATA_ENCRYPTION_KEY` | Cloudflare Pages environment variables (Production environment) | Platform admin only. NOT committed, NOT logged. |
| `PLAID_SECRET` | CF Pages env | Platform admin only |
| `STRIPE_SECRET_KEY` | CF Pages env | Platform admin only |
| `STRIPE_WEBHOOK_SECRET` | CF Pages env | Platform admin only |
| `SUPABASE_SERVICE_ROLE_KEY` | CF Pages env | Platform admin only |
| `RESEND_API_KEY` / `RESEND_WEBHOOK_SECRET` | CF Pages env | Platform admin only |
| `HEALTH_CHECK_SECRET` | CF Pages env + GitHub Actions repo secret | CI + uptime monitor (same value mirrored) |
| `JOBS_TRIGGER_SECRET`, `RETENTION_TRIGGER_SECRET`, `COST_MONITOR_TRIGGER_SECRET` | CF Pages env + Supabase secrets | Cron triggers |

The `.env.local` file is gitignored. The `.dev.vars` file in the repo is a **template only** with no real values.

### Plaintext passthrough behavior

If `DATA_ENCRYPTION_KEY` is **unset**, `lib/encryption` returns plaintext on encrypt and on decrypt. This lets dev/CI runs work without a real key. Production startup must have it set — Zod requires it (`requiredSchema` in `schemas/env.ts`).

The `isEncrypted(value)` helper checks for the `enc:v1:` prefix so reads transparently handle both shapes during a future key-rotation cutover.

---

## 3. RLS structure

Every Postgres table has RLS enabled. There are six recurring policy patterns; understanding these lets you read any table's policies fluently.

### Pattern A — owner-only

The owner of a row can read + write. Used for: `transactions`, `accounts`, `categories`, `budgets`, `goals`, `debts`, `category_rules`, `net_worth_snapshots`, `data_exports`, `notifications`.

```sql
create policy "<table> owner read"  on public.<table> for select
  using (user_id = auth.uid());
create policy "<table> owner write" on public.<table> for all
  using (user_id = auth.uid())
  with check (user_id = auth.uid());
```

### Pattern B — owner read, service-role write

The owner can SELECT, but writes happen exclusively through server routes using the service-role key. Used for: `subscriptions`, `coach_subscriptions`, `webhook_events`, `transactions_sync_queue`, `failed_webhooks`, `audit_log`.

```sql
create policy "<table> owner read" on public.<table> for select
  using (user_id = auth.uid());
-- NO insert/update/delete policies — only service-role bypasses RLS.
```

### Pattern C — coach read via active connection

A coach with an active `coach_connections` row can SELECT a customer's owned data. Added on top of Pattern A; never replaces it. Used for: `profiles`, `accounts`, `categories`, `transactions`, `budgets`, `goals`, `debts`, `transaction_splits`, `net_worth_snapshots`.

```sql
create policy "coach reads connected <table>" on public.<table> for select
  using (public.is_coach_of(user_id));
```

`is_coach_of(p_customer_id)` is a `SECURITY DEFINER` function that checks for an active connection where `coach_id = auth.uid()`.

### Pattern D — admin reads everything

Admin can SELECT everything via `is_admin()`. Used everywhere alongside Pattern A or B.

```sql
create policy "<table> admin read" on public.<table> for select
  using (public.is_admin());
```

`is_admin()` checks `auth.uid()`'s `profiles.role = 'admin'`. The app-layer `/admin/*` gate ADDITIONALLY requires `user.email === ADMIN_EMAIL` to defend against a stolen-session-with-elevated-role scenario.

### Pattern E — append-only audit

INSERT-only, no UPDATE/DELETE policies. Used for: `audit_log`, `coach_access_log`, `cost_alert_history`, `email_events`.

Read access varies — `coach_access_log` is readable by the customer (their transparency log) and by the coach and admin; `audit_log` is admin-only.

### Pattern F — strict privacy boundary

Used for **session_notes** (coach-private). Only the owning coach can read/write; admin can read; **clients have no policy at all** even though their data is referenced. This is a deliberate hardline — a coach's private notes about a client are never accessible to the client, even with admin escalation.

### How writes happen

Most user-driven writes flow through a server action that uses the user-auth Supabase client (subject to RLS). Sensitive writes (webhook handlers, Plaid sync, lifecycle jobs, admin actions) use the **service-role client** which bypasses RLS — and each call site that does this scopes the write to a `user_id` filter defensively, so a future bug elsewhere can't accidentally widen access.

---

## 4. Incident response

A graduated response based on severity. When in doubt, **escalate up** rather than down.

### Severity tiers

| Tier | Definition | Examples |
|---|---|---|
| **SEV-1** | Active data exfiltration, public exposure of secrets, unauthorized admin access | Service-role key leaked publicly; admin password compromised; row-level data leak observed in the wild |
| **SEV-2** | Confirmed breach pathway, no observed exploitation | Critical vulnerability discovered; misconfigured webhook accepting unsigned events |
| **SEV-3** | Suspected breach, anomaly under investigation | Spike in failed logins; unusual data access pattern flagged by anomaly detector |
| **SEV-4** | Operational degradation with security relevance | Plaid sync failing silently; webhook signature failures climbing |

### SEV-1 — first 30 minutes

1. **Confirm the breach.** Don't act on speculation — verify the data path and the affected scope before any rollback. Open the admin audit log and grep for the suspicious event.
2. **Contain.**
   - If a secret is leaked: rotate immediately (see §5).
   - If a specific user account is compromised: `auth.admin.signOut(uid, "global")` to revoke all sessions; set `profiles.role = 'customer'` to drop any elevated permissions.
   - If admin's own account is compromised: someone else with CF Pages access must rotate `ADMIN_EMAIL` to a different mailbox they control, then sign out the original.
3. **Preserve evidence.**
   - Snapshot the `audit_log` rows around the incident: `SELECT * FROM audit_log WHERE created_at > '<incident-time>' - interval '6 hours' ORDER BY created_at;`
   - Snapshot `coach_access_log` (if a coach surface is involved).
   - Snapshot the relevant `webhook_events` rows.
   - Export to a private location BEFORE the partition's archival window fires (see retention schedule).
4. **Notify legal counsel.** If financial data was exfiltrated, breach-notification obligations may apply.
5. **Notify affected users** within the timeframe required by jurisdiction. The user-facing email lives in `sendUnusualActivityEmail`; mass-send via a one-off script using the admin client.

### SEV-2 — same day

1. Confirm the vulnerability with a reproducible test case.
2. Patch in a private branch. Deploy via Cloudflare Pages preview first; verify the fix; then promote to production.
3. Audit historical logs for any actual exploitation (per the SEV-1 evidence preservation, but post-hoc).
4. Disclose to affected users if exploitation is found.

### SEV-3 / SEV-4 — within a week

1. Triage from the audit-log + anomaly-detector output.
2. Patch or apply a workaround. Document.
3. Add detection or testing so the same anomaly is caught earlier next time.

### Post-incident

Write a short post-mortem **with the incident as the anchor, not the people**: what happened, when, what we did, what we'd do differently. Store in `docs/postmortems/<date>.md` (create the directory if it doesn't exist). The goal is faster response next time, not blame.

---

## 5. Rotating API keys and secrets

The rotation procedure varies per key because every external service handles it slightly differently. **Always rotate the new key into production env vars BEFORE invalidating the old one**, to avoid downtime.

### Supabase service-role key

The most sensitive secret in the system. Compromise = full DB access.

1. Supabase Dashboard → Project Settings → API.
2. Click **Generate new service-role key**. Don't invalidate the old one yet.
3. Copy the new key into Cloudflare Pages env (`SUPABASE_SERVICE_ROLE_KEY`) → save.
4. Trigger a redeploy of the current commit so the worker picks up the new value: Pages → Deployments → ⋮ → Retry deployment.
5. Verify: hit `/admin` while signed in as admin. If you can see metrics, the new key is live.
6. Back in Supabase, **invalidate the old key**.
7. Update GitHub Actions secrets if any workflow uses it.

### Supabase anon key

Less sensitive (it's in the public bundle) but still rotates periodically.

Same procedure, but also clear browser caches / bust the build hash by pushing a no-op commit so old anon-key bundles don't stay cached. Most users will be fine — the anon key is validated server-side via the service-role key relationship.

### `DATA_ENCRYPTION_KEY`

Rotating this is the most involved because **every encrypted column in the DB is keyed off the current value**. A naive rotation breaks every Plaid token, every coaching note, every encrypted mask.

To rotate:

1. Generate a new key: `openssl rand -hex 32`.
2. Write a one-shot migration script `scripts/rotate-encryption-key.ts` (NOT committed) that:
   - Reads the current `DATA_ENCRYPTION_KEY` from env.
   - Reads the new key from a CLI argument.
   - For every encrypted column (Plaid tokens, cursors, masks, notes):
     - Decrypt with old key.
     - Re-encrypt with new key.
     - Update the row.
   - Runs row-by-row in a transaction, with progress logging.
3. Schedule a maintenance window. Stop the worker queue (`transactions_sync_queue` writers) so no new ciphertext lands mid-rotation.
4. Snapshot the database.
5. Run the rotation script against production.
6. Update Cloudflare Pages env to the new key. Redeploy.
7. Verify Plaid sync still works (call `/api/plaid/refresh-balance` for one Item and confirm it returns balances).
8. Drop the snapshot only after 24 h of clean operation.

This procedure has never been exercised in production. Document timing the first time it happens.

### Stripe keys

1. Stripe Dashboard → Developers → API keys.
2. Click **Roll key** on the secret key. Stripe gives you a 12-hour overlap window.
3. Update CF Pages env (`STRIPE_SECRET_KEY`). Redeploy.
4. After 12 h, the old key auto-expires.
5. Webhook secret (`STRIPE_WEBHOOK_SECRET`) is rotated separately: Developers → Webhooks → endpoint → Roll secret. Update CF Pages env. Wait 12 h for the old secret to deactivate.

### Plaid keys

1. Plaid Dashboard → Team Settings → Keys → Rotate.
2. Plaid issues the new key alongside the old; both work simultaneously for ~30 days.
3. Update CF Pages env (`PLAID_SECRET`). Redeploy.
4. Verify a sync succeeds. After 24 h of clean operation, return to Plaid and invalidate the old key.

### Resend keys

1. Resend Dashboard → API Keys → Create new key → grant the same scopes.
2. Update CF Pages env. Redeploy.
3. Verify an email sends (the next `sendInviteEmail` or similar).
4. Revoke the old key.

Webhook secret (`RESEND_WEBHOOK_SECRET`) is rotated from Resend Dashboard → Webhooks → endpoint → Roll. Same overlap pattern.

### Cron / edge function bearer secrets

For `HEALTH_CHECK_SECRET`, `JOBS_TRIGGER_SECRET`, `RETENTION_TRIGGER_SECRET`, `COST_MONITOR_TRIGGER_SECRET`:

1. Generate new value: `openssl rand -hex 32`.
2. Update **all** the places that need it:
   - CF Pages env
   - GitHub Actions repo secret (for `HEALTH_CHECK_SECRET`)
   - Supabase Functions secret (for the edge function triggers): `supabase secrets set RETENTION_TRIGGER_SECRET=...`
   - The uptime monitor's HTTP header config (for `HEALTH_CHECK_SECRET`)
   - Cloudflare Cron Triggers config (for `JOBS_TRIGGER_SECRET`)
3. The new value takes effect immediately. There's no overlap — the old value stops working as soon as the new one is saved.

Coordinate the change so all consumers update inside the same window (a few minutes of failed triggers is acceptable; an hour is not).

### Cloudflare API tokens

If a CF API token leaks (used for CI deployment):

1. Cloudflare Dashboard → My Profile → API Tokens.
2. Revoke the leaked token.
3. Create a new one with minimum-needed permissions (Pages: Edit; Workers Scripts: Edit if applicable).
4. Update GitHub Actions secrets.
5. Run the next CI build to confirm.

---

## 6. Things explicitly OUT of scope here

- **DDoS handling** — Cloudflare manages this at the edge. No app-level mitigation.
- **PCI compliance** — we never see card data; Stripe handles all card collection in their hosted Checkout / Portal.
- **GLBA / SOC 2** — not pursued at current scale. The architecture wouldn't require major changes when we do; the audit-logging + RLS posture already aligns.
- **Bug bounty** — no formal program. Researchers can email `security@makeitcompound.com` directly.
