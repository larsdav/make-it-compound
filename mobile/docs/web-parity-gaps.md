# Web Parity Gaps — Mobile App

Features available on web that are not in the mobile app, as of the Session-3
exit (2026-06-10). Priority 1 = should be in the first post-launch sprint;
5 = low priority / may never need mobile.

What mobile DOES have (for orientation): full consumer surface (dashboard
with insights + net worth, budget with MoM trends, transactions with
search/filters/date range, accounts + Plaid Link incl. re-auth, goals/debts
data via API, settings incl. CSV export, biometric app-lock flag, push), the
onboarding flow, and the full coach zone (client roster + health, client
dashboard/budget/transactions read-only, session notes CRUD with templates,
client invites, in-app messaging, coach settings).

## Consumer

| Feature | Web Location | Priority | Reason for Deferral |
|---------|-------------|----------|---------------------|
| Budget "cover" flow (move money between envelopes) | /app/budget | 1 | API exists (`/api/budget/cover` + stable error codes); needs a mobile sheet UI |
| Bills / bill reminders | /app/bills | 2 | Web bills page (recurring bill tracking + reminders); mobile only gets the email/push reminders — no screen |
| Cash-flow forecast | /app/forecast | 3 | Projects low weeks + AI narrative; no mobile screen |
| Analytics page (spend charts) | /app/analytics | 3 | Charting-heavy; deferred with the no-Skia decision (no victory-native) |
| Interest / compound calculators | /app/interest | 4 | Marketing-adjacent calculators |
| Subscriptions page (recurring merchants) | /app/subscriptions | 2 | `/api/insights/recurring` wrapped; no screen (price-change alerts arrive via push/email only) |
| Taxes summary | /app/taxes | 4 | Seasonal; `/api/tax-summary` unwrapped |
| Client-side coach settings (sharing controls) | /app/settings/coach | 3 | Mobile has connect/disconnect on the Coach tab; granular sharing settings stay web |
| Settings → Data page (full export/import surface) | /app/settings/data | 3 | Mobile exports current-month CSV only (see Data export row below) |
| Household coverage-ended flow | /app/household-coverage-ended | 3 | Edge billing state; web handles it; mobile shows the generic paywall |
| Goals screens (list/detail/contribute UI) | /app/goals | 1 | Endpoints wrapped in `lib/api.ts` since Session 1; no screens yet — coach tab + dashboard don't surface goals |
| Debts screens (list/detail/payment UI) | /app/debts | 1 | Same as goals — API wrapped, no screens |
| Monthly reports reader (+ PDF download) | /app/reports | 2 | `/api/reports/monthly` wrapped; needs a reader screen + PDF share |
| Notification center (bell / in-app feed) | /app (bell) | 2 | Push deep links cover the urgent path; feed screen not built |
| Net-worth history chart + milestones | /app/net-worth | 2 | Mobile shows live net worth + MoM trend only; history/milestones (`/api/net-worth/*`, `/api/milestones`) not surfaced |
| Health score | /app (dashboard) | 3 | `/api/health-score/*` exists; intentionally kept off the mobile dashboard to reduce density |
| Manual transaction create | /app/transactions | 2 | `POST /api/transactions` exists; mobile list is read-from-bank-first; add a compose sheet post-launch |
| Transaction splits UI | /app/transactions | 3 | Split data renders flat on mobile; split editing is web-only |
| Transaction links (transfer pairing) | /app/transactions | 4 | Niche; `/api/transaction-links` unwrapped |
| Category manager (rename/merge/rules/tax lines) | /app/settings/categories, /app/settings/rules | 3 | Mobile can create/archive categories only; rules engine UI is web-only |
| CSV/OFX/QFX import | /app/transactions (CsvImport) | 4 | Deliberate: file dialog + client-side parse is a desktop workflow (Session-1 decision) |
| Retirement holdings + projection | /app/retirement | 3 | Web-only per the 2026-06-10 deferral note; `app/api/funds/*` shapes unverified |
| Household management (invite/remove members) | /app/settings/household | 2 | Mobile shows members read-only; invite/remove via `/api/household/invite` not wired |
| Pay schedule editor | /app/settings (pay schedule) | 3 | `/api/pay-schedule` unwrapped |
| Data export (full account archive) | /app/settings | 3 | Mobile exports current-month CSV; full archive (`/api/account/export`) is step-up-gated — needs mobile step-up first |
| Account deletion (in-app completion) | /app/settings | 2 | Mobile flow exists but routes to web on the step-up 403 (no mobile `mic-mfa-step` yet — known Session-2 deviation) |
| MFA enrollment / recovery-code management | /app/settings/security | 2 | Mobile VERIFIES TOTP at login; enrollment + recovery codes stay web |
| Session revoke (other devices) | /app/settings/security | 3 | Step-up-gated; same blocker as deletion |
| Avatar upload | /app/settings/profile | 4 | `/api/profile/avatar` unwrapped; cosmetic |
| Stripe checkout (new subscription purchase) | /pricing → checkout | 3 | Deliberate: mobile manages via Stripe Portal only — App Store IAP rules; Reader-exemption form is a pre-launch item |
| Annual upsell flow | /app/settings/billing | 4 | Same App-Store-rules caveat |
| "Ask Compound" AI search/chat | /app (ask) | 3 | `/api/ask`, `/api/search` unwrapped; meaningful build |
| Weekly AI insight card + wins | /app dashboard | 3 | Mobile ships the deterministic `/api/insights/spending` rail instead; AI card (`/api/insights/latest`, `/api/wins/latest`) not surfaced |
| Budget category drag-to-reorder | /app/budget | 4 | Deliberate (Sessions 2+3): no REST surface writes `categories.sort_order`, and the mobile list intentionally sorts over-budget-first — a manual order would fight the triage sort. Revisit only with product demand |

## Coach

| Feature | Web Location | Priority | Reason for Deferral |
|---------|-------------|----------|---------------------|
| Session brief (AI pre-session summary) | /coach/clients/[id] | 1 | Endpoint exists (`/api/coach/clients/[id]/session-brief`); add a card on the client dashboard next sprint |
| Action items (assign/track client tasks) | /coach/clients/[id] | 2 | Server Actions only — needs REST mirrors |
| Goal proposals | /coach/clients/[id] | 2 | Server Actions only — needs REST mirrors |
| Meeting cadence scheduling | /coach/clients/[id] | 3 | Server Actions only |
| Client snapshot PDF / compliance export | /coach/clients/[id] | 3 | Endpoints exist; PDF share-sheet flow not built |
| Coach insights dashboard | /coach/insights | 3 | Aggregated practice analytics; web is the right surface |
| Outreach / bulk messaging | /coach/outreach | 4 | Desktop workflow |
| Bulk invites + connection-code card + resend | /coach/invite | 3 | Mobile sends single email invites; bulk/code management stays web |
| Coach onboarding checklist | /coach/onboarding, /coach (checklist) | 4 | One-time setup, better on web |
| Coach profile/branding/slug/billing | /coach/settings | 5 | Deliberate: mobile links out to the web settings page (in-app browser) |
| Coach application flow | /coaches/apply | 4 | Multi-step form, better on web |

## Platform / other

| Feature | Web Location | Priority | Reason for Deferral |
|---------|-------------|----------|---------------------|
| Admin panel | /admin/* | 5 | Admin-only, stays web |
| Blog / resources / marketing pages | /blog, /resources | 5 | Marketing content, web-only |
| Sanity Studio | /studio | 5 | Dev-only CMS |
| Realtime invalidation (WebSocket) | app-wide | 2 | Mobile relies on staleTime + pull-to-refresh; NotificationHub DO socket not wired |
| Mobile step-up auth (`mic-mfa-step`) | n/a (infra) | 1 | Blocks account delete / data export / session revoke parity — needs a server bearer-compatible step-up |
| Coach-zone lapsed-subscription UX | /coach (layout gate) | 3 | Web redirects a lapsed coach to billing; mobile shows the roster (server still enforces invite limits). Add a banner/gate using a coach-sub field on boot |

**Closed in the 2026-06-10 post-audit pass** (previously priority-1 rows
here): legal re-acceptance (boot `staleLegalDocs` + `POST /api/legal/reaccept`
+ blocking screen in both zones), min-version kill switch (`UpdateGate` in
the root layout — launch + foreground, fail-open), and biometric app-lock
enforcement (`AppLock` covers the signed-in session on cold start and
background return).
