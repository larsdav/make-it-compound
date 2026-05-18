# Go-live runbook

Everything the code can't do for you — the dashboard work, the third-party
configuration, the manual smoke test. Work through in order.

**Estimated time:** ~1 day if Stripe products + Cloudflare creds are at hand.

---

## 1 · Stripe products (Dashboard work)

Create five products in the Stripe Dashboard at https://dashboard.stripe.com/products.

| Product | Price | Recurring | Use |
|---|---|---|---|
| Compound Monthly | $12 / month | monthly | consumer Compound |
| Compound Annual  | $108 / year | yearly  | consumer Compound (Annual) |
| Compound for Coaches — Starter | $49 / month | monthly | coach platform, 10-client cap |
| Compound for Coaches — Growth  | $99 / month | monthly | coach platform, 30-client cap |
| Compound for Coaches — Pro     | $199 / month | monthly | coach platform, unlimited |

For each, copy the price ID (`price_…`) and paste into the corresponding env var
in Cloudflare Pages (next step).

### Webhook endpoint

Add a webhook endpoint pointing at `https://makeitcompound.com/api/webhooks/stripe`.
Subscribe to these events:

- `customer.subscription.created`
- `customer.subscription.updated`
- `customer.subscription.deleted`
- `customer.subscription.trial_will_end`
- `invoice.payment_succeeded`
- `invoice.payment_failed`

Copy the signing secret (`whsec_…`) to `STRIPE_WEBHOOK_SECRET` in Cloudflare Pages.

---

## 2 · Cloudflare Pages env vars

In Pages → your project → Settings → Environment Variables, set the
**Production** group:

```
# Supabase
NEXT_PUBLIC_SUPABASE_URL          = (Supabase project URL)
NEXT_PUBLIC_SUPABASE_ANON_KEY     = (Supabase anon key)
SUPABASE_SERVICE_ROLE_KEY         = (Supabase service-role key)

# Encryption — generate with: openssl rand -hex 32
DATA_ENCRYPTION_KEY               = (64 hex chars)

# Plaid (production — NOT sandbox)
PLAID_CLIENT_ID                   = (Plaid dashboard)
PLAID_SECRET                      = (Plaid dashboard, prod env)
PLAID_ENV                         = production
PLAID_WEBHOOK_SECRET              = (set per Plaid item config)
PLAID_COST_PER_ITEM               = 0.50   # update if contract differs

# Resend
RESEND_API_KEY                    = re_…
RESEND_FROM_EMAIL                 = noreply@makeitcompound.com

# Stripe (paste price IDs from step 1)
STRIPE_SECRET_KEY                 = sk_live_…
STRIPE_PUBLISHABLE_KEY            = pk_live_…
STRIPE_WEBHOOK_SECRET             = whsec_…   # from step 1 webhook
STRIPE_MONTHLY_PRICE_ID           = price_…
STRIPE_ANNUAL_PRICE_ID            = price_…
STRIPE_COACH_STARTER_PRICE_ID     = price_…
STRIPE_COACH_GROWTH_PRICE_ID      = price_…
STRIPE_COACH_PRO_PRICE_ID         = price_…

# Admin
ADMIN_EMAIL                       = (your platform admin email)
ADMIN_ALERT_EMAIL                 = (same as above, or a shared inbox)

# Shared secrets — generate each with: openssl rand -hex 32
HEALTH_CHECK_SECRET               = (64 hex chars)
JOBS_TRIGGER_SECRET               = (64 hex chars)
RETENTION_TRIGGER_SECRET          = (64 hex chars)
COST_MONITOR_TRIGGER_SECRET       = (64 hex chars)

# Captcha
NEXT_PUBLIC_TURNSTILE_SITE_KEY    = (Cloudflare Turnstile widget)

# Sanity, ConvertKit, GA, Calendly — leave existing values
```

Mirror `HEALTH_CHECK_SECRET` to a GitHub Actions repository secret of the same
name so the post-deploy smoke test can probe `/api/health`.

---

## 3 · Supabase — apply migrations + schedule edge functions

### Migrations

From a shell with `SUPABASE_ACCESS_TOKEN` set and `supabase link` already
pointing at the prod project:

```bash
supabase db push
# Verifies 0027 + 0028 + 0029 land cleanly. Re-runnable.
```

Then regenerate types:

```bash
supabase gen types typescript --project-id <project-id> > supabase/types.ts
```

Compare the diff against the hand-maintained file. Existing rows should match
exactly; new tables from 0028 should appear under `Tables`.

### Edge functions

```bash
supabase functions deploy nightly-retention      --no-verify-jwt
supabase functions deploy daily-cost-monitor     --no-verify-jwt

supabase secrets set RETENTION_TRIGGER_SECRET=$(openssl rand -hex 32)
supabase secrets set COST_MONITOR_TRIGGER_SECRET=$(openssl rand -hex 32)
```

Mirror those two secrets back into Cloudflare Pages so the app and the
function agree on the bearer token (if you ever hit the function from the
app itself).

In the Supabase Dashboard → Edge Functions → schedule:

| Function | Cron |
|---|---|
| `nightly-retention`  | `30 3 * * *` (03:30 UTC daily) |
| `daily-cost-monitor` | `0 13 * * *` (13:00 UTC daily) |

Add the partition-maintenance schedule via the SQL editor (one-time):

```sql
select cron.schedule(
  'maintain-monthly-partitions',
  '15 3 * * *',
  $$select public.maintain_monthly_partitions();$$
);
```

---

## 4 · Email deliverability

In Resend → Domains, verify `makeitcompound.com` and add the SPF, DKIM, and
DMARC records to the domain's DNS. Coach-application and client-invitation
emails go to spam without these.

---

## 5 · Resolve `[PLACEHOLDER]` markers

```bash
grep -rn "\[PLACEHOLDER" app/ components/
```

Each match must be replaced before launch:

- **Hero screenshot** — swap `/images/lifestyle.jpg` for a real Compound dashboard.
- **Three testimonials** — replace each `[PLACEHOLDER]` quote, name, badge.
- **Pricing finalisation** — confirm `PRICE_MONTHLY_USD` / `PRICE_ANNUAL_USD`
  match Stripe.

---

## 6 · Smoke test (staging or first prod deploy)

Run this end-to-end on a fresh browser session. Each step should produce the
described outcome.

### Consumer

1. `/signup` → enter email → magic link arrives within 60 s.
2. Click magic link → land on `/app/onboarding`.
3. Complete onboarding → land on `/app`.
4. `/app/settings/billing` → "Start subscription" → Stripe Checkout completes →
   redirected back to `/app` with `?checkout=success` toast.
5. Confirm `subscriptions.status='active'` in Supabase.
6. Cancel the subscription via Stripe portal → `/app` should redirect to
   `/app/settings/billing` and show "Welcome back".

### Coach platform

7. `/coaches/apply` → submit application → confirmation email arrives,
   admin-notice email arrives.
8. Sign in as admin → `/admin/applications` → approve the applicant.
9. Welcome email arrives at applicant's address with their `MIC-XXXXXX` code.
10. Applicant signs in → lands at `/coach/onboarding` → picks Starter →
    Stripe Checkout completes.
11. `/coach` renders with the new coach dashboard.
12. `/coach/invite` → enter a fresh email → invitation arrives within 60 s.
13. Click `signup?invite=<token>` in a private browsing window → sign up →
    coach should see the new connected client in `/coach`.
14. Coach adds a session note at `/coach/clients/<id>/notes` → note visible
    only to that coach.
15. Client signs in → `/app/settings/coach` shows the connection and the
    transparency log entry.
16. Client removes coach → coach's `/coach/clients/<id>` returns 404 on next
    request.

### Limits

17. On a Starter (10-client) account, send 11 invitations and accept 10 →
    11th invite should be blocked at redemption with `coach_at_limit`.

---

## 7 · Post-launch follow-ups (low priority)

These are deferred from earlier audits — track but don't block launch:

- **Rename `middleware.ts` → `proxy.ts`** (Next 16 deprecation; emits build
  warning, still works).
- **Wire @sentry/nextjs** when you want a real dashboard.
  [lib/observability.ts](lib/observability.ts) has the swap recipe in its
  trailing comment — about a 20-line change.
- **A11y pass** — 12 remaining lint warnings are pre-existing unused-vars in
  legacy files. Rename to `_foo` to clear them; no functional impact.
- **Bundle slim-down** — `recharts` (770 KB) and `jspdf` (500 KB) are the
  biggest single chunks. Lazy-load behind explicit user action.
- **Backfill audit log** — migration 0028 auto-approves existing coach/admin
  rows with no audit entry. Not a problem unless an auditor asks "who
  approved Coach X" and the answer is "the migration".

---

## 8 · Rollback plan

| Surface | Roll back by |
|---|---|
| Cloudflare Pages deployment | "Rollback" button in the deployments list |
| Stripe price/products | Archive the bad price, repoint env vars to the previous one, redeploy Pages |
| Supabase migration | Migrations are idempotent + additive; revert by deploying a new `0030_revert_*.sql`. NEVER drop the tables created in 0028 — coach data is destroyed |
| Edge function schedule | Pause from Dashboard; no data loss because runs are idempotent |
| Plaid webhook | Set `PLAID_ENV=sandbox` temporarily to detach; real items keep working from the cache layer |

Keep the dashboards open in tabs during the first hour after launch:

- Cloudflare Pages deployments
- Stripe events log
- Supabase logs (filter on `webhook_events`)
- Resend deliverability (last 24h)
