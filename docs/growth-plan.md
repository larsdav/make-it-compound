# Growth Plan — Retention & Acquisition Workstreams

Status: PROPOSED (not started). Drafted 2026-07-07 from a code audit of existing
retention/acquisition mechanisms. This is a planning artifact, not a behavioral
spec — when a workstream ships, its behavior gets documented in the matching
`specs/` file per the normal rule, and its row here gets a status update.

Context: signups opened in production 2026-07-07. The retention stack is
already deep (daily safe-to-spend push, weekly digest, Win-of-the-Week, monthly
reports, AI re-engagement, day-1/7/30 winback, cancel survey + pause offer,
12-month reactivation window, Paddle Retain). The acquisition stack is thin:
no referral program, no attribution capture, no card-free product access, no
indexable comparison pages, mobile app unshipped. This plan closes both sets of
gaps in dependency order.

---

## Phase 0 — Decisions & prerequisites (before building)

These block or reshape the workstreams below. Nothing in Phase 1 depends on
them, so Phase 1 can start immediately in parallel.

### D1. Card-wall strategy (reshapes WS-8; biggest scope swing in the plan)

Today a new user has zero app access until Paddle checkout with a card
(`lib/auth/bootstrap.ts`, `gateForApp` in `middleware.ts`; the card-free
bootstrap was deliberately removed 2026-06-24). Options, cheapest first:

| Option | Scope | Trade-off |
|---|---|---|
| (a) Status quo | 0 | Highest-friction funnel; conversion unmeasured until WS-1 lands |
| (b) Public consumer demo with fixture data | ~4 days | Prospect sees product pre-card; no unit-economics risk; pattern already exists (`app/(main)/coaches/demo/`) |
| (c) Card-free 14-day trial | ~1 week | Better top-of-funnel; re-opens the Plaid-cost exposure that motivated the 2026-06-24 removal |
| (d) Free tier, manual accounts only | ~2–3 weeks | Best top-of-funnel; near-zero marginal cost (no Plaid, no AI); permanent product-line decision |

**DECIDED 2026-07-07: option (c) SHIPPED** — 14-day card-free trial tracked
locally (`ensureSubscription` restored in the shared bootstrap; Paddle Prices
carry no trial, so checkout charges immediately — founder removed the trial
from the Paddle price items). The demo page (b) remains a cheap optional
add-on; the free tier (d) is off the table for now.

### D2. Referral mechanics (shapes WS-9)

Reward type (give-a-month/get-a-month via a 100%-off-one-cycle Paddle discount
is the working assumption), qualification trigger (first *paid* charge, never
trial start), and abuse caps. See WS-9 for the proposed defaults — approve or
amend before build.

**DECIDED 2026-07-07:** give-a-month-get-a-month — BOTH sides get one free
billing cycle via a 100%-off-one-cycle Paddle discount on the referee's first
PAID charge (never trial start); an annual subscriber's reward is a prorated
(1/12-of-annual) discount applied to their next renewal. Cap: **12
reward-months per referrer per year** ("refer 12 friends, use Compound free"
is the headline; worst case = one free sub per referrer). Self-referral
blocked (same user/household), every grant audited.

### D3. Coach directory public + affiliate (shapes WS-10)

Making the directory public is low-risk (coaches already opt into public
indexing via `acceptingClients` on `/c/[slug]`). The affiliate/rev-share layer
is a business-model decision — defer it; ship attribution first so the choice
is informed.

**DECIDED 2026-07-07:** directory goes PUBLIC at `/coaches`, reusing the
existing `acceptingClients` consent (the same flag that already makes a
coach's `/c/[slug]` page indexable), with a heads-up email to coaches before
launch. Affiliate/rev-share: **deferred until WS-1 attribution shows real
signup volume via coach pages** — no payout plumbing on a guess.

### P0. Paddle sandbox verification pass — RESOLVED 2026-07-07

Paddle is live and verified in production (founder-confirmed 2026-07-07), so
there is no verification prerequisite. New provider-surface calls added by
WS-6 (plan change) and WS-9 (discount create/apply) get ordinary sandbox
testing inside their own workstream — no separate gate.

---

## Cross-cutting obligations (apply to every workstream)

Restated once here instead of per-workstream. Each item below is an existing
repo contract from CLAUDE.md / specs:

1. **Spec + doc updates ship in the same change** as the code (each workstream
   lists its spec targets).
2. **REST mirror + shared helper**: every new consumer-facing Server Action gets
   a `/api/*` mirror, both calling one `lib/mutations/` helper; response shapes
   in `schemas/api/responses.ts`; stable error codes, never renamed.
3. **Mobile parity**: mirrored in `mobile/`, or explicitly deferred with a
   rationale in `mobile/docs/web-parity-gaps.md` (rationale-only list) and a
   note in `mobile/docs/session-handoff.md`. Gate changes must hit BOTH
   `middleware.ts` and `app/api/mobile/boot/route.ts` (independent code paths —
   the 2026-07-06 lesson).
4. **New screens get named skeletons** (web `loading.tsx` +
   `components/skeletons/screens/`, mobile `mobile/components/skeletons/`).
5. **Brand tokens only** — no hardcoded hex; marketing site light-only.
6. **Analytics**: new `CompoundEvent`s appended (blob1–4 position-frozen,
   planTier=blob5); dotted method-aware events via `trackEvent()`.
7. **Email**: user-facing transactional stays on Resend via `trackedSend`;
   Cloudflare Email Sending only for the five digest `MARKETING_TYPES` + admin
   alerts; all senders respect `suppressOutboundMessaging()` on deployed dev.
8. **Migrations**: `-- Apply to: compound-<db>` comment, applied to BOTH envs
   at deploy (step 0 of the deploy procedure).
9. **New AI surfaces** check `isAiOptedOut` and ship a deterministic fallback.
10. **Notification types**: new types added to the `NotificationType` enum
    (`lib/types/db.ts`), routed in `lib/notifications.ts` fan-out AND the mobile
    push-routing mirror (`mobile/lib/push.ts`); user gating via
    `notification_preferences`.

---

## Phase 1 — Quick wins (target: weeks 1–2, ~9–13 dev-days total)

Independent of all Phase-0 decisions. Ordered by leverage-per-day.

### WS-1: Attribution capture (UTM + referrer + HDYHAU) — SHIPPED 2026-07-07
(consent-gated on the cookie banner's Accept)

Everything else in this plan is unmeasurable without it. Ship first.

- **First-touch cookie**: set in `middleware.ts` on marketing-route requests
  when `utm_*` params or an external `Referer` are present and no cookie exists
  yet — JSON payload `{source, medium, campaign, referrer, landing, ts}`,
  ~90-day expiry, HttpOnly (only the server reads it). First-touch wins;
  never overwrite.
- **Signup stamp**: read the cookie in the signup path (`lib/signups.ts` /
  `lib/auth/bootstrap.ts`) and persist. New table `signup_attribution`
  (core DB migration: user_id PK, source/medium/campaign/referrer/landing,
  hdyhau, created_at) rather than widening `profiles` (avoids the
  profile-cache-invalidation contract for write-once data).
- **"How did you hear about us"**: optional select on `SignupForm.tsx`
  (search / a coach / friend / social / podcast / other+free-text). Mobile
  signup screen gets the same field (verify the mobile signup flow's current
  fields during implementation).
- **Analytics**: append attribution source as a new blob on
  `onboarding_started` / `trial_started` (append-only per the blob contract).
- **Compliance sweep**: cookie disclosure on `/cookies` + privacy policy;
  no PII in analytics blobs (source/medium only, never raw referrer URLs with
  query strings).
- **Specs**: `specs/auth-and-sessions.md` (signup flow),
  `docs/product-analytics.md`.
- **Deliberately out of scope**: A/B testing infra. Funnel comparison uses the
  existing Analytics Engine events before/after changes.

### WS-2: Compound interest calculator + sitemap repair — SHIPPED 2026-07-07

The brand is literally "Make It Compound" and the site has no compound-interest
calculator — the single most obvious SEO asset available.

- `components/calculators/CompoundInterestCalculator.tsx` following the
  `DebtPayoffCalculator.tsx` pattern; page at
  `app/(main)/resources/compound-interest-calculator/`.
- Inputs: principal, monthly contribution, APY, years, compounding frequency.
  Outputs: growth chart (brand palette, light-only), contributions-vs-growth
  breakdown table, "your money doubles in ~N years" callout.
- SEO: long-form explainer copy below the tool, `FAQPage` JSON-LD via the
  existing `components/seo/JsonLd.tsx`, OG image, metadata.
- Soft CTA: "This is hypothetical — see your real compounding" → `/signup`.
- **Sitemap repair (same change)**: `app/sitemap.ts` currently omits the three
  existing calculator pages, `/coaches/demo`, `/help`, `/security`,
  `/subprocessors`, `/dpa`, and the public `/c/[slug]` coach pages. Add all of
  them (coach pages only while `acceptingClients`, matching their existing
  index rule).
- Cross-link from homepage, `/resources`, and blog-post footers.
- **Spec**: `specs/marketing-content-legal.md` (marketing surface list).

### WS-4: Goal/milestone celebration notifications — SHIPPED 2026-07-07
(expanded per founder request: goal completed + halfway, debt paid off, weekly
net-worth ladder pushes; one `milestones_enabled` pref on both platforms; also
fixed the latent 0077 CHECK bug that was silently dropping coach_message /
coach_invoice / subscription_superseded bells)

The highest-emotion product moments currently celebrate only client-side.

- **Goal completed**: `app/api/goals/[goalId]/contribute/route.ts` already
  flips `status='completed'` server-side — add `notify()` with new type
  `goal_completed` (email via Resend + push + in-app). Sweep every other path
  that can complete a goal (manual status edit, auto-apply) during
  implementation so the trigger is at the shared mutation seam, not one route.
- **Net-worth milestones**: `lib/milestones/net-worth.ts` currently evaluates
  at dashboard render (banner only). Add server-side detection on the nightly
  cron (existing 09:00 UTC fan-out in `src/workers/queue-consumer.ts`):
  households crossing a ladder rung since the last-notified marker get
  `net_worth_milestone` notify(). Store the high-water mark (small D1 column or
  reuse the existing KV dismissal keys — decide in implementation; D1 preferred
  for durability).
- **Preferences**: new toggles in `notification_preferences` (migration) +
  settings UI on web and mobile + REST mirror.
- **Push routing**: add both types to `mobile/lib/push.ts` routing and Android
  channel mapping.
- Consider folding a `goal_completed` win into `lib/wins/detector.ts` so the
  Friday wins email picks it up too (dedupe against the immediate
  notification).
- **Specs**: `specs/notifications-and-realtime.md`,
  `specs/budgets-goals-debts.md`.

### WS-5: Onboarding-abandonment nudge email — SHIPPED 2026-07-07

- `src/workers/cron/budget-method-events.ts` already detects abandonment
  (24–48h, emits `onboarding.abandoned` analytics event) — add an email send at
  the same detection point: "your setup is N steps from done", resume link,
  checklist state. One per user ever (dedupe column or KV flag), skip if
  completed since, respect `suppressOutboundMessaging()`.
- Resend transactional (user-facing) via `trackedSend`.
- **Specs**: `specs/background-jobs-and-workers.md` (cron inventory),
  `specs/budget-methods.md` (onboarding flow note).

### WS-7: Household invite expiry reminder — SHIPPED 2026-07-07
(reminder = automatic re-send with a rotated token, since the DB stores only
the token hash; `reminder_sent_at` dedupe via migration 0118)

- Fold into `src/workers/cron/daily.ts`: invites expiring within 48h →
  one reminder email to the invitee. Dedupe via `reminder_sent_at` column on
  the invite row (migration).
- **Spec**: wherever household invites are documented
  (`specs/subscriptions-and-billing.md` household section — verify exact home).

### WS-11: Lead-magnet gating + testimonial collection — SHIPPED 2026-07-07
(bug found & fixed along the way: the Starter Kit xlsx existed in /public but
was linked NOWHERE — it now debuts as the email-gated featured download)

- **Gate ONE resource** (Family Budget Starter Kit): email + Turnstile form →
  existing `/api/subscribe` path with newsletter topic → deliver the file link
  by email (feeds the Resend audience; keeps other resources open).
- **Testimonial collection**: in-app prompt shown after a win notification
  fires ("mind sharing what's working?") → small form → new `testimonials`
  table (core DB) → admin review queue on `/admin` → approved quotes populate
  the existing homepage testimonials section → flip
  `NEXT_PUBLIC_SHOW_TESTIMONIALS`. Requires explicit consent checkbox
  (name/initial display choice). Mobile: defer the prompt with a
  web-parity-gaps rationale, or mirror if trivial — decide at build.
- **Specs**: `specs/marketing-content-legal.md` (testimonials governance —
  consent + display rules).

---

## Phase 2 — Compounding assets (target: weeks 3–5, ~12–17 dev-days)

### WS-3: Comparison landing pages `/compare/*` — SHIPPED 2026-07-07
(ynab/monarch/mint + index; content grounded in docs/competitive-matrix.md
with honesty rules — hedged competitor claims, trademark disclaimers, and a
"choose them if" concession on every page; footer PDF link repointed to the
hub; per-page Satori OG images deferred)

- `app/(main)/compare/[competitor]/page.tsx` with static params
  (`ynab`, `mint`, `monarch`) + a `/compare` index. Content already written in
  `public/resources/compound-vs-alternatives.pdf` — convert to indexable pages;
  keep the PDF as a download.
- Honest feature-matrix component, pricing comparison, migration path
  ("switching from X" section that later links WS-12's importer).
- Per-page OG images (reuse the Satori pattern from
  `app/(main)/blog/[slug]/opengraph-image.tsx`), `FAQPage` JSON-LD, sitemap
  entries, footer + pricing-page internal links.
- Mint page angle: Mint is shut down — "Mint alternative" is a permanent
  high-intent query with no incumbent defending it.
- **Spec**: `specs/marketing-content-legal.md`.

### WS-13: App-store submission — ~1–2 weeks calendar (mostly checklist, not code)

The CLAUDE.md mobile pre-launch checklist is the source of truth; remaining
unticked items:

1. Store listing assets from `mobile/docs/app-store-metadata.md` (copy + 10
   screenshots per platform).
2. `mobile/.env` per env + `compound://auth/verify` in the Supabase redirect
   allowlist.
3. Migration 0018 (`device_tokens`) applied to all D1 envs.
4. iOS APNs auth key uploaded to Firebase Cloud Messaging settings.
5. `public/.well-known/*` placeholders: iOS team ID + Android SHA-256.
6. KV `mobile:version:ios` / `mobile:version:android` set (UpdateGate).
7. EAS project env vars (`EXPO_PUBLIC_SUPABASE_URL`, `_ANON_KEY`,
   `_SENTRY_DSN`); confirm `EXPO_PUBLIC_TURNSTILE_SITE_KEY` in EVERY build
   profile (the 2026-06-28 login gotcha).
8. Universal Links via Apple's CDN validator; test push to a real device.
9. Review-prep: billing is already store-safe/login-only (2026-06-24) — confirm
   no screen links out to checkout. Reviewer test account exists but the MFA
   exemption design is still pending — resolve before submission.
10. Post-approval: add store badges to the marketing homepage + footer.

### WS-6: Cancel-flow branching (targeted save offers) — SHIPPED 2026-07-07
(too_expensive → Plus→Base and/or monthly→annual via the existing change-plan
endpoint; not_using_enough → coach nudge into /app/find-a-coach; other reasons
keep the pause-only flow; missing_feature capture deferred — the free-text
details field already lands in the audit row)

- `CancelSubscriptionFlow.tsx` step 2 branches on the step-1 reason instead of
  showing pause-only:
  - `too_expensive` → Plus→Base downgrade offer (if on Plus) and/or
    monthly→annual switch (reuse the annual-upsell framing), then pause, then
    cancel.
  - `not_using_enough` → free coach intro CTA (existing `find-a-coach`
    directory + `coach_intro_booked` event), then pause.
  - `missing_feature` → capture the feature ask (feeds admin), roadmap-updates
    opt-in.
  - Other reasons → existing pause offer unchanged.
- Provider surface: verify whether `lib/billing` already exposes a plan-change
  call (upgrade path exists — `subscription_upgraded/downgraded` events are in
  the vocabulary); extend the provider interface if not. Single-writer rule
  holds: the webhook remains the only `subscriptions` writer — the flow only
  calls the provider and lets the resulting webhook do DB writes.
- Audit-log entries for offers shown/accepted (extends the existing
  pre-provider survey logging in `lib/billing/cancellation.ts`).
- Mobile: cancel flow is web-only by design (store-safe billing) — add the
  web-parity-gaps rationale row.
- **Spec**: `specs/subscriptions-and-billing.md` cancellation section.

### WS-8: Consumer demo with fixture data — ~4 days (if D1 chooses option b)

- `app/(main)/demo/` mirroring the `coaches/demo` pattern: fixture-data
  dashboard, budget (one method, e.g. Plan-Ahead-style three-bucket rendered
  with methodology-neutral copy per the trademark rule), goals, net worth.
  No auth, fully indexed, persistent "This is sample data — start your own"
  CTA banner.
- Reuses real components with a fixture data layer; no API calls, no D1 reads.
- Homepage hero + pricing page link to it ("See it with sample data").
- **Spec**: `specs/marketing-content-legal.md`.
- If D1 instead chooses the free tier (option d), that supersedes this — see
  WS-8b in Phase 3.

---

## Phase 3 — Bigger builds (target: weeks 6–10)

### WS-9: Referral program (give-a-month / get-a-month) — SHIPPED 2026-07-07
(migration 0122; /r/[code] → mic_ref cookie → post-auth stamp → webhook grant
on first paid charge; provider.applyReferralDiscount = one-time Paddle
discount, 100% monthly / 8.33% annual, next billing period; cap 12/yr; share
surface at /app/settings/refer + GET /api/referrals; terms §10c. Follow-ups:
sandbox-test the Paddle discount call before promoting the program; mobile
refer screen rides the REST mirror; optional winback-email referral line)

Blocked on D2 (reward-mechanics sign-off).

- **Data model** (core DB migration): `referral_codes` (user_id, code slug,
  created_at) + `referrals` (id, referrer_user_id, referee_user_id, code,
  status `pending|qualified|rewarded|rejected`, qualified_at, rewarded_at,
  reject_reason). Rows stamped, never deleted (matches house style).
- **Share surface**: referral card on `/app/settings` or dashboard (web) +
  mobile screen + REST mirror; copyable link `https://makeitcompound.com/r/<code>`.
- **Landing** `/r/[code]`: validates the code, sets the attribution cookie
  (WS-1 infra — hard dependency) with `source=referral`, redirects to `/signup`
  with the code preserved; signup stamps the `referrals` row `pending`.
- **Qualification**: on the referee's first successful PAID transaction (Paddle
  `transaction.completed` post-trial, inside the existing webhook route —
  read-only check against `referrals`, then reward).
- **Reward**: 100%-off-one-billing-cycle Paddle discount applied to both
  subscriptions via a new provider method (e.g.
  `provider.applyOneCycleCredit(subscriptionRef)`) — added to the abstraction,
  never a direct SDK call; sandbox-tested during the build like any new
  provider call. Single-writer preserved: the discount application flows back through Paddle
  webhooks for any subscription-row effects.
- **Abuse guards**: self-referral blocked (same email domain+user, same
  household), reward only on paid charge (never trial start), cap
  (default: 12 reward-months per referrer per year — confirm in D2), all
  grants audit-logged, admin list on `/admin`.
- **Comms**: reward-granted email/notification both sides; referral block on
  the winback day-30 email ("give a month, get a month") as a re-activation
  angle.
- **Analytics**: `referral_link_created/visited/converted/rewarded` events.
- **Legal**: referral-program terms section on `/terms`.
- **Specs**: fold into `specs/subscriptions-and-billing.md` (it's a billing
  surface) + CLAUDE.md active-contracts bullet for the provider-method
  addition.

### WS-12: CSV importer (Mint/YNAB/generic) — ~1–2 weeks

- Web flow under `/app/settings` or accounts area: upload → format detection
  (Mint/YNAB column signatures, generic mapper fallback) → preview with column
  mapping → import as manual accounts + transactions.
- Category mapping: deterministic name-match first; optional AI-assisted
  suggestions behind `isAiOptedOut` with the deterministic path as fallback.
- Guards: file-size cap, row cap, dedupe against existing transactions
  (date+amount+merchant heuristic), dry-run preview before commit, import
  batches tagged for one-click undo (`import_batch_id` column).
- Cache contract: imports are transaction writes → `invalidateRecurringCaches`
  (covers dashboard-agg + wealth-building) per the existing invalidation rules.
- Mobile: defer with web-parity-gaps rationale (CSV files live on desktops;
  REST import endpoint still exists if ever needed).
- Cross-link from the WS-3 comparison pages ("switching from X → import your
  history").
- **Spec**: `specs/transactions-and-categorization.md`.

### WS-10: Public coach directory — SHIPPED 2026-07-07
(public /coaches under existing acceptingClients consent; ItemList JSON-LD;
sitemap + footer + /c/[slug] backlink; founder to-do: send the heads-up email
to coaches before/at deploy; affiliate deferred per D3b)

- Public route (e.g. `app/(main)/coaches/page.tsx` — note `/coaches/apply` and
  `/coaches/demo` already live under that prefix) listing `acceptingClients`
  coaches; reuses the existing shared directory cache
  (`lib/coach/directory-cache.ts` + `invalidateCoachDirectoryCache`).
- Consent: reuse `acceptingClients` (coaches already accepted public indexing
  for `/c/[slug]` under it); announce the change to coaches by email before
  launch.
- SEO: indexed, sitemap entry, links to each `/c/[slug]`; specialty filters as
  client-side filters v1 (indexable facet pages are a later programmatic-SEO
  phase).
- The in-app gated `find-a-coach` stays as-is (it carries logged-in context the
  public page can't).
- Affiliate/rev-share: DEFERRED — revisit once WS-1 attribution shows how many
  signups arrive via coach pages.
- **Spec**: `specs/coach-platform.md` + `specs/marketing-content-legal.md`.

### WS-8b: Free manual-only tier — ~2–3 weeks (ONLY if D1 chooses option d)

The largest and riskiest item; sketch only, full design doc required first:

- Tier model: no-subscription users resolve to a new `'free'` tier — touches
  `resolvePlanTier` (`lib/billing/tier.ts`), `gateForApp`, `middleware.ts` AND
  `app/api/mobile/boot/route.ts` (both gate paths independently, per the
  platform-admin bypass lesson), KV gate-cache invalidation, and the
  interaction matrix with sponsored seats + household bundling (a free member
  must not shadow a sponsored or bundled entitlement).
- Feature fence: manual accounts only (Plaid link returns 403 with a stable
  code, e.g. `subscription_required`), no AI surfaces, digests limited —
  exact fence list is part of the design doc.
- Upgrade surfaces: contextual upsells at each fence + checkout entry points.
- Specs: major `specs/subscriptions-and-billing.md` rework + CLAUDE.md
  contract updates + mobile parity throughout.

---

## Phase 4 — Seasonal / later (fall 2026)

### WS-14: "Compound Wrapped" year-in-review — SHIPPED EARLY 2026-07-07
(built ahead of season so it's in place: lib/reports/annual.ts + /app/wrapped
+ GET /api/wrapped + privacy-safe share card (amounts opt-in per render) +
Dec 26–31 cron with once-ever dedupe, milestones/wins pref gates. Deferred:
mobile screen (REST-ready, session-handoff), AI-written narrative copy
(deterministic copy shipped). The cron self-arms — nothing to do in December
beyond enjoying it.)

Dual-purpose: the year's strongest retention moment AND the only organic-viral
mechanism in the product. All the primitives exist: monthly-report aggregation
(`lib/reports/monthly.ts`), wins detector, Satori OG generation, share buttons.

- **Aggregation**: `lib/reports/annual.ts` building on the monthly-report
  queries (12-month spans; respect the ledger-sharding query rules in
  `specs/database-and-migrations.md`). Stats: net-worth change, total debt
  paid, savings rate, top win, longest streak, most-improved category.
- **Delivery**: late-December cron via the existing 09:00 fan-out; email +
  in-app + push; `notification_preferences` toggle; skip users with <3 months
  of data.
- **UI**: `/app/wrapped` story-style page (web) + mobile screen + REST endpoint
  (full parity — this is a flagship moment).
- **Share cards**: Satori-generated images, user-triggered, privacy-safe by
  default (amounts hidden unless the user opts each stat in), branded
  watermark. This is the acquisition half — debt-payoff/FIRE communities share
  these organically.
- Any AI-written copy respects `isAiOptedOut` with deterministic fallback.
- **Specs**: `specs/notifications-and-realtime.md`, `specs/ai-features.md` (if
  AI copy), possibly a new `specs/` section for reports.

### Also in this horizon (unscoped placeholders)

- Programmatic SEO expansion: per-budget-method landing pages ("zero-based
  budgeting app", "50/30/20 calculator", "envelope budgeting app" — client copy
  stays methodology-neutral; the trademarked method name stays out of
  client-facing surfaces per the existing rule), blog category pages, glossary.
- Coach affiliate/rev-share (from D3, if attribution supports it).
- Exit-intent capture on `/pricing` with the WS-11 lead magnet.

---

## Sequencing summary

| Phase | Workstreams | Est. effort | Gate |
|---|---|---|---|
| 0 | D1–D3 decisions (P0 resolved — Paddle live & verified) | decisions only | — |
| 1 | WS-1 attribution, WS-2 calculator+sitemap, WS-4 celebrations, WS-5 abandonment nudge, WS-7 invite reminder, WS-11 lead magnet+testimonials | 9–13 days | none — start now |
| 2 | WS-3 comparison pages, WS-13 app store, WS-6 cancel branching, WS-8 demo | 12–17 days | none |
| 3 | WS-9 referral, WS-12 importer, WS-10 public directory, (WS-8b free tier if chosen) | 4–7 weeks | WS-9 needs D2+WS-1; WS-8b needs D1 |
| 4 | WS-14 Wrapped, programmatic SEO, affiliate | 3–4 weeks | seasonal |

Total: roughly 10–14 weeks of focused effort excluding WS-8b (add ~3 weeks if
the free tier is chosen). Phases 1–2 items are individually shippable in any
order within their phase.

## Risks

- **New Paddle provider methods** (WS-6 plan change, WS-9 discounts): the
  provider is live and verified, but each new API call still gets a sandbox
  test during its own build before first prod use.
- **Referral abuse** is bounded by the paid-charge trigger + caps, but budget a
  post-launch week for tuning the guards.
- **Free tier (if chosen)** interacts with sponsored seats, household bundling,
  and the admin bypass — it needs its own design doc before any code.
- **Wrapped share cards** leak-by-screenshot risk: default-hidden amounts and
  per-stat opt-in are load-bearing, not polish.
