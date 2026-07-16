# Web ↔ Mobile Parity — Status

**As of the Session-5 full-parity pass (2026-06-10 evening), every buildable
parity gap is closed.** The mobile app mirrors the entire consumer + coach
product surface. What remains off-mobile is listed below as a *deliberate
non-goal* with its rationale — nothing here is "not built yet"; revisit a row
only if its rationale stops being true.

## What mobile has (full inventory)

**2026-07-01 coach-payments client view:** the client side of coach invoicing
(v1 track-only) is mirrored — top-of-dashboard `OutstandingInvoiceBanner` (not
dismissible, mirrors the web component) + read-only `ClientInvoicesCard` folded
into settings → Subscription (`GET /api/invoices`); "Pay" opens the coach's own
external pay link (store-safe, never an in-app payment); `coach_invoice`
notifications route to the subscription screen and ride the `coach-activity`
Android channel. Coach-side invoicing UI stays web-only (row below).

**2026-06-22 parity sweep additions (edit/delete/add gaps closed):** delete a
manual transaction (transaction detail → `DELETE /api/transactions/[id]`;
`isManual` now on the wire row so the affordance only shows for manual rows);
multi-select bulk actions on the transactions list (long-press or "Select" →
categorize / mark one-off / delete via `POST /api/transactions/bulk`, now with
an `exclude` op + the shared `dbBulkSetExcludedFromRate` helper); edit/delete a
goal contribution or debt payment ledger entry (tap the row on an *unlinked*
goal/debt → `PATCH`/`DELETE /api/goals/<id>/contribute/<entryId>` and the debt
`/pay/<entryId>` mirror); profile "Complete your paycheck" pre-tax fields
(401k/match/HSA + gross income — feed the real savings rate / FI date);
notification budget-alert threshold % + nudge cadence selectors (were
boolean-only); coach next-session date on the cadence card (drives the 24h
auto-brief email); coach resend a pending invitation (`GET /api/coach/invites`
list + `POST /api/coach/invites/[invitationId]/resend`, both new REST mirrors).

**2026-06-12 parity audit additions:** category savings targets (sinking
funds — budget category sheet, `GET/PUT/DELETE /api/budget/targets`),
Interest Paid screen (`(app)/interest.tsx`, `GET /api/interest`, incl. Set
APR + 1098 entry + payoff what-if on shared `amortize`), stale-subscription
snooze ("Still active" in the override sheet, op `snooze_stale`), and
one-tap "Always use this category" rule learning (PATCH `createRule`).

**Consumer:** dashboard (insights rail, weekly AI insight + win, coach action
items/goal proposals, net-worth stat, notification bell with unread badge,
quick-links rail; accounts moved off the dashboard 2026-06-10 — only a
reconnect-needed banner surfaces there), budget (MoM trends, rollover
enable/disable per envelope, rollover/carryover callouts, cover/
move-money sheet, category CRUD), transactions (search/filters/date range,
swipe-categorize, manual create, splits shown read-only, per-category
colors), accounts (grouped by bank like web's "Bank" lens, manual account
add/edit/delete, Plaid rename, per-bank disconnect) + Plaid Link incl.
re-auth, categories manager (settings: name/icon/color/kind/flow-role edit,
archive/restore — 2026-06-10), auto-categorization rules (settings:
create/delete/apply with the web page's conflict analysis — 2026-06-10),
goals (list/detail/create/edit/delete, contribute/
withdraw, merchant auto-apply rules), debts (list/detail/create/edit/delete,
log payment, auto-apply rules), bills (recurring bills + income, cadence
labels matching web incl. weekly/biweekly; month total uses the web
calendar's occurrence projection; tap a row to pin frequency or mark
"not a bill" with undo — 2026-06-11), subscriptions corrections (same
override sheet — 2026-06-11), Safe-to-Spend hero on the dashboard (web
formula — 2026-06-11), 12-week cash-flow forecast (same
`lib/forecast-build.ts` projection as web, AI low-week narratives),
analytics (cash-flow trend + category breakdown), subscriptions (recurring
merchants, price-change/stale badges), monthly reports reader + PDF share,
net-worth history + milestones, tax summary, compound calculator, Ask
Compound, notification center, realtime invalidation (NotificationHub DO
socket, foreground-only), settings (profile + avatar upload, household
invite/remove, pay-schedule editor, notification prefs, security: biometric
lock, MFA enrollment/unenroll + recovery codes, session list/revoke/
revoke-others, month CSV export, full data archive (step-up), in-app account
deletion (step-up)), onboarding, legal re-accept gate, UpdateGate, AppLock.
**Budget methods (Gap 3, 2026-06-11):** method picker + welcome-back
migration interstitial, all four onboarding flows (three-bucket / zero-based
/ 50-30-20 / custom), method-aware dashboard sections with manual
transaction mapping, setup-in-progress + choose-method cards, household
partner-view banner, settings → Budget method (self-serve change flow,
coach-managed + partner messages), restore-offer screen (incl. custom
stale-bucket force path), coach client-card method rollups + method-changed
banner with acknowledge.

**Coach:** roster + health, client dashboard (AI session brief, action items
assign/done/dismiss, goal proposals propose/withdraw, meeting cadence,
snapshot + compliance PDF exports, read-only budget/transactions), session
notes CRUD, client invites, in-app messaging, lapsed-subscription banner,
coach settings.

**Platform:** bearer step-up auth (`POST /api/auth/step-up` + `x-mic-step-up`
header — unlocks deletion/export/session-revoke/recovery-codes), realtime
socket, native push, kill switch, biometric lock.

## Deliberate non-goals (web-only by design)

| Surface | Why it stays web |
|---|---|
| CSV/OFX/QFX import | File dialog + client-side parse is a desktop workflow (Session-1 decision) |
| Testimonial submission (`/app/share-your-story`) | One-shot, email-link-driven flow — the Win-of-the-Week email links here, and that link opens the web app. The REST mirror exists (`POST /api/testimonials`, stable code `testimonial_locked`), so a mobile screen can be added without server work if demand appears (2026-07-07, growth WS-11) |
| All billing (checkout, trial start, plan switch, payment method, portal) | **Store-safe / login-only (2026-06-24).** Apple App Review 3.1.1/3.1.3 + Google Play Billing forbid selling — or linking out to an external checkout/portal for — an in-app digital subscription not sold via native IAP, and we have no native IAP. So mobile has NO billing API surface and NO in-app purchase/manage CTA: the subscription gate Paywall and the subscription settings screen are read-only and point the user to makeitcompound.com as plain text. Web keeps the full Paddle checkout/portal/change-plan flow. Revisit only with native IAP or Apple's External-Link-Account entitlement / Google's external-offers program. **Regulatory update (2026-06-26 research):** our current setup sits in Google Play's **consumption-only exemption** (no in-app purchase UI at all) — fully approved, fee-free, no enrollment, not region-restricted, and NOT tied to any injunction's expiry, so it's the durable baseline. Post Epic-v.-Google (injunction effective 2025-10-29), a US app may ALSO add a disclosed web-checkout link via Google's **External Content Links Program** (US-only, enrollment + API + a Google interstitial); Google currently assesses **no fee** on those external-link transactions but explicitly reserves the right to impose one (10–25% floated, unverified). DON'T build this yet: the freedom + fee-waiver are tied to the injunction (expires 2027-11-01) and a March-2026 settlement still unapproved as of mid-2026. Apple's link-out entitlement is the iOS analog. Re-evaluate once the settlement is approved and the long-term external-link fee is actually known. |
| Budget category drag-to-reorder | No REST surface writes `sort_order`, and the mobile list intentionally sorts over-budget-first (triage); a manual order would fight it |
| Transaction split EDITING (display now exists) | Narrowed 2026-07-15: the detail response (`transactionDetailResponseSchema.splits`) now carries the breakdown and the mobile detail screen DISPLAYS it (list rows still render a split parent as a single row). Editing (create/edit/remove a split) stays web-only — the dense multi-row editor is a wide-screen workflow, and the server-side amount-edit guard (409 `has_splits`) assumes edits resolve splits first. Revisit editor on product demand |
| Client-side coach sharing controls (granular) | Mobile has connect/disconnect; the granular sharing matrix is a rare, deliberate decision better made on a big screen |
| Settings → Data import surface | Pairs with CSV import (above) |
| Household coverage-ended flow | Edge billing state; web handles the resolution flow, mobile shows the standard paywall |
| Cancellation + reactivation screens (`/app/settings/cancel`, `/app/reactivate`, dashboard welcome-back banner — Gap 5) | Same store-policy constraint as billing (above): cancellation/resubscription are payment flows handled on the web; mobile's subscription screen shows read-only status and points to makeitcompound.com. The coach-side "Subscription ended" client badge IS mirrored (ClientCard) |
| Retirement holdings + projection | Desktop-first analysis surface (dense holdings table + long-horizon projection charts sized for wide screens), and its `app/api/funds/*` responses are not `satisfies`-pinned in `schemas/api/responses.ts` — mirroring would first require pinning those shapes to the mobile contract. Holdings VALUES already reach mobile through account balances/net worth; only the per-fund breakdown + projection stay web-only |
| Email change | Verification round-trip handled by the web flow (noted in the profile screen) |
| Coach insights dashboard / outreach / bulk invites / profile-branding-billing / application flow | Desktop practice-management workflows; mobile links out where relevant. (The Gap-10 onboarding checklist IS on mobile since Gap 12 — its methodology/template steps link toward the web tools) |
| Household invite acceptance | Invite emails link to `/signup?household_invite=<token>` — invitees typically have no account yet, and signup + legal acceptance are the web flow. Existing-user acceptance rides the same page; there is no in-app accept screen on either platform |
| Subscriptions attention cards (creep / price-hike / possibly-cancelled rollups) + their month-scoped dismissal | Mobile surfaces the same signals as per-row badges on each merchant row; the summary rollup cards are a wide-screen presentation layer (2026-06-11 one-row dismissable-cards change) |
| Admin panel, blog/resources, Sanity Studio | Not product surfaces |
| Tablet multi-column / two-pane layouts (web desktop's `lg:` grids, settings rail, coach client-detail `1fr_360px` split) | **Adaptive foundation only (2026-07-06, deliberate):** on Android large screens the app rotates and caps/centers its single-column layouts (`constants/layout.ts` + `Screen`/sheets/`TabBar` — see mobile/CLAUDE.md §Adaptive layout), but does NOT mirror the web portal's desktop multi-column compositions. Phone-first product; revisit if tablet usage shows up in analytics. iPad support is likewise deferred (`ios.supportsTablet: false`) — flipping it triggers App Store iPad screenshot/review requirements pre-launch |
| Post-restore gap-review hint (dashboard "transactions need review" banner) | The gap range lives in `budget_setup.method_data` (`gap_review_from/to`), read server-side by the web RSC dashboard — no REST surface exposes it yet. Everything else about restore IS mirrored (Gap 3, 2026-06-11); add an optional field to a summary/boot response if product wants the hint on mobile |
| Coach custom template builder + per-client override editor + methodology settings | Desktop practice-management workflows (same bucket as the coach insights dashboard above); the coach REST routes exist if product demands them on mobile |
| Booking scheduler embed + ingest (`components/coach/SchedulerEmbed.tsx`, `POST /api/coach/booking-ingest`) | Web embeds the coach's Calendly/Cal.com widget in-app and ingests the booking-success `postMessage` to set the coach's next-session pointer. The **ingest route is mobile-ready** (plain REST); the missing piece is a RN screen that hosts the widget in a WebView and forwards its event via injected-JS `onMessage` (RN has no `window.postMessage`). The coach's "session booked" notification already reaches mobile via `notify()` FCM fanout, and `/api/coach/mine` already ships `bookingUrl` — so mobile can already deep-link out to the coach's scheduler today. Revisit the in-app WebView embed on demand |
| Method-scoped semantic transaction search ("smart matches" affordance) | `POST /api/app/transactions/search` exists and is mobile-ready; the affordance is deferred until the web UX settles — plain FTS search is already on mobile |
| Subscriptions: add a missing subscription (web "+ Add" merchant picker → `force_include`) | `/api/recurring/overrides` has no `force_include` op and there's no candidate-merchant list endpoint (the web picker is server-fed from 6mo of txns). Mobile can exclude / set-frequency / snooze / clear, but can't promote a merchant the detector missed. Revisit if mobile users hit it — needs a `force_include` op + a candidates endpoint |
| Subscriptions: pin expected charge amount + tolerance (web "Edit $" → `amountOutOfBand` / "Off expected" badge) | Power-user precision feature; `/api/recurring/overrides` has no expected-amount op. The "Off expected" badge isn't rendered on mobile rows either. Low demand — revisit with the `force_include` op above if we expand the mobile override sheet |
| Coach payments — COACH-side invoicing UI (`/coach/payments`, client-detail "Outstanding" card / "Bill client") | **v1 web-first, deliberate defer** (docs/coach-payments-v1-design.md decision 5) — desktop practice-management workflow, same bucket as the coach insights dashboard above. The coach REST surface is fully mobile-ready (`/api/coach/payments/*`, shapes `coachService*`/`coachInvoice*`) — only the coach RN screens are deferred; revisit once v1 validates demand. **The CLIENT side is NOT deferred — it's on mobile since 2026-07-01** (dashboard `OutstandingInvoiceBanner` + read-only `ClientInvoicesCard` on settings → Subscription; `coach_invoice` push/bell taps route there): READ-ONLY with payment routed OUT to the coach's own link — the same store-IAP-safety stance as billing/cancellation above (Compound never collects the money; the coach's out-of-band pay link opens in the browser). |
| Wrapped share-CARD (PNG) generation/share (`GET /api/wrapped/card`, web `ShareCardActions`) | Mobile shares the **public Wrapped LINK** instead (2026-07-09: `(app)/wrapped.tsx` → `POST /api/wrapped/share` → native share sheet) — richer for the recipient (live page + signup CTA vs a static image) and no authenticated-binary→share-sheet plumbing. The card endpoint is mobile-ready if a PNG share is ever wanted (same fetch-with-Bearer pattern as lib/share-pdf.ts) |
| In-app browsing/search of transactions older than 24 months | **Shared web+mobile boundary, not a mobile-only gap.** The transactions list + FTS search query the hot D1 table only on BOTH platforms — months past the 24-month hot window are archived to R2 and drop out of interactive browsing/search everywhere (deliberate; R2 archives are per-user NDJSON with no filter/sort/search — see specs/data-lifecycle-and-retention.md). Older detail is recoverable via **Export** (web-only, per the CSV/OFX row above) and per-category totals persist in `transaction_monthly_summary`. Both platforms should show an archive-aware EmptyState pointing to export when a filter lands entirely in the archived range. Do not "fix" this by R2-backing the mobile list |
| Receipt PEEK dialog on the transactions list (web 📎-badge → `ReceiptPeekDialog`, 2026-07-16) | Desktop affordance: on web the row expands in place, so seeing a receipt otherwise costs a navigation. On mobile, tapping a row already lands on the detail screen — where receipts, extraction, and item chips render — one tap away; a second modal path would duplicate it. The item-SEARCH half of the same change (receipt line-item matches in the list `q` search + the "Receipt: …" row hint) IS on mobile (wire field `receiptItemMatch`) |
| Learn-more blog links (`LearnMoreLink`, `lib/content/learn-more-map.ts`) | Web-only for now (2026-07-14). Contextual "Learn more ↗" links next to jargon (sinking funds, debt avalanche/snowball, envelope, zero-based, budget methods, couple budgeting) open a marketing blog article in a new browser tab — lower value on mobile, where leaving the app to an external browser tab is more disruptive than on web and there's no in-app content surface for it yet. Revisit with an in-app browser (e.g. `expo-web-browser` in-app tab) rather than a bare external link. |

## Notes for future changes

The top-of-CLAUDE.md parity rule still applies: any NEW web behavior ships
with its REST mirror + mobile implementation in the same change, or gets an
explicit row added here with a rationale. This file should stay short — if
it's growing, parity is slipping.
