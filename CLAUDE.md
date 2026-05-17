# Make It Compound — Project Context

## Business Overview
**Name:** Make It Compound
**Type:** Personal finance coaching, education, budgeting app, and content
**Audience:** Middle-income families
**Mission:** Empower middle-income families to take control of their finances — building the knowledge, habits, and confidence to turn everyday dollars into lasting wealth.
**Brand voice:** Motivational, energetic, approachable — not intimidating or overly corporate

---

## Architecture Overview

This is a single Next.js project that serves two distinct experiences:

| Zone | Path | Description |
|---|---|---|
| Marketing site | `/` | Public-facing pages, blog, resources, booking |
| Authenticated app | `/app/*` | Budgeting app — requires login |

The marketing site drives discovery and email capture. Users log in via magic link and land in the `/app/*` budgeting experience. Auth is handled by Supabase. Financial data is pulled via Plaid.

---

## Tech Stack

| Layer | Tool |
|---|---|
| Hosting | Cloudflare Pages |
| Frontend | Next.js (App Router) + Tailwind CSS |
| Language | TypeScript (strict mode) |
| CMS/Blog | Sanity |
| Auth | Supabase (magic link) |
| Database | Supabase (PostgreSQL) |
| Financial data | Plaid (transactions) |
| Courses | Teachable (external) |
| Booking | Calendly (embedded) |
| Email marketing | ConvertKit or Beehiiv |
| Video | YouTube (embedded, not self-hosted) |
| Payments | Invoice via email — no payment processing on site |
| Error tracking | Sentry |

---

## Site Structure

```
/                    → Home (hero, mission, social proof, CTA)
/about               → Story, credentials, who you help
/blog                → SEO content, financial guides (Sanity CMS)
/resources           → Free tools, calculators, lead magnets
/courses             → Links out to Teachable
/work-with-me        → Coaching packages and what to expect
/book                → Calendly embed
/studio              → Sanity Studio (dev only, blocked in prod)

/app                 → App root (requires auth)
/app/dashboard       → Main budgeting dashboard
/app/accounts        → Connected bank accounts
/app/transactions    → Transaction list and categorization
/app/budgets         → Budget setup and tracking
/app/settings        → User settings
/app/onboarding      → First-time setup flow
```

---

## Authentication Flow

- Magic link only — no passwords
- Supabase handles magic link generation, delivery, and session management
- After clicking magic link → lands on `/app/dashboard`
- If new user → redirected through `/app/onboarding` first
- Sessions expire after 30 minutes of inactivity
- Refresh token rotation enabled — old tokens invalidated after use
- Logout invalidates session server-side, not just client-side cookie
- All `/app/*` routes protected via middleware — unauthenticated requests redirect to login

---

## Plaid Integration

- Used to connect bank accounts and pull transaction data
- Plaid Link initiated server-side — only authenticated users can generate a Link token
- Access tokens encrypted with AES-256-GCM before storage in Supabase
- Transactions sync runs as a background job — does not block UI
- Plaid item verified against authenticated user before any data is returned
- Webhook endpoint validates Plaid-Verification signature on every request
- Access tokens revoked via Plaid API when user disconnects a bank or deletes account

---

## Security Implementation

### Non-Negotiables — Always Enforce
- Row Level Security (RLS) enabled on every Supabase table — policies always use `auth.uid()`, never a request parameter
- Supabase service role key never referenced in client-side code — server-side only
- All secrets in environment variables — nothing hardcoded
- userId always read from the session server-side — never trusted from the request body or URL params
- All IDs are UUIDs — no sequential integers anywhere
- CORS locked to production domain and localhost only
- HTTP always redirects to HTTPS

### Encryption
- Field-level encryption on all sensitive values before storage:
  - Plaid access tokens
  - Plaid item IDs
  - Bank account masks
  - Any third-party OAuth tokens
- AES-256-GCM via Node crypto
- Encryption key stored in environment variable — never in code
- Decrypted values never logged, never returned raw to the client

### API Security
- Every protected endpoint validates session token first
- Input validation via Zod on every request body
- Responses strip excess fields — return only what the UI needs
- Error responses are generic — no stack traces, no internal field names
- Request size limits on all endpoints
- Rate limiting via Cloudflare on all routes
- `/api/health` is gated by the `x-health-token` header. Requests without a
  token, or with a wrong token, return **404 with no body** (not 401/403) so
  the endpoint cannot be confirmed to exist. The successful body is
  `{ status, timestamp }` only — no env names, no version, no error
  detail. See [docs/health-check.md](docs/health-check.md).

### Rate Limiting
- Magic link generation: max 5 requests per email per 15 minutes
- Auth endpoints: max 10 attempts per IP per 15 minutes
- Configured via Cloudflare — not application-level

### Audit Logging
Every sensitive event writes to the `audit_logs` table:
- User login and logout
- Failed login attempts
- Any read or write of financial data
- Plaid connection and disconnection
- Account deletion
- Settings changes
- Anomaly detections

Audit log schema: `id, user_id, action, resource_type, resource_id, ip_address, user_agent, timestamp, success`

### Anomaly Detection
Alerts triggered and logged when:
- 10+ failed login attempts from one IP in 10 minutes
- Single user reads 1000+ records in 60 seconds
- Plaid webhook fails signature validation
- Request attempts to access another user's resource

Alerts sent to admin email via environment variable.

### Security Headers (Cloudflare)
- Strict-Transport-Security
- X-Content-Type-Options
- X-Frame-Options
- Content-Security-Policy
- Referrer-Policy
- Permissions-Policy

---

## Database Guidelines

- RLS enabled on every table — no exceptions
- All policies tied to `auth.uid()` — never to a parameter
- Junction tables, metadata tables, and audit tables all have RLS
- Postgres functions using `SECURITY DEFINER` must be audited — they bypass RLS
- Indexes on all foreign keys and frequently queried columns
- Cascade deletes at the database level as a safety net
- All IDs are UUIDs
- Never use `SELECT *` — always specify columns
- Paginate all endpoints that could return large result sets
- Supabase types auto-generated via CLI and used throughout the codebase:
  ```bash
  supabase gen types typescript --project-id your-project-id > types/supabase.ts
  ```

---

## Data Lifecycle

### Account Deletion (full sequence)
1. Revoke all active sessions
2. Revoke all Plaid access tokens via Plaid API
3. Delete all transactions, accounts, and financial data
4. Delete all audit logs for the user
5. Delete the user record
6. Confirm no orphaned records remain

### Bank Disconnection
1. Revoke Plaid access token via Plaid API
2. Delete associated transactions and account records
3. Log to audit_logs

### Data Retention
- Store only what is actively used — no hoarding Plaid response fields
- Plaid access tokens deleted immediately on disconnection
- Logs retained for 90 days then purged

---

## TypeScript Guidelines

- Strict mode enabled in tsconfig — no exceptions
- No `any` types — use proper interfaces or `unknown` with type guards
- Supabase types generated from schema and used everywhere
- All Plaid API response shapes typed explicitly
- All API request and response bodies typed
- No `@ts-ignore` suppressions without a documented comment explaining why
- Zod schemas defined for all API inputs — shared between client and server where possible

---

## Error Handling

- Every API call in the frontend has loading, success, and error states
- Every server-side function has try/catch with typed error responses
- No unhandled promise rejections
- Global error boundary in the frontend catches unexpected crashes
- User-facing error messages are friendly and actionable — no technical jargon
- Plaid Link errors handled explicitly: connection failures, user cancellations, bank errors
- Supabase errors handled explicitly: connection failures, timeouts, constraint violations
- All pages have fallback UI if data fails to load
- 404 and 500 pages styled and implemented
- No stack traces or internal details ever reach the UI

---

## API Resilience

- Exponential backoff retry on all Plaid API calls (429, 500)
- Circuit breaker: 5 consecutive Plaid failures → pause 60 seconds before retry
- Request timeout limits on all external API calls
- Plaid error codes handled explicitly:
  - `ITEM_LOGIN_REQUIRED` → prompt user to reconnect
  - `INSTITUTION_DOWN` → show maintenance message
  - `RATE_LIMIT_EXCEEDED` → retry with backoff
- Graceful degradation: if Plaid is down, app loads with cached data

---

## Background Jobs

- Transaction sync is async — never blocks a user request
- `transactions_sync_queue` table tracks pending and completed syncs
- Webhook processing is idempotent — duplicate webhooks processed only once
- Raw webhook payloads stored before processing for replay capability
- Failed webhooks retried 3 times then moved to `failed_webhooks` table with admin alert
- Reconciliation job checks for stale syncs periodically

---

## Logging

- No `console.log` in production — all logging goes through structured logging utility
- Logging utility: includes timestamp, severity, context — scrubs sensitive fields automatically
- Verbose logging in development only
- Sentry configured for frontend and server-side error tracking
- User context included in Sentry — financial data excluded
- Slow API responses tracked (threshold: 2 seconds)
- Health check endpoint at `/api/health` — gated by `x-health-token`; returns `{ status, timestamp }` only, never env or error details. Unauthorized callers see 404

---

## Performance Guidelines

- No `SELECT *` — always specify columns
- N+1 query patterns prohibited — use batch queries
- Indexes on all frequently queried columns
- Code splitting by route — each page loads only its own code
- Lazy loading for heavy components: charts, data tables, modals
- All images via `next/image` — WebP format, properly sized
- YouTube embedded via `next/third-parties` or `lite-youtube-embed`
- Supabase Realtime subscriptions unsubscribed on component unmount
- Static assets: long cache TTLs with content hashing
- Target Core Web Vitals: LCP < 2.5s, CLS < 0.1, FID < 100ms
- Target Lighthouse score: 90+ across all metrics

---

## Validation (Zod)

All schemas live in `/schemas`:
- Every API request body has a Zod schema
- Every API response from Plaid and Supabase validated before use
- All environment variables validated on startup — app fails fast if required vars missing
- Financial amounts: validated as numbers with decimal precision limits
- Dates: validated as proper formats with range checks
- All strings: maximum length limits enforced

---

## Notifications

### Email (Resend or Postmark)
Transactional emails implemented for:
- Magic link login
- Welcome after onboarding
- Bank connection confirmed
- Bank requires re-authentication
- Unusual account activity
- Account deletion confirmation
- Data export ready

All emails have plain text fallbacks.

### In-App
- Notification system for in-app alerts
- Plaid re-auth required → persistent banner
- Transaction sync errors → user-facing message with action steps
- All notifications dismissable and tracked as read/unread

---

## Environment Variables

```
# Supabase
NEXT_PUBLIC_SUPABASE_URL=
NEXT_PUBLIC_SUPABASE_ANON_KEY=
SUPABASE_SERVICE_ROLE_KEY=          # Server-side only — never expose to client

# Plaid
PLAID_CLIENT_ID=
PLAID_SECRET=
PLAID_ENV=                          # production (not sandbox)
PLAID_WEBHOOK_SECRET=

# Encryption
ENCRYPTION_KEY=                     # AES-256 key — generate with: openssl rand -hex 32

# Sanity
NEXT_PUBLIC_SANITY_PROJECT_ID=
NEXT_PUBLIC_SANITY_DATASET=
SANITY_API_TOKEN=

# App
NEXT_PUBLIC_APP_URL=
ADMIN_ALERT_EMAIL=
HEALTH_CHECK_SECRET=                # Random 32+ char token — uptime monitor and CI send this as x-health-token. Generate with: openssl rand -hex 32. Must also be set as a GitHub Actions repository secret of the same name.

# Marketing
NEXT_PUBLIC_CALENDLY_URL=
NEXT_PUBLIC_TEACHABLE_URL=
NEXT_PUBLIC_YOUTUBE_CHANNEL_ID=

# Monitoring
SENTRY_DSN=
SENTRY_AUTH_TOKEN=
```

**Rules:**
- All secrets validated on startup via Zod — app will not start if any are missing
- `SUPABASE_SERVICE_ROLE_KEY` and `ENCRYPTION_KEY` are server-side only — never prefixed with `NEXT_PUBLIC_`
- Separate values for development, staging, and production
- Cloudflare Pages environment variables set per environment in the dashboard
- `HEALTH_CHECK_SECRET` must also be configured as a GitHub Actions repository secret (Settings → Secrets and variables → Actions) so the post-deploy smoke test can call `/api/health`. Same value in CF Pages, GitHub Actions, and the uptime monitor.

---

## Development Guidelines

- Deploy via GitHub → Cloudflare Pages (automatic on push to main)
- Use Tailwind for all styling — no CSS modules or styled-components
- Use Next.js App Router — not Pages Router
- Sanity Studio at `/studio` in dev — excluded from public in prod
- Calendly embedded as inline widget on `/book`
- Feature flags and debug modes disabled in production
- Run `npm audit` before every production deployment — resolve all high and critical issues
- Supabase types regenerated after every schema change

---

## Pre-Deployment Checklist

- [ ] All environment variables set in Cloudflare Pages production environment
- [ ] Plaid environment set to production (not sandbox)
- [ ] Supabase RLS verified enabled on every table
- [ ] `npm audit` run — no high or critical vulnerabilities
- [ ] Supabase types regenerated from current schema
- [ ] No `console.log` statements in production code
- [ ] No hardcoded secrets anywhere in codebase
- [ ] Sentry active and receiving test events
- [ ] Health check endpoint returning 200
- [ ] All `/app/*` routes verified as protected — unauthenticated access redirects
- [ ] Account deletion flow tested end to end — database verified clean after
- [ ] Plaid webhook signature validation confirmed working
- [ ] Anomaly detection alerts confirmed sending to admin email
- [ ] robots.txt configured — `/app/*` routes set to noindex
- [ ] Privacy Policy and Terms of Service live and linked from footer and login page
- [ ] Uptime monitoring configured

---

## Out of Scope (for now)

- On-site payment processing
- Custom course platform
- Cloudflare Workers / D1 / KV
- SMS-based MFA (TOTP only if MFA added)
- Native mobile app
```