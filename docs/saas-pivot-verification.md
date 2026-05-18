# SaaS Pivot — Verification Checklist

Run through this end-to-end before declaring the pivot production-ready.
None of these checks have been automated yet; this is a manual smoke-test
plan.

## Pre-requisites

- [ ] Migrations `0020_multi_tenant_enums.sql` and `0021_multi_tenant_tables.sql` applied to Supabase (run separately — 0020 must commit before 0021's WHERE clauses can use the new enum values).
- [ ] Env vars set in Cloudflare Pages (Production):
  - `ADMIN_EMAIL` = your email
  - `STRIPE_SECRET_KEY` = `sk_test_...` for staging, `sk_live_...` for prod
  - `STRIPE_PUBLISHABLE_KEY` = matching publishable key
  - `STRIPE_WEBHOOK_SECRET` = `whsec_...` from the webhook endpoint config
  - `STRIPE_MONTHLY_PRICE_ID` = `price_...` for monthly
  - `STRIPE_ANNUAL_PRICE_ID` = `price_...` for annual
- [ ] Stripe Dashboard: webhook endpoint created at `https://<your-domain>/api/webhooks/stripe` with these events enabled:
  - `customer.subscription.created`
  - `customer.subscription.updated`
  - `customer.subscription.deleted`
  - `invoice.payment_succeeded`
  - `invoice.payment_failed`
  - `customer.subscription.trial_will_end`
- [ ] You've promoted your own account to `role='admin'` via SQL: `update profiles set role = 'admin' where id = '<your-id>';`
- [ ] Your profile has a `coach_connection_code` (the 0021 migration generated one for admins).

---

## Billing

- [ ] **New signup** — create a brand-new account via `/signup`. Confirm:
  - Magic link arrives.
  - Lands at `/app/onboarding`.
  - `select plan, status, trial_ends_at from subscriptions where user_id = '<new-id>';` shows `free_trial / trialing` with `trial_ends_at ≈ now + 14d`.
- [ ] **Trial allows access** — finish onboarding, navigate `/app`, `/app/transactions`, `/app/budget`. All reachable.
- [ ] **Trial expiry redirects** — `update subscriptions set status='cancelled' where user_id='<new-id>';` then refresh `/app` → redirected to `/pricing`.
- [ ] **Restore for next test**: `update subscriptions set status='trialing' where user_id='<new-id>';`
- [ ] **Stripe Checkout** — from `/app/settings/billing`, click "Subscribe annual". Lands on Stripe Checkout. Complete with `4242 4242 4242 4242` test card.
  - Redirects back to `/app?checkout=success`.
  - Within seconds, webhook fires; check `subscriptions` row → `status='active', plan='annual', stripe_customer_id` set.
- [ ] **Payment failure** — in Stripe Dashboard, use the test webhook tool to send `invoice.payment_failed` for this subscription. Confirm:
  - `subscriptions.status = 'past_due'`.
  - Email arrives (check Resend logs).
  - Navigate `/app` → redirects to `/app/settings/billing` with banner.
- [ ] **Billing portal** — from `/app/settings/billing` (when sub is active or trialing with stripe_customer_id set), click "Manage billing" → Stripe Customer Portal opens. Update payment method, return.

## Coach connection

- [ ] **Coach code visible** — sign in as admin, navigate `/coach`. Your `MIC-XXXXXX` code is displayed.
- [ ] **Connect** — as a separate customer account, go to `/app/settings/coach`, enter the admin's code, submit.
  - `coach_connections` row created with `status='active'`.
  - Customer sees "Connected coach" panel with admin's name.
  - Admin receives "new client connected" email (check Resend).
  - Customer receives "you're now connected" email.
- [ ] **Coach sees connected client** — sign back in as admin, navigate `/coach`. The customer appears in the list.
- [ ] **Coach views client data** — click into the customer. Page renders with their dashboard data. A new row appears in `coach_access_log`.
- [ ] **Wrong code is rate-limited** — as a third customer, try `MIC-WRONG1` five times. Sixth attempt returns 429.
- [ ] **Disconnect** — as the connected customer, click "Remove coach". Confirm:
  - `coach_connections.status = 'removed'`.
  - Both customer and coach receive disconnect emails.
  - Coach refreshing `/coach` no longer sees this customer.
  - Coach attempting `/coach/[that-customer-id]` directly returns 404.

## Access control

- [ ] **Customer cannot reach /coach** — as a normal customer, navigate `/coach` → 404 (not 403, not redirect).
- [ ] **Customer cannot reach /admin** — as a normal customer, navigate `/admin` → 404.
- [ ] **Coach without connection 404s** — as admin (who is technically a coach too), navigate `/coach/<random-uuid>` for a customer you've never connected to → 404.
- [ ] **Admin email check** — temporarily change `ADMIN_EMAIL` env var to a wrong address and redeploy. Navigate `/admin` → 404. Restore env var.
- [ ] **Subscription gate** — `update subscriptions set status='cancelled' where user_id='<new-id>';` then attempt `/app/transactions` → redirects to `/pricing`. `/app/settings/billing` itself remains reachable.

## Data isolation

- [ ] **RLS coach read** — open Supabase SQL editor logged in as the connected customer (use the Auth → impersonate feature). Query `select * from transactions where user_id = '<other-customer-id>';` → 0 rows.
- [ ] **RLS coach write block** — as the coach session, attempt `update budgets set amount_cents = 1 where user_id = '<connected-customer-id>';` → 0 rows updated (RLS denies; coach SELECT policy only).
- [ ] **Webhook signature verification** — POST a fake event to `/api/webhooks/stripe` with no `stripe-signature` header. Expect 400.
- [ ] **Audit log** — `select action, count(*) from audit_log where created_at > now() - interval '1 hour' group by action;` shows entries for `subscription.updated`, `coach.connected`, `coach.disconnected`, `coach.code_lookup_failed` as expected.

## End-to-end happy path

A user discovers the product, signs up, uses the trial, subscribes, optionally connects a coach, eventually cancels.

1. `/pricing` loads, plans + FAQ readable
2. Click "Start free trial" → `/signup`
3. Enter email → magic link
4. Click link → `/app/onboarding`
5. Complete onboarding steps (Welcome → Profile → Accounts → Budget → Done)
6. Land on `/app`, see dashboard
7. Use the app for ~13 days (or simulate by setting `trial_ends_at` to 2 days from now)
8. Receive trial-ending email
9. Open `/app/settings/billing` → click "Subscribe annual"
10. Complete Stripe Checkout
11. Return to `/app`, subscription is `active`
12. (Optional) `/app/settings/coach` → enter coach code → connect
13. Coach signs in, navigates `/coach`, views connected customer
14. Some time later: customer opens `/app/settings/billing` → Stripe Portal → cancels
15. Webhook fires, subscription goes `cancelled`, customer receives cancellation email
16. Customer next visits `/app` → redirected to `/pricing`
