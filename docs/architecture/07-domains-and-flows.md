# 07 · Domains & End-to-End Flows

The flows that span middleware → worker → DB → consumer → external services. Each is a
sequence diagram plus the invariants you must not break, linking into the authoritative
[`specs/`](../../specs/) for full contracts. Read this to understand how the pieces you
learned in 01–06 actually move data.

---

## 1. Signup → onboarding → first budget

```mermaid
sequenceDiagram
    participant U as User
    participant FE as Web/Mobile
    participant MW as middleware
    participant API as Server Action / api
    participant SUPA as Supabase
    participant DB as D1 core
    U->>FE: enter email (Turnstile)
    FE->>API: request magic link (token verified, fwd to Supabase CAPTCHA)
    API->>SUPA: signInWithOtp
    SUPA-->>U: magic-link email (Resend-templated)
    U->>FE: click link
    FE->>SUPA: establish session (cookie web / secure-store mobile)
    U->>MW: GET /app
    MW->>DB: profile (KV-cached) — onboarding_completed_at NULL
    MW-->>U: redirect /app/onboarding
    U->>API: wizard (Welcome+terms → Profile → Accounts) → method setup
    API->>DB: write profile, legal acceptance, budget_setup(method_data)
    API->>DB: set onboarding_completed_at + invalidateProfileCache
    MW-->>U: /app now allowed
```

Invariants: legal acceptance is version+content-hash pinned; `onboarding_completed_at` is
a cached profile column (bust on write); the wizard hands straight into the chosen budget
method's setup. Specs: [auth-and-sessions.md](../../specs/auth-and-sessions.md),
[budget-methods.md](../../specs/budget-methods.md).

---

## 2. Connecting a bank (Plaid) + initial sync (Workflow)

```mermaid
sequenceDiagram
    participant U as User
    participant FE as Accounts page
    participant API as /api/plaid/*
    participant PLAID as Plaid
    participant WF as PlaidOnboardingWorkflow (consumer)
    participant Q as PLAID_QUEUE
    participant DB as D1 core+ledger
    U->>FE: Connect an account → Plaid Link
    FE->>API: /plaid/exchange (public_token)
    API->>API: cap checks (household ≤20, duplicate detect)
    API->>PLAID: exchange → access_token (encrypted)
    API->>DB: insert plaid_items
    API->>WF: start PlaidOnboardingWorkflow
    WF->>PLAID: pull accounts → backfill transactions → recurring streams
    WF->>DB: insert accounts, transactions, recurring_streams
    WF->>DB: categorize (rules → links → AI ≥0.7) + warm caches
    WF-->>U: notify (NotificationHub) — ready
    Note over PLAID,Q: Ongoing: Plaid webhook → PLAID_QUEUE → lib/plaid/sync (consumer)
```

Invariants: account id from session only; per-account cost model (`PLAID_COST_PER_ACCOUNT`,
household cap = breakeven backstop); webhook is the steady-state path, the `*/30`
reconcile cron self-heals stuck jobs; everything-store merchants never auto-map. Spec:
[plaid-integration.md](../../specs/plaid-integration.md).

---

## 3. Editing a transaction (the parity + cache path)

```mermaid
sequenceDiagram
    participant FE as Web (action) / Mobile (api)
    participant M as lib/mutations/transactions.ts
    participant DB as D1 ledger+core
    participant KV as KV_CACHE
    participant DO as NotificationHub
    FE->>M: dbUpdateTransactionCategory(userId, txnId, categoryId)
    M->>DB: openWriteSession → UPDATE → flushBookmark
    M->>M: learn category rule (back-apply current month) if offered
    M->>KV: invalidateRecurringCaches(userId) [recurring+bills+income+dashboard-agg+wealth]
    M->>KV: invalidateCategoriesForUser if category changed
    M->>DO: poke → realtime invalidation
    M-->>FE: { ok, ...satisfies TxnResponse }
```

Invariants: `kind='transfer'` vs `flow_role` (set `flow_role` alone and savings
double-counts as spend); `budgetSpendExclusionClause` (transfers **and** one-off flags)
for budget-judgment aggregates; the **same** mutation helper serves web + mobile; bust
the caches you wrote. Spec:
[transactions-and-categorization.md](../../specs/transactions-and-categorization.md).

---

## 4. Billing webhook (Paddle is the single writer)

```mermaid
sequenceDiagram
    participant PA as Paddle
    participant WH as /api/webhooks/paddle
    participant BP as getBillingProvider().parseWebhook
    participant Q as BILLING_QUEUE
    participant C as consumer (billing handler)
    participant DB as D1 core
    participant KV as KV_CACHE
    PA->>WH: event (HMAC Paddle-Signature)
    WH->>BP: verify + parse → CanonicalBillingEvent
    WH->>Q: enqueue (idempotent via webhook_events)
    Q->>C: apply event
    C->>DB: write subscriptions / coach_subscriptions / sponsored_seats (ONLY writer)
    C->>DB: lifecycle (cancelled_at, plan_tier, last_active_method, coach_connections.inactive_at)
    C->>KV: invalidateProfileCache + invalidateGateCache (+ invalidateSponsoredClientGates)
```

Invariants: **all** processor interaction goes through `getBillingProvider()`
(`lib/billing`); the webhook is the **only** writer of subscription tables; `billing_*_ref`
columns are opaque; cancellation **stamps, never deletes** method data; reactivation
restores within 12 months; sponsored seats are the 3rd app-access gate with a 14-day
grace. Spec: [subscriptions-and-billing.md](../../specs/subscriptions-and-billing.md).

---

## 5. Account deletion (soft → Workflow hard delete)

```mermaid
sequenceDiagram
    participant U as User
    participant API as settings/data (step-up)
    participant DB as D1 core
    participant CRON as hourly cron (consumer)
    participant MAIN as /api/jobs/hard-delete
    participant WF as AccountDeletionWorkflow
    U->>API: Delete account (MFA step-up)
    API->>DB: set deletion_scheduled_at (7-day grace) + invalidateProfileCache
    Note over U,DB: within grace: sign-in lands on /auth/deletion-scheduled → cancel
    CRON->>MAIN: grace expired (service binding, JOBS_TRIGGER_SECRET)
    MAIN->>WF: start AccountDeletionWorkflow
    WF->>DB: explicit deletes across all 6 DBs (NO cascade) + R2 cleanup + archival
    Note over WF,DB: audit_log is RETAINED by design (never DELETE FROM audit_log)
```

Invariants: no cross-DB cascade, so deletes are explicit and ordered; `audit_log` is
preserved (a legal erasure of a parent is registered in `lib/audit-known-breaks.ts`, never
hand-deleted). Spec:
[data-lifecycle-and-retention.md](../../specs/data-lifecycle-and-retention.md).

---

## 6. An AI answer ("Ask Compound")

```mermaid
sequenceDiagram
    participant U as User
    participant API as /api/ask
    participant OPT as isAiOptedOut?
    participant VEC as Vectorize (user-isolated)
    participant AI as Workers AI (via AI Gateway)
    U->>API: question
    API->>OPT: check profiles.ai_opt_out
    alt opted out
        OPT-->>U: deterministic fallback (no model, no embedding)
    else allowed
        API->>VEC: retrieve user's relevant transactions (metadata-isolated)
        API->>AI: classify → answer (observe-not-advise, plain text)
        AI-->>U: cached, plain-text answer
    end
```

Invariants: any AI surface that puts user data in a prompt/embedding must check
`isAiOptedOut` and serve a deterministic fallback; Vectorize is user-isolated by metadata;
summaries live in `lib/ai/summaries/[method]/` (method-agnostic output shapes); Ask AI is
a **Plus-tier** feature (402 `plus_required` on base). Spec:
[ai-features.md](../../specs/ai-features.md).

---

## 7. Notifications & realtime (the bell + invalidation)

```mermaid
sequenceDiagram
    participant SRC as any mutation / cron
    participant FO as FANOUT_QUEUE (if many recipients)
    participant DO as NotificationHub DO (1 per user)
    participant FE as Web + Mobile (WebSocket)
    participant PUSH as FCM + Web Push (VAPID)
    SRC->>DO: enqueue notification + realtime invalidation
    alt one→many (coach→clients, household)
        SRC->>FO: fanout
        FO->>DO: per-recipient
    end
    DO->>FE: WebSocket push (unread count + invalidate query keys)
    DO->>PUSH: native/web push (respecting notification_preferences)
```

Invariants: one `NotificationHub` per user; realtime invalidation is what makes an open
client refresh without a TTL; push respects prefs + the prod-guard outbound suppression
on non-prod. Spec: [notifications-and-realtime.md](../../specs/notifications-and-realtime.md).

---

## 8. Where each domain's full contract lives

| Domain | Spec |
|---|---|
| Plaid (link, sync, cost, health) | [plaid-integration.md](../../specs/plaid-integration.md) |
| Billing (consumer+coach, tiers, seats, cancellation) | [subscriptions-and-billing.md](../../specs/subscriptions-and-billing.md) |
| Transactions & categorization (kind/flow_role, splits, rules) | [transactions-and-categorization.md](../../specs/transactions-and-categorization.md) |
| Budget methods (the six, resolution, mapping, change/restore) | [budget-methods.md](../../specs/budget-methods.md) |
| Budgets/goals/debts (envelope, expected income, cover, net worth) | [budgets-goals-debts.md](../../specs/budgets-goals-debts.md) |
| Coach platform (apply/approve, invites, notes, limits) | [coach-platform.md](../../specs/coach-platform.md) |
| AI features | [ai-features.md](../../specs/ai-features.md) |
| Notifications & realtime | [notifications-and-realtime.md](../../specs/notifications-and-realtime.md) |
| Auth & sessions (magic link, MFA, step-up, Turnstile) | [auth-and-sessions.md](../../specs/auth-and-sessions.md) |
| Security (identity, encryption, audit, anomaly, headers) | [security.md](../../specs/security.md) |
| Data lifecycle & retention | [data-lifecycle-and-retention.md](../../specs/data-lifecycle-and-retention.md) |
| Background jobs & workers | [background-jobs-and-workers.md](../../specs/background-jobs-and-workers.md) |
| Mobile & API surface | [mobile-and-api.md](../../specs/mobile-and-api.md) |
| Home value (AVM) | [home-value-integration.md](../../specs/home-value-integration.md) |
| Marketing/content/legal | [marketing-content-legal.md](../../specs/marketing-content-legal.md) |
| Database & migrations | [database-and-migrations.md](../../specs/database-and-migrations.md) |

That's the whole system: [01](01-system-architecture.md) the picture, [02](02-infrastructure.md)
the infra, [03](03-request-lifecycle-and-auth.md) the request path, [04](04-data-model.md)
the data, [05](05-web-app.md)/[06](06-mobile-app.md) the clients, and these flows tying
them together — with [`specs/`](../../specs/) for the exact contracts.
