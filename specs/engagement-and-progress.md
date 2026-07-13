# Engagement & Progress

Behavioral contract for the engagement-measurement substrate (day-level
activity ledger), the Progress surface (score trend, streaks, badges, win
history), the achievement ledger, and the delivery-timing rules layered onto
the engagement crons (send windows, the win bell/push leg). Shipped
2026-07-09 (engagement audit Phase 0 + 1); companion crons live in
[background-jobs-and-workers.md](background-jobs-and-workers.md), channel
plumbing in [notifications-and-realtime.md](notifications-and-realtime.md).

## Design principles (MUST hold for any new mechanic)

Grounded in the 2026-07-09 competitive/regulatory research (FCA engagement
experiment; Robinhood confetti settlement; category norms):

- **Outcome-aligned, never engagement-aligned.** Mechanics reward financial
  outcomes (months under budget, goals finished, debts killed) — never raw
  app-opens. The activity ledger exists to MEASURE retention, not to be
  gamified. MUST NOT add an app-open streak or daily-login reward.
- **Tolerance-banded, never loss-framed.** A period with no data PAUSES a
  streak (skipped), only a genuine failure breaks it, and badge grants key
  off the BEST run ever, so a badge can never be un-earned. Copy for a broken
  run is "fresh start", never shame.
- **Private.** Progress/badges are visible to the user (and, by data
  construction, their household — same semantics as the weekly health
  score). MUST NOT add cross-user leaderboards or peer comparison.
- **Transparent rewards only.** No lotteries, no variable rewards, no
  reward-for-engagement-metric.

## Data model

- **`user_activity_days`** (core, migration 0128): one row per (user, UTC
  day); `platform` = first client seen that day (`web`/`mobile`/NULL);
  `PRIMARY KEY (user_id, day)`; FK → profiles ON DELETE CASCADE (erased with
  the account via the core cascade — no registry entry needed);
  date-first index for DAU scans. **Purged after 730 days** by the daily
  cron's `LOG_RETENTION` sweep (`first_seen_at`).
- **`user_achievements`** (core, migration 0129): badge ledger — one row per
  (user, badge_key), `earned_at`, frozen `meta` JSON of the numbers that
  earned it. FK → profiles ON DELETE CASCADE. **Never age-purged.**
  Definitions (emoji/title/copy/category) live in
  [lib/achievements/badges.ts](../lib/achievements/badges.ts), NOT in a
  table — a copy tweak must not need a migration. Ledger rows outlive
  catalog changes: keys MUST never be renamed/removed (an unknown key is
  dropped at read time).

## Invariants

- **Activity writes ride the existing session path.** The ONLY writers of
  `user_activity_days` are `refreshSessionActivity` (lib/sessions.ts —
  called by web middleware with `platform:"web"` and `/api/mobile/boot`
  with `platform:"mobile"`), via `INSERT … ON CONFLICT DO NOTHING` inside
  the same best-effort batch that stamps `last_active_at` (60s throttle).
  MUST NOT add bespoke activity writers — one write path, one throttle.
- **Badge grants are claim-first + silent.** `grantAchievements`
  (lib/achievements) is `INSERT OR IGNORE` (idempotent under races, same
  family as the referrals ledger). Grants do NOT notify in v1 — the moments
  that deserve a bell already have one (celebrations, net-worth cron), and
  first-visit evaluation may retro-grant several at once. A future badge
  push MUST reuse `type:'system'` + `metadata.subtype` (never a new
  notifications CHECK type) with dedupe `badge-<key>-<userId>`.
- **Out-of-band grants bust the progress cache.** Any grant outside
  `computeProgressForUser` (celebration seams, net-worth cron) MUST call
  `invalidateProgressCache(env.KV_CACHE, userId)` so the shelf doesn't lag
  the moment by the 6h TTL. **Score writes bust it too (2026-07-10):**
  `scoreOneUser` (weekly cron + on-demand `/api/health-score/compute`) calls
  it for every household member after the row write, so Progress never shows
  an older score than the dashboard.
- **One shared read helper.** Both clients read the surface through
  `getProgressForUser` (lib/progress) — web `/app/progress` server page and
  `GET /api/progress` (REST mirror; response pinned by
  `progressResponseSchema`). KV cache `progress:<userId>:v2`, 6h TTL
  (v2 = 2026-07-10 household score history). Badge evaluation runs on every
  cache miss.
- **One score per household, one resolver (2026-07-10).** Every surface that
  displays a health score resolves it through `getHouseholdScoreHistory`
  ([lib/health-score-read.ts](../lib/health-score-read.ts)) — household-scoped,
  deduped to ONE row per score week (viewer's own row preferred, else newest
  `created_at`), so `latest`/`previous` are always two different WEEKS.
  Consumers: the dashboard card (`GET /api/health-score/latest` + the server
  seed, which mobile's dashboard dial also hits), Progress, the coach
  session brief (`lib/coach/session-brief.ts` — a household-covered client
  shows the household score instead of "unknown"), and the monthly report
  (`lib/reports/monthly.ts`). MUST NOT query
  `budget_health_scores` directly for a display surface: user-scoped reads
  showed a household member a different number than the household-scoped
  dashboard (the 2026-07-10 dashboard-47 vs Progress-79 report), and the
  un-tiebroken household read made "latest" unstable and computed the delta
  against the spouse's same-week row. Pre-fix rows written before 2026-07-10
  can legitimately differ within a week (see the cron invariant below) —
  the dedupe is what keeps them presenting as one number. Guarded by
  `__tests__/lib/health-score-read.test.ts`. Rows written since 2026-07-13
  also persist the score's dollar-level `ScoreExplanation` inside the
  `components` JSON (parse via `parseStoredComponents`, treat as nullable);
  scoring basis + explanation contract:
  [budgets-goals-debts.md](budgets-goals-debts.md) §Budget health score.
- **Streak semantics** (lib/progress `computeRuns` — tested):
  - *Green weeks* = consecutive household score weeks ≥ 70 (via the shared
    resolver above — both members see the same streak). Missing weeks (no
    row) pause. Works for every budget method (the weekly score is
    universal).
  - *Months under budget* = a completed month with ≥1 `budgets` row where
    household-scoped budget-judgment spend ≤ Σ(amount + rollover). Spend
    follows the budget-page contract: `budgetSpendExclusionClause`
    (transfers + one-offs), split shares folded in, refunds netted per
    category and floored at 0, income categories dropped. Months with no
    budgets rows are `null` (pause). Current month is never judged.
  - **v1 limitation:** months-under-budget derives from the classic
    `budgets` table only — envelope/zero-based/50-30-20/PYF/custom users see
    `available:false` and the page leans on the green-week streak.
    Method-aware adherence is a follow-up, NOT a bug. **When
    `available:false`, BOTH clients hide the card entirely** (2026-07-13 —
    web previously showed a "Set up category budgets" nudge, a dead-end
    instruction for method users; PYF has no transaction categories at all).
- **Dedupe ids that hash the user.** The net-worth milestone dedupe is
  `networth-<rungCents>-<userId>` (2026-07-09 fix): notifications.id is a
  GLOBAL PK, so an un-scoped deterministic id collides across users — the
  second household member to cross a rung was silently swallowed. Every
  deterministic dedupe id MUST include the target user id — Wrapped's cron
  (`wrapped-<year>-<userId>`) was the one remaining producer still hashing a
  year-only id until 2026-07-10, closing the same global-PK collision there.
- **Badge catalog v1** (12): foundation, one_year_in, win_collector_10,
  green_weeks_4/12, under_budget_3/6/12, goal_getter, debt_slayer,
  net_worth_10k/100k. Grant sites: lazy evaluation in
  `computeProgressForUser` (all), `lib/celebrations.ts` (goal_getter,
  debt_slayer — riding the existing notify), net-worth cron (net_worth_*).

## Delivery timing (send windows)

- **`sendWindowDelaySeconds(tz)`** (src/workers/cron/fanout-producer.ts):
  per-message CF Queues `delaySeconds` shifting delivery into 09:00–20:59 in
  `profiles.preferred_timezone`; 0 when in-window/no-tz/invalid-tz (fail
  toward sending); capped at the queue's 12h max. Applied by the THREE
  high-frequency push producers: **daily-safe-to-spend, weekly-digest, wins**.
  Dedupe keys/`runDate` stay frozen at producer time — a delayed message
  still writes the intended day's row. NOT applied to the net-worth-milestones
  and wrapped producers, which fan out via the same queue (2026-07-10) but
  without a send-window delay (low volume; documented gap, not an oversight).
  This is timing-shaping only — the 2026-07-07 "no quiet-hours
  GATE" rule stands (prefs are the only send/no-send control).
- **Win of the Week bell/push leg** (src/workers/cron/wins.ts): alongside
  the Friday email, `winOneUser` writes a `system` notification
  (`metadata.subtype:"win_of_week"`, id `win_week_<sha(user|weekStart)>`,
  INSERT OR IGNORE) and delivers via `deliverNotification` on first insert.
  Gated by `milestones_enabled` (the email keeps `email_wins_enabled`).
  Self-skips when the env lacks DB_NOTIFS/NOTIFICATION_HUB (detector tests).

## Mobile

- Push permission is PRIMED, never cold: `(app)/_layout` registers silently
  only when already granted (`registerForPushNotificationsIfGranted`); the
  OS prompt fires only from the priming modal ("Turn on notifications", ≥2
  sessions, undetermined permission, ≤2 asks, 14d between) or the
  notification-settings enable row; denied → "Open Settings" deep link.
  State in SecureStore `mic-push-priming`.
- App-icon badge syncs to the in-app unread count on foreground and on
  unread-count changes (`setBadgeCountAsync`) — the OS-auto badge alone
  drifts stale after in-app reads.
- Store-review triggers include `debt_paid_off` (parity with
  `goal_completed`). Celebration bursts (`components/ui/Celebration.tsx`)
  play once on goal-completion/debt-payoff transitions.
- Mobile parity surfaces added 2026-07-09: Progress screen, dashboard
  health-score dial, getting-started checklist (`GET/POST
  /api/getting-started`, pinned by `gettingStartedResponseSchema` — items
  MUST stay in lockstep with DashboardBelowFold), round-up card
  (`GET /api/roundup`, `roundupResponseSchema`).

## Admin measurement

`/admin/engagement` (platform-admin gated like every /admin page): DAU/WAU/MAU,
30-day daily-active series (web/mobile split), 8-week signup-cohort retention
grid — all from [lib/analytics/activity.ts](../lib/analytics/activity.ts)
over `user_activity_days`. The ledger began 2026-07-09; earlier cohorts show
no activity (annotated in the UI). These queries are founder-facing — never
on a user-request hot path.

## Implementing files

lib/progress/index.ts · lib/achievements/{badges,index}.ts ·
lib/analytics/activity.ts · lib/sessions.ts · lib/celebrations.ts ·
src/workers/cron/{fanout-producer,wins,daily-safe-to-spend,weekly-digest,net-worth-milestones,daily}.ts ·
app/api/{progress,getting-started,roundup}/route.ts ·
app/(app)/app/progress/* · app/(admin)/admin/engagement/page.tsx ·
components/app/ConfettiBurst.tsx ·
mobile/app/(app)/progress.tsx · mobile/lib/{push,push-priming,store-review}.ts ·
mobile/components/{PushPrimingModal,HealthScoreCard,GettingStartedChecklist,RoundupCard}.tsx ·
mobile/components/ui/Celebration.tsx ·
migrations 0128–0129 · tests: __tests__/lib/progress.test.ts,
__tests__/lib/queue/send-window.test.ts
