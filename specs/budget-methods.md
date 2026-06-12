# Budget Methods (Sprint 1: Plan Ahead · Sprint 2: coach methodology + zero-based · Sprint 3: 50/30/20 + method-aware AI · Sprint 4: custom coach-defined method · Sprint 5: customer-initiated method change · Sprint 6: Pay Yourself First)

Budget methods make the budgeting *methodology* a first-class concept: one
`budget_setup` row per user records which method they budget with, with
method-specific fields in a JSON column and queryable shared concepts
(fixed bills, sinking funds, zero-based categories, 50/30/20 example
categories) in their own tables.
Sprint 1 shipped the three-bucket plan (fixed bills / day-to-day spending /
sinking funds) and its flow at `/app/onboarding/plan-ahead`. Sprint 2 adds
coach-level methodology settings (default + per-client override), the
zero-based method (`/app/onboarding/zero-based` + dashboard view + AI
transaction mapping), the consumer method picker, and method-carrying coach
invites. Sprint 3 adds the 50/30/20 method
(`/app/onboarding/fifty-thirty-twenty` + ring dashboard + AI bucket mapping +
coach mini-ring card) and the method-aware AI summary system
(`lib/ai/summaries/` — session prep, spending summary, anomaly narration,
re-engagement, all routed by the client's resolved method; detail in
[specs/ai-features.md](ai-features.md)). Sprint 4 adds the custom method —
a coach-DEFINED framework: the coach builds a bucket template at
`/coach/settings/methodology/custom`, clients onboard at
`/app/onboarding/custom` against a SNAPSHOT of it, with dynamic AI bucket
mapping, a per-client template override, and custom AI summary generators.
Sprint 5 makes the method change customer-initiated: a "Budget method"
settings card (`/app/settings/budget-method`) with a self-serve change flow,
archive-don't-delete semantics on `budget_setup` (`archived_at` +
`archived_reason`, append-only `budget_method_history`), a restore-offer
interstitial when switching back to a previously completed method, a coach
notification email + "review recommended" roster banner, and the removal of
every budget-method rollout flag — all methods are live. Sprint 6 adds Pay
Yourself First (`pay_yourself_first`) — the simplest method in the system and
the deliberate on-ramp: one savings target (fixed $ or percentage of income),
one available-to-spend number, NO transaction categories, a best-effort
savings-transfer detector, a flag-for-coach-review action on transactions,
and a 60-day upgrade prompt whose `pyf.method_upgraded` event validates the
graduate-to-a-structured-method thesis.

The existing-user migration (2026-06-11, migration 0089) closes the gap for
users who predate Sprint 1: consumers with no `budget_setup` row are caught by
a universal dashboard guard, shown a one-time "Welcome back" interstitial
(`/app/welcome-back`) with a streamlined pick-and-go path (their accounts are
already connected), and monitored by a daily cron check until the backlog
drains.

## Invariants

- **No consumer ever sees a method-less dashboard (existing-user migration).**
  `/app` redirects any consumer with NO active `budget_setup` row before
  rendering: never-prompted users go to `/app/welcome-back` once
  (`profiles.setup_prompted_at` stamps on first render), later visits go to
  `/app/onboarding/method` (the universal entry). The guard decision is the
  pure `setupGuardRedirect` (`lib/budget-methods/migration.ts`). Coach/admin
  roles are exempt, and an active row in progress is NOT redirected — it keeps
  the Sprint-5 "Setup in progress" dashboard card. Account-onboarding and
  subscription gating stay the middleware's job — the guard never duplicates
  them.
- **The welcome-back interstitial is shown (forced) at most once per user** —
  `setup_prompted_at IS NULL` is the only trigger; the stamp is never cleared
  or moved. Selections post to `POST /api/budget-method/initialize` (same
  gating + stable codes as `POST /api/onboarding/method`:
  `method_unavailable`, `method_locked`, `already_complete`) which audits
  `budget_setup.migration_initialized` so migration starts are
  distinguishable from new-user onboarding. Completion through any method's
  complete route stamps `profiles.setup_completed_migration = 1` for
  prompted users only (`recordMigrationCompletionIfAny` — analytics-only
  column; the `budget_setup.completed` audit row carries `migration: true`).
  Neither profile column is in the middleware KV profile cache — no
  invalidation needed on these writes.
- **The migration never auto-creates setup rows.** The daily cron check
  (`checkUsersWithoutBudgetSetup` in `src/workers/cron/cost-alerts.ts`)
  is visibility only: a daily `budget.users_without_setup` metric plus the
  standard once-per-month admin alert while active-subscription consumers
  without a setup row remain. Users migrate themselves via the interstitial.
- **Budget methods are first-class.** All budget-method features MUST branch
  on the method ('plan_ahead' | 'zero_based' | 'fifty_thirty_twenty' |
  'custom'). Never assume a method.
- **Method resolution is centralized.** Feature code MUST use
  `resolveClientBudgetMethod` / `resolveClientBudgetMethodDetailed`
  (`lib/budget-methods/resolve.ts`) — never read `budget_setup.budget_method`
  directly — because the resolved method considers coach overrides. Order:
  1. `coach_connections.budget_method` (per-client override; also stamped at
     invite redemption when the coach's method wins),
  2. `budget_setup.budget_method` (the client's own row, complete OR in
     progress — sits above the coach default so default changes never
     cascade, and a disconnected client keeps budgeting the same way),
  3. `coach_settings.default_budget_method` (only when `allow_client_choice`
     is OFF — when ON the default is a picker recommendation, not an
     assignment),
  4. `null` → the method picker.
- **Coach default changes do NOT cascade.** Existing clients (any
  budget_setup row, even mid-onboarding) keep their method; only new invites
  and new direct connections inherit the new default. Invites SNAPSHOT the
  coach's settings at creation (`client_invitations.budget_method` +
  `allow_client_choice`).
- **A household shares ONE budget — the budget view is resolved first
  (Gap 2).** `getBudgetView` / `getBudgetOwnerId`
  (`lib/budget-methods/household.ts`) decide WHOSE `budget_setup` + method
  tables a viewer reads, before any method logic runs (the resolver calls it
  internally). Rules, in order: (1) solo users and household owners view
  their own budget; (2) a household member WITH their own active setup keeps
  it (joining never silently swaps a dashboard); (3) a member with NO active
  setup whose owner HAS one follows the owner's budget — "partner view";
  (4) neither has one → own (the member may onboard).
  - **Partner view is read-plus-categorize.** Method summaries
    (`/api/zero-based/summary`, `/api/fifty-thirty-twenty/summary`,
    `/api/custom/summary`), the `/app` method dashboards, `GET
    /api/budget-method`, and the settings card are all served from the
    budget OWNER's rows. Mapping writes (`POST /api/*/mappings`) are allowed
    and persist under the OWNER's `user_id` so the shared dashboard sees
    them; the AI mapping pass in the summaries runs as the owner.
  - **Method-DEFINING writes are owner-only** — method change/restore/
    initialize, the method picker POST, and every onboarding write route
    return 403 with the stable code `owner_only` (`requireBudgetOwner` /
    `ownerOnlyGuard`) for a partner-view caller; the picker PAGE redirects
    partners to `/app`. `resolveClientBudgetMethodDetailed` forces
    `allowClientChoice = false` in partner view.
  - **Partner-view UI must say whose budget it is.** `/app` shows the
    "You're viewing [owner]'s budget" banner; the settings card shows the
    "managed by [owner]" message (wire fields `isSharedBudget` +
    `sharedBudgetOwnerName` on `BudgetMethodSettingsResponse`, `.optional()`
    for older app builds).
  - **One coach card per household.** The coach roster (web dashboard +
    `GET /api/coach/clients`) carries `household { hasPartner, partnerName }`
    and renders a "Household" badge; `createCoachInvitation` blocks inviting
    a person whose household already contains an active client of that coach
    (reason/stable code `household_partner_of_client`).
- **All four methods are LIVE — the rollout flags are GONE (Sprint 5).** The
  `flag:budget_methodology_*` KV kill-switches and their checks were removed;
  do not add new feature flags for budget-method features. Access control is
  `coach_settings.allow_client_choice` + `coach_connections.budget_method`
  where needed.
- **Active setup = `budget_setup WHERE archived_at IS NULL AND cancelled_at
  IS NULL` (Sprint 5 + Gap 5).** Every user-visible `budget_setup` read MUST
  carry both filters — archived rows are historical setups from method
  changes; `cancelled_at` (migration 0092) marks a setup belonging to a
  cancelled subscription (preserved, restorable for 12 months, see
  Cancellation below) and must never appear in active views (dashboard,
  coach rollups, onboarding resume, completion stamps). Both stamps can
  coexist (a user who changed method, then cancelled). One current row per
  user is enforced by the partial unique index `idx_budget_setup_active_user
  (user_id) WHERE archived_at IS NULL` — a cancelled row still OCCUPIES that
  slot (deliberate: nothing can create a second setup while cancelled), so
  SLOT-management writes (`dbUpsertBudgetSetup`'s
  `ON CONFLICT(user_id) WHERE archived_at IS NULL`, `changeBudgetMethod`'s
  active-row lookup) filter on `archived_at` only; they're unreachable by
  cancelled (gated-out) users anyway.
- **Cancellation stamps, never deletes (Gap 5).** On
  `customer.subscription.deleted`, `applyCancellationLifecycle`
  (`lib/billing/cancellation-lifecycle.ts`) sets `cancelled_at` on the
  current setup, snapshots the method to `profiles.last_active_method` (read
  by `/app/reactivate` + the dashboard welcome-back banner), and leaves
  every method raw-data table intact. Reactivation within 12 months clears
  `cancelled_at` (pure un-cancel); past 12 months the row is archived with
  `archived_reason = 'expired'` and the user re-onboards fresh. Full flow:
  [specs/subscriptions-and-billing.md](subscriptions-and-billing.md).
- **Method changes archive, never delete (Sprint 5).** A change stamps
  `archived_at` + `archived_reason` ('method_change' for client-initiated,
  'coach_reset' for the coach forceReset, 'abandoned' for the incomplete
  attempt replaced by a restore; 'user_request' reserved) on the active row,
  appends a `budget_method_history` row, and creates a fresh incomplete row
  for the new method — atomically (`changeBudgetMethod` in
  `lib/budget-methods/method-change.ts`, the shared orchestrator for both
  the consumer route and the coach forceReset). The method's raw-data
  tables (fixed_bills, sinking_funds, zero_based_categories,
  fifty_thirty_twenty_categories, custom_method_client_setup, mappings) are
  NEVER touched by a change. Hard deletes on `budget_setup` are forbidden.
- **Restore is an un-archive operation (Sprint 5).** It clears `archived_at`
  on the target row and archives the current incomplete row as 'abandoned';
  everything keyed to user_id comes back because it was never deleted. Only
  setups archived by a CLIENT change (`archived_reason = 'method_change'`)
  AND completed are restorable — restoring a 'coach_reset' is blocked (403
  `not_restorable`; it would bypass the coach's decision), and incomplete
  archived setups never produce an offer (restart clean instead). Restore
  also requires the active setup to be incomplete (409 `already_complete`)
  and on the same method (400 `method_mismatch`). Setups archived more than
  **12 months ago are expired** (Gap 7, `RESTORE_MAX_AGE_DAYS` in
  lib/budget-methods/method-change.ts): `findRestorableSetup` excludes them
  (no restore offer — "start fresh" is the only path) and a direct restore
  POST returns 403 with the stable code `setup_expired` (the offer UI swaps
  to the `SetupExpired` state if the page sat open across the boundary). A
  CUSTOM restore whose
  snapshot references buckets the coach has since removed from the live
  template returns 409 `stale_buckets` (stale bucket names in `issues`) until
  the client acknowledges with `force: true` (Gap 11) — the restore then
  proceeds (the snapshot is self-contained; stale buckets keep working) and
  is audited as `budget_setup.restored_with_stale_buckets` with the names in
  the metadata.
- **`budget_method_history` is append-only.** One row per change; restores
  record `from_method = NULL`. Never update or delete rows — it is the
  complete record for support, analytics, and the restore offer.
- **Gap-period transactions are flagged, never remapped (Sprint 5).**
  Transactions dated between the archive and the restore are mapped (if at
  all) under the abandoned method's tables; the dashboards ignore them. The
  restore stamps `gap_review_from`/`gap_review_to` into the restored row's
  method_data (unknown keys — the per-method zod parsers strip them
  harmlessly) and the dashboard shows a dismissible "needs review" hint
  (`gapReviewHintKey`, per-restore dismissal).
- **Self-serve change is gated by `allow_client_choice` (Sprint 5).** A
  coached client whose coach has choice OFF gets the coach-managed message
  ("bring it up in your next session" — no button, no ticket) and the API
  rejects with the stable code `coach_controls_method` (403). The rejection
  is EXPECTED behavior — never logged to Sentry, but audited as
  `method_change.blocked_by_coach` (Gap 7) so support can see repeated
  attempts against a coach-managed method. A flip to OFF
  after a completed change never reverts it — only NEW attempts are blocked.
  Other stable codes: `same_method`, and restore's `not_found` /
  `not_restorable` / `setup_expired` / `method_mismatch` /
  `already_complete`. The full code constants live in
  `lib/api/errors.ts` (`METHOD_ERROR_CODES`) with the Zod schema for the
  `{ error, code?, issues? }` wire shape.
- **Coach visibility on client changes (Sprint 5):** the change flags
  `coach_connections.method_changed_at` + `method_changed_reviewed = 0`
  (roster banner "changed methods on [date] — review recommended", dismissed
  via `POST .../acknowledge-method-change` → reviewed = 1) and emails the
  coach (`sendClientMethodChangedEmail`, fire-and-forget). A disconnect
  doesn't clear the flag — it survives for a reconnect.
- **Custom has a SECOND availability gate:** beyond the flag, a client can
  be onboarded onto (or defaulted/assigned to) custom only when their coach
  has an ACTIVE `custom_method_templates` row
  (`coachHasActiveCustomTemplate` / `customAvailableForClient`). No coach or
  no active template → the picker shows custom as unavailable and
  `/app/onboarding/custom` redirects to the method picker; the API rejects
  with `method_unavailable` / `no_coach_template`.
- **Locked custom cards explain WHY (Gap 8).** `customAvailabilityForClient`
  distinguishes the two failure modes with stable wire values mobile branches
  on: `requires_coach` (no active coach connection) vs `no_coach_template`
  (coached, but no active template). The picker GET (`/api/onboarding/method`),
  the welcome-back interstitial, and the settings change panel carry it as
  `unavailableReason` (`.optional()` on the wire); the locked card renders
  non-selectable with a lock icon and the matching copy ("Custom budgeting
  requires a coach…" / "Your coach hasn't set up a custom template yet…").
  Server-side guards remain in the select/initialize/change POSTs regardless
  of what the UI shows.
- **Per-transaction method context resolves through
  `resolveTransactionMappings`** ([lib/budget-methods/mapping.ts](../lib/budget-methods/mapping.ts),
  Gap 9): plan_ahead infers "Fixed bills" vs "Day-to-day" by normalized-
  merchant match against `fixed_bills` (the dashboards' rule); the other
  three methods read their mapping tables; custom bucket names come from the
  SNAPSHOT (archived buckets still resolve). Consumers: the Vectorize
  embedding metadata + method-scoped semantic search — full contract in
  [specs/ai-features.md](ai-features.md). Mapping writes (manual pill, AI
  passes, override-recat) refresh the embedding metadata via
  `refreshTransactionEmbeddings` (best-effort, fire-and-forget); method
  change/restore re-indexes the user's FULL history via a durable queue job
  (Gap 11): `enqueueVectorizeReindex` ([lib/budget-methods/reindex.ts](../lib/budget-methods/reindex.ts))
  sends a `vectorize_reindex_user` message on PLAID_QUEUE; the consumer
  re-stamps ≤ 50 rows per delivery (id-ordered cursor), re-enqueues itself
  until a short batch, tracks progress in KV
  (`vectorize_reindex_progress:<userId>`, 24h TTL, deleted on completion),
  and emits a `vectorize_reindex_completed` metric. A failed batch retries
  with the same cursor (idempotent upserts). Enqueue failures are logged and
  swallowed — search-metadata staleness never fails a method change.
- **Methodology-neutral UI language by default.** Client-facing copy says
  "your budget", "your setup", "your plan". Method-internal terms are fine
  inside that method's own flows. The trademarked name "Plan Ahead Method"
  (Financial Coach Academy) MUST NOT appear in client-facing UI or email.
  Picker/settings cards use the shared `BUDGET_METHOD_INFO` copy
  ("Three buckets", "Zero-based", …).
- **`method_data` JSON column pattern.** Method-specific fields live in
  `budget_setup.method_data` — Plan Ahead: `daytoday_budget_cents`,
  `fixed_total_cents`, `sinking_total_cents`; zero-based summary stats:
  `category_count`, `income_assigned_cents` (the categories themselves are
  rows in `zero_based_categories`); 50/30/20: `needs_target_pct`,
  `wants_target_pct`, `savings_target_pct`. Parsed tolerantly
  (`parseMethodData` / `parseZeroBasedMethodData` /
  `parseFiftyThirtyTwentyMethodData`): missing/corrupt fields read as 0 (or
  the classic 50/30/20 defaults), never throw. Custom: `template_id` +
  `bucket_count` (`parseCustomMethodData`; the bucket structure itself lives
  in `custom_method_client_setup.template_snapshot`). `dbUpsertBudgetSetup`
  merges patches over the RAW stored JSON so one method's writes never
  inject another method's fields.
- **50/30/20 percentages are INTEGERS summing to exactly 100.** The sliders
  redistribute proportionally with a rounding fix-up
  (`lib/budget-methods/fifty-thirty-twenty/percentages.ts`); the API rejects
  any other sum with the stable code `percentages_invalid` (percentages
  route AND the complete route re-check). No float arithmetic at the API
  boundary — `Math.round()` before persisting.
- **50/30/20 dollar targets are DERIVED at read time** —
  `fiftyThirtyTwentyTargetCents(monthly_income_cents, pct)` — and never
  stored, so an income change recomputes them everywhere instantly. Null
  income → null targets (UI shows percentages only; the over-budget status
  check is skipped).
- **50/30/20 mapping is bucket-first.** `fifty_thirty_twenty_mappings`
  (UNIQUE user_id+transaction_id) assigns a transaction to one of the three
  buckets; `category_id` is an optional soft link to the user's example
  categories (ON DELETE SET NULL) — a transaction with a bucket but no
  category still counts toward the bucket's actual. Manual always wins (AI
  inserts `INSERT OR IGNORE`; manual upserts over AI). AI mapping is LAZY on
  the summary read with the same caps + 0.7 confidence threshold as
  zero-based, via the method's own prompt file
  (`lib/budget-methods/fifty-thirty-twenty/{categorize,prompts}.ts`); an
  unknown category_id from the model degrades to bucket-only.
- **Custom clients run on a TEMPLATE SNAPSHOT, never the live template.**
  Completing custom setup copies the coach's template + non-archived buckets
  into `custom_method_client_setup.template_snapshot` (JSON, zod-validated by
  `templateSnapshotSchema`). Every client surface — dashboard, AI mapping,
  AI summaries, coach detail — reads the snapshot, so a coach editing their
  template never changes an existing client's structure. The ONE cascading
  field is `color_ramp`: purely visual, read live by id
  (`bucketsWithLiveColors`) when the bucket still exists on the template.
- **Snapshot divergence is SURFACED, never auto-healed (Gap 11).** Each
  snapshot bucket carries `origin` ('template' = copied from the live
  template; 'override' = added by a per-client override and existing ONLY in
  the snapshot — pre-Gap-11 snapshots parse as 'template'). A bucket is
  STALE when it's template-origin, active in the snapshot, and no longer an
  active bucket on the live template (`staleSnapshotBuckets` /
  `validateSnapshotIntegrity` in
  [lib/budget-methods/custom/snapshot-validation.ts](../lib/budget-methods/custom/snapshot-validation.ts)).
  Override-origin and snapshot-archived buckets are never stale. Consumers:
  the custom dashboard summary carries `staleBucketCount` (`.optional()` on
  the wire) and the dashboard renders an informational amber banner when
  > 0 — the dashboard is NEVER blocked, no auto-remap, no auto-resnapshot
  (re-running setup would wipe per-client overrides); and the restore
  endpoint's `stale_buckets` acknowledgement (see the restore invariant).
- **Per-client override rewrites the snapshot for THAT client only**
  (`POST /api/coach/clients/[clientId]/custom-template-override`). The
  global template is untouched. Removed buckets with mappings stay in the
  snapshot as `archived` ("Archived bucket" label); the client's personalized
  targets survive except for buckets whose target definition the coach
  changed (those rows are cleared so the new coach target takes effect).
  Side effects: the last 30 days of NON-manual mappings are recategorized
  against the new buckets (fire-and-forget, written as
  `source='override-recat'`, historical mappings never deleted) and the
  client is emailed (`sendClientTemplateUpdatedEmail`). Audit:
  `coach.custom_method.client_override` with the bucket-level diff.
- **Custom buckets are archived, never deleted, once mapped OR targeted
  (Gap 11).** The global template save soft-archives (`is_archived`) any
  removed bucket that `custom_method_mappings` OR
  `custom_method_bucket_targets` references (the per-client override does the
  same for mapped buckets via snapshot `archived`); only buckets nothing
  references hard-delete. Removing a bucket clients actively use is a
  two-step confirm: the first template POST returns 409 `buckets_in_use`
  with per-bucket distinct-client counts in `issues`
  (`removedBucketsInUse`); re-POSTing with `acknowledge_removals: true`
  proceeds and the acknowledgement is recorded in the audit metadata.
  Buckets in use by zero clients remove silently. Archived buckets render
  with an "Archived bucket" label and are excluded from new snapshots, AI
  mapping, and the assignable pill list.
- **Custom bucket ids are STABLE across edits.** The builder round-trips
  bucket ids; the save matches by id (mappings + client targets stay
  attached); payload buckets without an id are inserts.
- **Custom effective targets:** the client's personalized
  `custom_method_bucket_targets` row wins; otherwise derive from the coach's
  bucket (`fixed_amount` cents, or `percentage × monthly_income_cents`,
  derived at read time — never stored); untargeted buckets without a
  personal target have no target. Allocation rule at completion: all buckets
  targeted → targets must sum EXACTLY to income (`allocation_mismatch`);
  any untargeted bucket → positive remainder allowed (the dashboard's
  "unallocated" virtual bucket), over-allocation rejected.
- **Custom AI mapping is fully dynamic per client** — the prompt lists the
  SNAPSHOT buckets' names + descriptions + example transactions, and the
  guided-JSON response format enum-constrains `bucket_id` to the client's
  real bucket ids (`lib/budget-methods/custom/{categorize,prompts}.ts`).
  **Confidence threshold 0.7 default, 0.8 when the chosen bucket has NO
  example transactions** (less context → demand more certainty). Below
  threshold → unmapped for manual review; near-misses (within 0.05) are
  logged (`near_threshold_discard`, no PII) as threshold-tuning data.
  Manual always wins; lazy mapping on the summary read (`?map=0` skips).
- **Custom AI summaries reference buckets by their coach-given names.**
  The four generators in `lib/ai/summaries/custom/` feed bucket name +
  description + examples into the prompt; a bucket with neither description
  nor examples is referenced by NAME ONLY and the model is told not to
  assume what it represents. Never another method's vocabulary.
- **Method-aware AI summaries route through `lib/ai/summaries/` ONLY.**
  Session prep, spending summary, anomaly narration, and re-engagement copy
  resolve the client's method and dispatch to
  `lib/ai/summaries/<method>/`; output shapes are method-agnostic; any UI
  showing a routed summary shows a method badge (the session-prep slide-over
  badge). Full contract: [specs/ai-features.md](ai-features.md).
- **One `budget_setup` row per user** (UNIQUE user_id); all writes via
  `dbUpsertBudgetSetup`.
- **The zero-based invariant: assigned == income, exactly.** The categories
  save and the completion both verify `SUM(monthly_budget_cents) ===
  monthly_income_cents`; violation returns the stable code
  `income_mismatch` (never rename — clients branch on it). Other stable
  codes: `income_missing`, `method_unavailable`, `method_locked`,
  `already_complete`, `category_not_found`.
- **Zero-based transaction mapping**: `zero_based_transaction_mappings`
  (UNIQUE user_id+transaction_id) with `source` 'manual' | 'ai' | 'rule'.
  Manual always wins (AI inserts are `INSERT OR IGNORE`; a manual assign
  upserts over an AI row). AI mapping is LAZY — triggered by the dashboard
  summary read, capped (≤100 txns/call, 20/batch), under `withAiBudget`-
  style global budget guards, via Workers AI guided-JSON
  (`lib/budget-methods/zero-based/{categorize,prompts}.ts`). **Confidence
  threshold 0.7**: below it the transaction stays unmapped for manual
  review; at/above it is written as `source='ai'` so coaches can tell
  model-assigned from user-confirmed. Workers AI prompts are versioned PER
  METHOD — one template file per method, never a mega-prompt that branches.
- **Method-specific dashboards/components live in
  `components/dashboard/<method>/`** (zero-based:
  `components/dashboard/zero-based/ZeroBasedDashboard.tsx`, rendered on
  `/app` when the setup row is zero_based + complete). Don't put
  method-specific logic in shared components.
- **Three-bucket color palette is method-specific.** Teal = fixed bills,
  amber = day-to-day, coral/rose = sinking funds — Plan Ahead only. The
  zero-based views use semantic status colors (emerald under / amber 80–100%
  / rose over), not a reuse of the bucket palette.
- **Status ladder** (`computeBudgetSetupStatus`, exact order):
  `not_started` (no row) → `in_progress` (row, `completed_at IS NULL`) →
  `over_budget` (Plan Ahead: month's day-to-day actual >
  `daytoday_budget_cents × 1.05`, skipped at target 0; zero-based: any
  category's month spend > its budget; 50/30/20: any bucket's month spend >
  its derived $ target × 1.05, skipped when income is null; custom: any
  bucket's month spend > its effective target × 1.05, untargeted buckets
  never count) → `needs_attention` (any sinking fund `updated_at` ≥ 30 days
  old, OR last transaction ≥ 14 days old or none ever) → `on_track`.
- **Coach surfaces are read-only on setup data, with ONE sanctioned
  exception:** the explicit method change with `forceReset` on
  `POST /api/coach/clients/[clientId]/budget-method`. As of Sprint 5 it uses
  the same archive-and-replace orchestrator as the client flow
  (`changeBudgetMethod` with reason 'coach_reset', changed_by 'coach'): the
  old setup row is ARCHIVED (not wiped in place) and a fresh incomplete row
  is created, while `fixed_bills` / `sinking_funds` /
  `zero_based_categories` rows are KEPT. It is audit-logged
  (`coach.client.budget_method.updated`) + coach_access_logged, and emails
  the client (`sendClientSetupResetEmail`). 'coach_reset' archives are NOT
  client-restorable. Without forceReset a method change touches only the
  connection override — the existing setup stays in place and only future
  setup flows use the new method.
- **All setup writes are audit-logged** (Sprint 1 actions plus
  `budget_setup.method.selected`, `budget_setup.zero_based_categories.saved`,
  `zero_based.mapping.saved`, `coach.settings.methodology.updated`,
  `coach.client.budget_method.updated`; Sprint 4:
  `coach.custom_method.updated`, `coach.custom_method.client_override`,
  `custom_method.mapping.saved`).
- **Roster wire contract:** `budgetSummary` stays `.optional()`; `planAhead`
  / `zeroBased` / `fiftyThirtyTwenty` / `custom` sub-objects are present only
  for their own method.
- Sprint 1 invariants unchanged: setup-nudge KV rate limit (`rate_limited`),
  first-completion-only coach email (both methods' complete routes),
  day-to-day actual via `computeMonthActualsForUsers`, clean-replace screen
  saves.
- **Method data is covered by the legal docs + the data export.** The Privacy
  Policy (§2/§3/§8/§11) and Terms (§3 household, §5, §6, §13.1–13.2) disclose
  budget-setup data, method change history, AI use of setup data (incl.
  custom-template bucket names/descriptions in prompts), the coach
  method-reset write, and archive-on-change retention (versions bumped
  2026-06-11). All budget-method tables are in the self-serve data export
  (`lib/lifecycle/data-export.ts` TABLES, schema_version 3) — a new
  method-data table MUST be added there in the same change.

## Data model (`compound-core` 0083 + 0084 + 0086 + 0087 + 0088 + 0093; `compound-sessions` 0085)

- `budget_setup`, `sinking_funds`, `fixed_bills` — Sprint 1 (0083).
- `coach_settings` (0084) — coach_id UNIQUE FK profiles,
  `default_budget_method` (CHECKed, default 'plan_ahead'),
  `allow_client_choice` (0/1, default 0). Missing row reads as defaults.
  Since Gap 10 (0091) the row is pre-seeded at coach approval from the
  application's methodology answers (`coach_profiles.preferred_budget_method`
  / `preferred_allow_client_choice`; `ON CONFLICT DO NOTHING`, fallback
  `plan_ahead`/0). A `custom` preference seeds a `plan_ahead` DEFAULT — custom
  can't be a default before an active template exists; the coach onboarding
  checklist (specs/coach-platform.md) drives template creation, after which
  the coach flips the default themselves.
- `coach_connections.budget_method` (0084) — nullable per-client override.
- `zero_based_categories` (0084) — id, user_id, name, category_group,
  monthly_budget_cents, sort_order. Clean-replaced by the onboarding save
  (mappings cascade-delete with their category — intended pre-completion;
  mid-month edits need a diff-update, deferred with reassignment).
- `zero_based_transaction_mappings` (0084) — transaction_id is the LEDGER
  row id (cross-DB, app-enforced); category_id FK with CASCADE; UNIQUE
  (user_id, transaction_id).
- `client_invitations.budget_method` + `allow_client_choice` (0085,
  compound-sessions) — snapshot at invite creation.
- `fifty_thirty_twenty_categories` (0086) — id, user_id, bucket (CHECKed
  needs|wants|savings), name, sort_order. Example categories: AI-mapping
  hints + optional sub-category labels, NOT envelope budgets. Clean-replaced
  by the onboarding save.
- `fifty_thirty_twenty_mappings` (0086) — transaction_id is the LEDGER row
  id (cross-DB, app-enforced); bucket CHECKed; category_id nullable FK with
  SET NULL; `source` 'manual' | 'ai' | 'rule'; UNIQUE (user_id,
  transaction_id).
- `custom_method_templates` (0087) — id, coach_id FK profiles, name,
  description, is_active. ONE active template per coach (partial unique
  index on coach_id WHERE is_active = 1).
- `custom_method_buckets` (0087) — id, template_id FK CASCADE, name,
  description, target_type (CHECKed fixed_amount|percentage|untargeted),
  target_value (cents / integer % / NULL), example_transactions (JSON string
  array — AI hints), color_ramp (design-system ramp key:
  teal|amber|coral|purple|pink|blue|green|gray), sort_order, is_archived
  (soft delete — see invariant).
- `custom_method_client_setup` (0087) — UNIQUE user_id, template_id FK,
  template_snapshot (JSON copy of template + buckets at setup/override
  time — the client's source of truth).
- `custom_method_bucket_targets` (0087) — UNIQUE (user_id, bucket_id);
  the client's personalized $ target per bucket. bucket_id is
  APPLICATION-ENFORCED (no FK — per-client override buckets exist only in
  that client's snapshot).
- `custom_method_mappings` (0087) — transaction_id is the LEDGER row id
  (cross-DB, app-enforced); bucket_id app-enforced (snapshot reason);
  `source` 'manual' | 'ai' | 'rule' | 'override-recat'; nullable
  `confidence`; UNIQUE (user_id, transaction_id).
- `budget_setup.archived_at` + `archived_reason` (0088, table rebuild) — the
  inline UNIQUE(user_id) became the partial unique index
  `idx_budget_setup_active_user (user_id) WHERE archived_at IS NULL`;
  archived_reason CHECKed 'method_change' | 'coach_reset' | 'user_request' |
  'abandoned'. Plus `idx_budget_setup_user` for archived-history lookups.
- `budget_setup.cancelled_at` (0092, table rebuild) — subscription
  cancellation stamp, orthogonal to archived_at; 'expired' added to the
  archived_reason CHECK (a cancelled setup that aged past the 12-month
  restore window at reactivation). Same migration adds
  `profiles.last_active_method` / `reactivated_at` / `reactivation_count`
  and `coach_connections.inactive_at` (client-cancellation soft-pause).
- `budget_method_history` (0088) — id, user_id FK profiles CASCADE,
  from_method (NULL on first setup and restores), to_method, changed_by
  (CHECKed 'user' | 'coach'), budget_setup_id (the row archived by the
  change, NULL if none). APPEND-ONLY.
- `coach_connections.method_changed_at` + `method_changed_reviewed` (0088) —
  the coach roster's "review recommended" banner state.
- `profiles.setup_prompted_at` + `setup_completed_migration` (0089,
  compound-core) — the existing-user migration's once-only interstitial stamp
  and the analytics flag distinguishing migration completions from new-user
  onboarding completions.

## Flows

**Method-aware entry.** Account-onboarding completion (`completeOnboarding`)
redirects consumers with incomplete budget setup to their resolved method's
flow, or `/app/onboarding/method` when nothing resolves. The picker page
itself redirects locked/already-chosen users straight into the right flow —
making it the universal "start/resume setup" entry that emails deep-link
(nudge + reset emails point at `/app/onboarding/method`). Each method page
redirects to the other flow if resolution disagrees.

Coaches and the admin may run personal budget setup like any consumer
(Compound is bundled with a coach subscription). The picker + the four
method pages share one role gate — `needsCoachPlanSelection`
(`lib/budget-methods/setup-access.ts`): only a coach with NO active coach
subscription is redirected to `/coach/onboarding` (plan selection),
mirroring the middleware's onboarding gate. A blanket coach|admin redirect
here previously dead-ended the admin's own budget setup at the coach client
list (fixed 2026-06-11).

**Method picker (`/app/onboarding/method`)** — card grid from
`BUDGET_METHOD_INFO`; unavailable methods render locked (lock icon +
reason-specific copy via `unavailableReason`, "Coming soon" fallback when no
reason is given); the coach's default is highlighted "Your coach recommends
this" when choice is allowed.
`POST /api/onboarding/method` validates availability + choice permission +
not-complete, creates the budget_setup row (completed_at NULL), audits.

**Zero-based setup (`/app/onboarding/zero-based`)** — single client
component, 4 internal steps:
1. *Connect accounts* — same as Plan Ahead (skipped when a non-disconnected
   plaid_items row exists; skippable).
2. *Income* — `POST /api/onboarding/zero-based/income` (monthly take-home,
   ≥ $0.01).
3. *Categories* — suggested groups (Giving/Saving/Housing/Transportation/
   Food/Personal/Lifestyle) with default categories; toggle on/off, custom
   add, up/down reorder (sort_order), per-category budgets, running
   Income/Assigned/Remaining totals (green at 0, red when over). Continue
   disabled until balanced → `GET`/`POST /api/onboarding/zero-based/categories`
   (GET = resume).
4. *Summary* — grouped recap + coach badge →
   `POST /api/onboarding/zero-based/complete` (re-verifies the invariant,
   stamps completed_at, first-completion coach email) → `/app`.

**Zero-based dashboard** — `/app` renders `ZeroBasedDashboard` (self-fetch
`GET /api/zero-based/summary`) for completed zero-based users: income
progress ring (received vs expected), grouped category list with
budget/actual/remaining + status-colored bars, and the "Needs a category"
manual picker (`POST /api/zero-based/mappings`). The summary GET runs the
lazy AI mapping pass (`?map=0` skips it after a manual assign).
Reassigning dollars between categories mid-month is deferred (tracked in
mobile/docs/session-handoff.md).

**50/30/20 setup (`/app/onboarding/fifty-thirty-twenty`)** — single client
component, 5 internal steps (gated like the other flows + the 50/30/20 flag
for NEW entry; mid-setup users may continue if the flag flips off):
1. *Connect accounts* — same as the other methods (skipped/skippable).
2. *Income* — `POST .../income` (monthly take-home, ≥ $0.01).
3. *Percentages* — three sliders (integers, always summing to 100 via
   proportional redistribution), presets ("Classic 50/30/20", "Aggressive
   saver 60/20/20", "Debt focus 50/20/30", implicit Custom), live $ readouts
   derived from income, plain-language bucket helper copy →
   `POST .../percentages` (rejects non-100 with `percentages_invalid`).
4. *Category examples* — per-bucket default chips (8 needs / 7 wants /
   5 savings) the user can remove, add to, or move between buckets
   (dropdown) → `GET`/`POST .../categories` (GET = resume incl. saved
   percentages; ≥ 1 category required — they seed the AI mapper).
5. *Summary* — three target rings ($ centered, % below) →
   `POST .../complete` (re-verifies income + sum==100, stamps completed_at,
   first-completion coach email) → `/app`.

**50/30/20 dashboard** — `/app` renders `FiftyThirtyTwentyDashboard`
(self-fetch `GET /api/fifty-thirty-twenty/summary`) for completed 50/30/20
users: three bucket rings (outer ring = target, inner fill = actual progress,
status color green &lt;90% / amber 90–110% / coral &gt;110% of target), a stacked
actual-distribution bar ("am I balanced?"), and the recent-transaction list
with a colored bucket pill per row — changing the pill posts
`POST /api/fifty-thirty-twenty/mappings` (manual wins over AI). The summary
GET runs the lazy AI bucket-mapping pass (`?map=0` skips it after a manual
assign).

**Custom template builder (`/coach/settings/methodology/custom`)** — coach/
admin-gated + custom flag; linked from the methodology settings page.
Two panels: template metadata (framework name, client-facing description,
active toggle) and the bucket builder (HTML5 drag-to-reorder; per bucket:
name, helper description, target type fixed $/% of income/none, target
value, example-transaction chips with a 3+ recommendation, design-system
color-ramp picker, delete). Hard validation: ≥ 2 buckets, unique names
(case-insensitive), percentage buckets sum ≤ 100, coherent target values
(`validateTemplateInput` codes `duplicate_bucket_names`,
`percentage_sum_exceeded`, `target_value_invalid`, `too_few_buckets`).
Soft warnings (returned, non-blocking): buckets without examples, similar
bucket names ("Savings" vs "Save" — containment or ≥ 70% shared prefix).
"Preview as client" renders a read-only mock of the onboarding allocation
screen (sample $5,000 income) — no save. Backed by
`GET/POST /api/coach/settings/methodology/custom` (POST = atomic template +
buckets upsert in one D1 batch; audited `coach.custom_method.updated`).
Saving never cascades onto existing clients (snapshots; color excepted).

**Custom setup (`/app/onboarding/custom`)** — single client component,
5 internal steps (gated like the other flows + the custom flag for NEW entry
+ the active-coach-template gate, which redirects to the picker when unmet):
1. *Connect accounts* — same as the other methods (skipped/skippable).
2. *Income* — `POST /api/onboarding/custom/income` (monthly take-home,
   ≥ $0.01; method stamped 'custom').
3. *Introduction* — "Your coach uses [Template name]" + the coach's own
   description + "Here's how it works" bucket list (color dots, helper
   text). Data: `GET /api/onboarding/custom/template` (live coach template +
   resume state; 409 `no_coach_template` when unavailable).
4. *Bucket allocations* — per bucket: name (large), description (helper),
   coach's target framing (fixed $ shown and prefilled editable; % shown
   with the computed $ from the client's income; untargeted = optional
   input), running Income / Total assigned / Remaining footer
   (color-coded). All-targeted templates must reach exactly $0 remaining;
   any untargeted bucket allows a positive remainder (becomes the
   dashboard's "unallocated" virtual bucket); over-allocation blocked.
5. *Summary* — bucket cards in the coach's colors with the chosen targets +
   "0% used", coach badge → `POST /api/onboarding/custom/complete`
   (re-validates against the ACTIVE template, snapshots it into
   `custom_method_client_setup`, replaces `custom_method_bucket_targets`,
   stamps method_data {template_id, bucket_count} + completed_at,
   first-completion coach email) → `/app`.

**Custom dashboard** — `/app` renders `CustomDashboard` (self-fetch
`GET /api/custom/summary`) for completed custom users. Layout adapts to the
coach's bucket count: 2–3 side-by-side cards, 4–6 grid, 7+ compact list.
Per bucket card: name in the bucket's color ramp, effective target $,
actual $ this month, progress bar, transaction count. Header shows the
template name + the unallocated amount when positive. Recent transactions
carry a colored bucket pill — changing it posts `POST /api/custom/mappings`
(manual wins over AI; archived buckets stay selectable for historical
re-labeling). The summary GET runs the lazy AI pass (`?map=0` skips).

**Coach methodology settings (`/coach/settings/methodology`)** — radio cards
+ client-choice toggle backed by `GET/POST /api/coach/settings/methodology`
(role-gated coach/admin; POST validates the default against available
methods; defaulting to custom additionally requires the coach's active
template; audited). Linked from the settings tab strip; links on to the
custom builder when the flag is enabled. Viewing or saving the settings
(page render, REST GET, or POST) marks the coach-onboarding
"confirm your methodology" step (Gap 10, specs/coach-platform.md).

**Per-client override** — the roster detail panel
(`ClientBudgetDetailPanel`) shows a "Budget method" row with an Edit form;
changing methods on a setup-complete client surfaces the redo warning and an
opt-in reset checkbox → `POST .../budget-method` (gate: real active
connection, admin bypass refused; assigning custom requires the coach's
active template).

**Per-client custom template override** — for custom-method clients the
detail panel adds a "Customize template for this client" editor prefilled
from the client's SNAPSHOT (full bucket shape rides on the `custom`
sub-object of `GET .../budget-setup`). The coach can rename buckets, change
targets/descriptions/examples/colors, and add or remove buckets for this
client only → `POST .../custom-template-override` (full template+buckets
body, same validation as the global endpoint). On save: snapshot rewritten,
changed-target personal rows cleared, 30-day recategorization kicked off
(status copy "recategorizing their recent transactions…"), client emailed.

**Coach invites** — `createCoachInvitation` snapshots coach_settings into
the invitation; `redeemInvitation` stamps `coach_connections.budget_method`
from the snapshot when `allow_client_choice` was 0 (when 1, no override —
the picker recommends live coach settings).

**Coach roster/detail** — `buildClientBudgetSummaries` enriches zero-based
clients (per-chunk: categories + `computeZeroBasedSpendForUsers`) with
income, category count, over-budget count, largest overrun, and top-3
groups by budget (the client-card mini-bars). The detail endpoint
(`GET .../budget-setup`) gains the `zeroBased` sub-object + `methodOverride`.
Sprint 3: 50/30/20 clients get a `fiftyThirtyTwenty` roster sub-object
(income, three target + actual percentages, `mostOffTargetBucket` = largest
|actual − target| delta) rendered as three mini rings + an off-target badge
(`FiftyThirtyTwentyMiniRings`), and a detail sub-object (per-bucket
target/actual cents + pct, unmapped count) in the accordion panel.
Sprint 4: custom clients get a `custom` roster sub-object (template name,
bucket count, buckets over/under target, `mostOffTargetBucket` = largest
|actual − target| with delta cents + pct, top-3 buckets by target $)
rendered as colored mini-chips + an off-target badge (`CustomMiniCards`),
and a detail sub-object (full snapshot buckets with effective target +
actual, unmapped count) feeding both the read view and the override editor.

**Method-aware session prep (Sprint 3)** — the slide-over's
`POST .../session-prep` delegates to `generateSessionPrep`
(`lib/ai/summaries/`), which routes to the resolved method's prompt template
(Plan Ahead: bucket framing; zero-based: category-$ framing; 50/30/20:
percentage framing). The response carries `method` (`.optional()` on the
wire) and the slide-over shows it as a badge. KV cache 4h per
(client, month); pre-Sprint-3 cached entries parse with `method: null`.

**Customer settings card (`/app/settings/budget-method`, Sprint 5)** — added
to the settings nav. Shows the current method (BUDGET_METHOD_INFO name +
description), "Setup completed [date]" (or "Setup in progress"), and either
the "Change method" flow (self-serve: picker of the OTHER methods with the
archive warning, confirm/cancel — closing without confirming changes
nothing) or, when the coach has choice OFF, "[Coach name] manages your
budget method… bring it up in your next session" (no button). Backed by
`GET /api/budget-method` (the REST mirror of the card's data for mobile).

**Method change flow (Sprint 5)** — `POST /api/budget-method/change`
{ budgetMethod } → validates choice permission + not-same-method + custom
gate, runs `changeBudgetMethod` (archive + history + fresh row), flags +
emails the coach when connected, audits `budget_setup.method_changed`, and
returns `{ archivedSetupId, newSetupId, hasPriorSetupForNewMethod,
redirectTo }`. redirectTo = the restore-offer interstitial when a completed
prior setup exists for the new method, else the method's onboarding flow.
Mid-change the dashboard renders the "Setup in progress" card ("You're
setting up [method]" + Continue setup → the method's flow, which resumes
from its saved state) instead of a blank method section.

**Restore offer (`/app/onboarding/[method]/restore-offer`, Sprint 5)** — a
full interstitial (dynamic segment over the onboarding-path slugs), shown
only mid-change with a restorable predecessor (else it redirects on).
"Welcome back to [method]" + a method-specific summary of the archived
setup (Plan Ahead: fixed/day-to-day totals + sinking-fund count; zero-based:
category count + income; 50/30/20: pct split + income; custom: snapshot
template name + bucket count, with a warning when the coach's template has
since been deleted/deactivated) + last-used date. "Restore my previous
setup" → `POST /api/budget-method/restore` { archivedSetupId } → un-archive
+ abandon the attempt + gap-review stamp + audit `budget_setup.restored` →
dashboard. "Start fresh" → the onboarding flow. A custom restore can come
back 409 `stale_buckets` (Gap 11): the actions component shows the coach-
removed bucket names in an amber warning and swaps the primary button to
"Restore anyway", which re-POSTs with `{ force: true }`.

The interstitial's data has a REST mirror for mobile (Gap 3, 2026-06-11):
`GET /api/budget-method/restorable` → `BudgetMethodRestorableResponse`
`{ method, restorable: { archivedSetupId, archivedAt, summaryLine,
templateWarning } | null }` — the active (incomplete) setup's method plus
its restorable predecessor; `restorable` is null when no offer applies
(no active setup, setup already complete, or nothing restorable). The
one-line recap is built by the shared
`lib/budget-methods/restore-summary.ts` `summarizeRestorableSetup` (used by
the web page AND the route, so the two surfaces can't drift).

**Existing-user migration (`/app/welcome-back`)** — the dashboard guard sends
a consumer with no active setup row here on their first method-less `/app`
load (later loads go to the method picker). The page stamps
`setup_prompted_at` on first render (audited `budget_setup.migration_prompted`),
re-validates state (complete → `/app`; own row in progress → resume its flow;
coach-locked method → straight into that flow, no picker), and otherwise
renders the standard method cards with returning-user copy ("Welcome back —
one quick step" + the "your accounts are already set up" reassurance
footnote). Selection posts `POST /api/budget-method/initialize` → creates the
incomplete setup row, audits + fires the
`budget_method_migration_initialized` analytics event, returns
`{ setupId, redirectTo }` → the method's own onboarding flow, whose
connect-accounts step already self-skips when a non-disconnected Plaid item
exists (a revoked item naturally re-surfaces the step as a skippable
reconnect prompt). Completion stamps `setup_completed_migration = 1` and
fires `budget_method_migration_completed` (plus the richer
`migration.completed` Gap-4 event with account age).

**Method-aware analytics (Gap 4)** — every funnel/engagement surface in this
spec emits a Zod-validated event through `trackEvent()`
(`lib/analytics/events.ts`): the onboarding funnel
(`onboarding.method_picker_viewed` → `method_selected` → per-method
`step_completed` → `completed` via `trackBudgetSetupCompleted` in
`lib/budget-methods/setup-analytics.ts`), method change/restore
(`method.changed` / `restore_offered` / `restored`; declines are derived, not
emitted), coach overrides (`coach.client_method_changed`), session prep +
nudges, method-specific creation events (sinking funds, zero-based
categories, 50/30/20 preset, custom templates/overrides), AI summary events,
`dashboard.viewed` (web RSC + mobile mirror, with `is_partner`), and the
daily-cron time-derived events (`onboarding.abandoned`,
`household.invite_expired`, `migration.abandoned` —
`src/workers/cron/budget-method-events.ts`). MUST NOT put free-text user
content in payloads — preset names are allowlisted via
`lib/budget-methods/defaults.ts`, everything else becomes `"custom"`. Full
event→seam map: `docs/product-analytics.md`; dashboard SQL:
`lib/analytics/queries.ts`.

**Coach review banner (Sprint 5)** — roster cards (mobile card + desktop
Setup cell) show "[Client] changed methods on [date] — review recommended"
while `method_changed_reviewed = 0`; Dismiss posts
`POST /api/coach/clients/[clientId]/acknowledge-method-change` (real
connection only, admin bypass refused) and refreshes. The roster wire
carries it as `coachClient.methodChangedAt` (`.optional()`, null once
reviewed).

## Pay Yourself First (Sprint 6)

One sentence: move your savings first, spend the rest however you like.

**Invariants:**

- **PYF has NO transaction categories.** Transactions flow into a plain feed —
  never assign bucket/category metadata to a PYF user's transactions; the
  Vectorize mapping resolver returns `bucketOrCategory: null` for every PYF
  transaction (explicit case in `lib/budget-methods/mapping.ts`). The
  simplicity is intentional.
- **Available-to-spend is always `monthly_income_cents −
  savings_target_cents`.** Nothing else is ever subtracted — no bills, no
  fixed expenses; that would change the method's character.
- **Derived values are recomputed on every save, never trusted stale.**
  `method_data` carries `savings_target_type` ('fixed_amount' | 'percentage'),
  `savings_target_value` (cents or integer % 1–95), and the derived
  `savings_target_cents` + `available_to_spend_cents` (stored for fast roster
  reads). The savings-target route recomputes both; an income re-save
  recomputes them against the new income. A percentage target is floored at
  $1 (`payYourselfFirstTargetCents`); a fixed target ≥ income is rejected
  (400 `target_exceeds_income`); a target against null income is rejected
  (409 `income_missing` — the client redirects back to the income screen).
- **Savings-transfer detection is best-effort and its copy never accuses.**
  Detector (`detectSavingsTransferForUsers`): an outbound transaction from any
  connected CHECKING account matching the target ±5% in the first 5 days of
  the month; all checking accounts are scanned (multiple savings destinations
  are fine). Three states: `detected` / `not_detected` ("not recorded yet" —
  never "not done") / `untrackable` (no non-checking depository account
  connected → "status unknown — connect a savings account to track this").
  Never present a non-detected transfer as confirmed missing; the client may
  save to an unconnected account. The AI generators carry the same framing.
- **Flag-for-coach-review is PYF's one per-transaction action.**
  `pyf_flagged_transactions` (compound-core, migration 0093; unique
  user_id+transaction_id; same cross-DB shape as the 50/30/20 mappings).
  Client flags/unflags via `POST /api/pay-yourself-first/flag` (ownership
  checked against the budget owner's ledger; partner flags persist under the
  OWNER's user_id, Gap-2 style). The coach's "Mark reviewed"
  (`POST /api/coach/clients/[clientId]/pyf-flag-review`, real connection
  only, audited `pyf.flag_reviewed`) stamps `reviewed_at`/`reviewed_by` —
  rows are kept, never deleted. Open flags are the coach's agenda items
  (detail panel + session prep) and drive the `needs_attention` status.
- **Status ladder:** `over_budget` when month spend > available × 1.05;
  `needs_attention` when any open flag exists (before the shared
  staleness checks); otherwise the shared ladder applies.
- **PYF is the on-ramp method.** The dashboard shows a dismissible upgrade
  prompt once the completed setup is 60+ days old (KV
  `pyf_upgrade_prompt_dismissed:<userId>`, no TTL — dismiss is forever;
  coach-connected users get "Ask my coach", others "Explore other methods").
  The coach detail panel + session prep carry the graduation cue when the
  client is 60+ days on PYF with the transfer detected 2 months running.
  `pyf.method_upgraded` fires in `POST /api/budget-method/change` when
  `from_method === 'pay_yourself_first'` (months_on_pyf from the archived
  row's created_at) — the key signal for the on-ramp thesis; don't remove
  either without discussion.
- **Picker order is complexity low → high** (`METHOD_PICKER_ORDER`: PYF,
  50/30/20, Plan Ahead, zero-based, custom) on both the web picker page and
  `GET /api/onboarding/method` (mobile renders payload order).
  `BUDGET_METHODS` itself stays append-only — analytics enums and DB checks
  key off it.

**Flow** (`/app/onboarding/pay-yourself-first`, mobile
`/onboarding/pay-yourself-first`): connect accounts (shared, skippable) →
income (`POST /api/onboarding/pay-yourself-first/income`) → savings target
(segmented fixed-$/percentage control; 10/15/20%-of-income suggestion chips;
5–50% slider; live "Available to spend" readout — the whole method in one
number; `POST .../savings-target`, GET same route for resume) → summary
(income / save-first / available; sub-10% targets get a gentle non-blocking
nudge; `POST .../complete` requires income + target — codes `income_missing`
/ `target_missing` — and fires the standard first-completion coach email).

**Dashboard** (`GET /api/pay-yourself-first/summary`): available-to-spend
hero with a green (<80%) / amber (80–100%) / coral (over) progress bar,
savings-status card (target + transfer state), the plain feed with the flag
toggle, and the upgrade prompt. The route also emits the month-deduped
(KV-marker) `pyf.savings_transfer_detected` / `pyf.over_available` events.
Coach roster carries `budget_summary.payYourselfFirst` (income, target $ and
computed %, available, spent, transfer detected, open-flag count); the client
card renders the savings chip + spent-of-available bar + flag badge.

## Edge cases

- Sprint 1 cases unchanged (no Plaid → screen renders; repeat completion
  idempotent + no second email; etc.).
- Coach default changed mid-onboarding → existing budget_setup rows win
  (resolution step 2); only new clients get the new default.
- Coach disconnects → the removed connection's override is ignored; the
  client's own `budget_setup.budget_method` governs.
- Flag disabled mid-session → option lists hide zero-based; existing
  zero-based clients (and mid-setup users, via resolution) still function.
- Method change without forceReset → connection override only; existing
  setup keeps rendering until the client redoes setup.
- New category mid-month → remaining recomputes from current categories;
  past transactions are NOT retroactively recategorized (mappings persist
  by transaction id).
- Borderline AI confidence (e.g. 0.71) → mapped but `source='ai'`, visible
  as model-assigned.
- Assigned ≠ income → inline UI error + server 400 `income_mismatch`; the
  client cannot submit or complete.
- AI budget exhausted / model failure → transactions stay unmapped (manual
  picker still works); the dashboard never blocks on AI.
- Slider rounding (50.0 + 30.0 + 20.0 ≠ 100 float drift) → impossible by
  construction: percentages are integers and `redistributePercentages`
  normalizes the sum to exactly 100 on every move; the server re-checks.
- PYF: income not set when the savings-target screen loads/saves → 409
  `income_missing`; the client redirects back to the income screen.
- PYF: fixed target ≥ income → inline validation + server 400
  `target_exceeds_income`.
- PYF: percentage target that rounds below $1 → floored at $1 server-side
  (and in the client preview).
- PYF: no savings account connected → transfer detection returns
  `untrackable` ("status unknown" copy, never "not recorded").
- PYF: multiple savings accounts → detection scans ALL checking outflows,
  not transfers to one destination.
- PYF: over available-to-spend → coral bar + over-budget badge only; nothing
  is blocked.
- PYF: coach marks a flag reviewed → row stamped (kept), audited; client
  re-flagging the same transaction re-opens the same row.
- PYF: upgrade prompt dismissed → never shown again (KV flag, no TTL);
  no-coach users get the method-picker CTA instead of coach messaging.
- Custom percentages that don't sum to 100 → continue disabled client-side +
  server 400 `percentages_invalid`.
- Income changes after 50/30/20 setup → dollar targets recompute on the fly
  (derived, never stored).
- 50/30/20 transaction with a bucket but no category → counts toward the
  bucket's actual; just not sub-labeled in the UI.
- Method-specific AI generator missing (none today — all four methods are
  registered as of Sprint 4) → `MethodNotImplementedError` from the
  summaries router; session prep surfaces the generic "Unable to generate"
  503 `ai_unavailable`; anomaly / re-engagement / spending summary fall back
  to the method-neutral generators (they must always deliver copy).
- Coach edits template after clients completed setup → existing clients keep
  their `template_snapshot`; only NEW setups see the change (color excepted).
- Coach deletes a bucket with mapped transactions → soft-archived only;
  historical mappings stay resolvable; UI shows "Archived bucket".
- Template marked inactive mid-use → existing clients unaffected; new
  signups blocked (`no_coach_template`); the builder warns the coach.
- Bucket with 0 example transactions → AI maps on name + description only
  with the threshold raised to 0.8.
- Two similar bucket names ("Savings" / "Save") → builder warning at save
  time (non-blocking).
- Client edits a coach target during onboarding → respected; stored in
  `custom_method_bucket_targets`, never written back to the template.
- AI confidence 0.69 (just under threshold) → left unmapped, logged as
  `near_threshold_discard` for threshold tuning.
- Per-client override applied → last 30 days of NON-manual mappings re-run
  as `source='override-recat'`; manual assignments and older history are
  never touched.
- Coach changes a bucket's color ramp → cascades live to every client still
  carrying that bucket id (the one snapshot exception — purely visual).
- AI summary borrowing another method's vocabulary → every method prompt
  carries explicit negative examples ("Do NOT use … envelope categories /
  buckets / percentage targets").
- Sprint 5: rapid A → B → A → two history rows + two archived setups; the
  restore offer targets the MOST RECENTLY archived matching (completed) row.
- Sprint 5: change mid-onboarding (never completed) → the incomplete setup
  is archived like any other ('method_change') but never produces a restore
  offer; brand-new users with no setup row get the fresh row only (history
  records from_method NULL).
- Sprint 5: coach disconnects after a client change → the email already
  went out; `method_changed_at` stays set on the connection row for a
  reconnect.
- Sprint 5: `allow_client_choice` flips OFF after a completed change → the
  change stands; only new attempts are rejected (`coach_controls_method`).
- Sprint 5: restore attempted on a 'coach_reset' archive → 403
  `not_restorable`.
- Sprint 5: restore-offer for a custom setup whose coach template was since
  deleted/deactivated → offer still shown (the snapshot is self-contained)
  with a "template may have changed" warning.
- Sprint 5: gap-period transactions after a restore → left mapped to the
  abandoned method's tables; dashboard shows the dismissible
  "transactions from [range] need to be categorized" hint; no auto-remap.
- Sprint 5: client opens the change panel and navigates away → nothing is
  archived; the confirm POST is the only state change.
- Gap 11: coach deleted the entire template's buckets and rebuilt → every
  snapshot bucket is stale; forced restore still works and the dashboard
  shows the divergence banner (the snapshot is self-contained).
- Gap 11: coach removes a bucket no client has targets or mappings for →
  hard-deletes silently, no 409 (clients whose snapshots still carry it see
  the divergence banner, nothing breaks).
- Gap 11: re-index enqueued for a user with 0 transactions → the first
  delivery reads an empty batch, deletes the KV progress key, and completes.
- Gap 11: re-index batch fails mid-job → Queues redelivers the SAME message
  (same cursor); embedding upserts are idempotent, so the batch replays
  safely and the walk resumes where it left off.
- Migration: user prompted but never picked → next `/app` load goes to the
  method picker (the interstitial is never force-shown twice); prompted and
  mid-flow → the dashboard's "Setup in progress" card, no redirect.
- Migration: user with a cancelled subscription → never reaches the guard
  (the middleware subscription gate fires first) and is excluded from the
  cron count.
- Migration: admin/coach loads `/app` → guard skips them (roles never
  budget); household members on an owner's sub are guarded like any consumer
  but not counted by the cron (no own `subscriptions` row).
- Migration: transient D1 failure on the guard read → fail open to the
  dashboard (never a redirect off a failed read); the welcome-back page
  re-validates everything itself, so a stale redirect self-corrects.

## Error states (Gap 7)

Shared error UI lives in `components/errors/` (`MethodNotSetError`,
`AIUnavailableCard`, `SetupIncompleteSection`, `HouseholdInviteError`,
`CoachManagedMethod`, `TemplateUnavailable`, `SetupExpired`) — plain-English
headline (never the word "error"), a reason when safe, a clear next action;
never a stack trace or internal code slug. The `{ error, code?, issues? }`
wire shape is pinned by `apiErrorResponseSchema` in `lib/api/errors.ts`
(with `METHOD_ERROR_CODES` / `HOUSEHOLD_INVITE_ERROR_CODES` constants).
Sentry decisions live with the CALLERS; `captureException`/`log.error`
accept a `fingerprint: string[]` field that overrides stack-trace grouping
(applied in both the consumer-worker capture and the main→consumer
`/__sentry-forward` path).

| State | User sees | Sentry |
|---|---|---|
| Method not set (new user) | Dashboard guard redirects to onboarding; settings card shows `MethodNotSetError` | No — expected |
| Completed setup with unsupported `budget_method` | Dashboard "needs to be reset" card → settings change flow (the repair path; the picker would bounce a completed setup) | Yes — `['method_not_implemented', method]` |
| `MethodNotImplementedError` in AI summaries | Session prep: 503 `ai_unavailable` → "Unable to generate prep" + retry; consumer surfaces: neutral fallback | Yes — `['method_not_implemented', method]` |
| AI summary generation fails | Consumer: quiet `AIUnavailableCard` (auto-retries next load); coach slide-over: retry variant | Yes — `['ai_summary_failure', method]` |
| AI mapping pass writes 0 of ≥10 candidates | Existing "Needs a category" manual list | Yes — `['ai_confidence_degradation', method]` (systemic prompt-degradation signal) |
| Zero-based setup complete but 0 categories | `SetupIncompleteSection` ("finish your setup") in place of the method section | Yes — integrity (only when completed) |
| Custom template missing mid-onboarding (coach connected) | `TemplateUnavailable` full screen, "Message your coach" CTA (no silent bounce to the picker; no-coach still redirects) | Yes — coachId + clientId |
| Custom summary 404 for a completed custom client | Dashboard `TemplateUnavailable`; coach roster shows the "Custom template missing — action needed" badge (derived: method custom + setupComplete + no custom rollup) | Yes — coachId + clientId |
| Method change blocked by coach | `coach_controls_method` toast / `CoachManagedMethod` settings copy | No — audited `method_change.blocked_by_coach` |
| Restore >12 months old | No offer; direct POST 403 `setup_expired` → `SetupExpired` ("start fresh") | No — expected |
| Restore of a coach reset | 403 `not_restorable` | No — expected |
| Household invite expired / redeemed / full / own / already-in-household | Silent redemption failure carries `?household_invite_error=<code>` to `/app`, which renders the `HouseholdInviteError` banner; invite POST returns the same stable codes | No — expired is audited `household.invite_expired` |

Household redemption also enforces **one household at a time** (Gap 7): a
redeemer whose profile already carries a different `household_id` is rejected
with `already_in_household` — no silent household hop.

## Implementing files

Sprint 1 files unchanged, plus:
- `src/db/migrations/0084_coach_methodology_settings.sql` ·
  `0085_invitations_budget_method.sql`
- `lib/budget-methods/{resolve,availability,coach-settings}.ts` ·
  `lib/budget-methods/types.ts` (method info/paths, zero-based schema) ·
  `lib/budget-methods/zero-based/{setup,categorize,prompts}.ts`
- `app/api/coach/settings/methodology/route.ts` ·
  `app/api/coach/clients/[clientId]/budget-method/route.ts`
- `app/api/onboarding/method/route.ts` ·
  `app/api/onboarding/zero-based/{income,categories,complete}/route.ts` ·
  `app/api/zero-based/{summary,mappings}/route.ts`
- `app/(app)/app/onboarding/method/{page,MethodPicker,loading}.tsx` ·
  `app/(app)/app/onboarding/zero-based/{page,ZeroBasedFlow,loading}.tsx`
- `components/dashboard/zero-based/ZeroBasedDashboard.tsx` ·
  `app/(app)/app/page.tsx` (method-aware section) ·
  `app/(app)/app/onboarding/actions.ts` (method-aware redirect)
- `app/(coach)/coach/settings/methodology/{page,MethodologySettingsForm,loading}.tsx`
  · `app/(coach)/coach/{ClientBudgetPanel,ClientsTable}.tsx` ·
  `lib/budget-methods/coach-summary.ts` · `lib/coach/invitations.ts` ·
  `lib/email.ts` (`sendClientSetupResetEmail`)
- Skeletons: `components/skeletons/screens/{ZeroBasedOnboardingSkeleton,MethodPickerSkeleton,CoachMethodologySkeleton}.tsx`
- Tests: `__tests__/lib/budget-methods/{status,resolve}.test.ts` ·
  `__tests__/app/onboarding/actions.test.ts`

Sprint 3 files:
- `src/db/migrations/0086_fifty_thirty_twenty.sql`
- `lib/budget-methods/fifty-thirty-twenty/{setup,percentages,categorize,prompts}.ts`
  · `lib/budget-methods/types.ts` (buckets, pct schema, derived targets) ·
  `lib/budget-methods/availability.ts` (50/30/20 flag)
- `app/api/onboarding/fifty-thirty-twenty/{income,percentages,categories,complete}/route.ts`
  · `app/api/fifty-thirty-twenty/{summary,mappings}/route.ts`
- `app/(app)/app/onboarding/fifty-thirty-twenty/{page,FiftyThirtyTwentyFlow,loading}.tsx`
  · `components/dashboard/fifty-thirty-twenty/FiftyThirtyTwentyDashboard.tsx`
  · `app/(app)/app/page.tsx` (50/30/20 section)
- `lib/ai/summaries/` (index, router, shared/, one folder per method ×
  4 generators) · callers: `app/api/coach/clients/[clientId]/session-prep/route.ts`,
  `app/api/insights/latest/route.ts`, `lib/anomaly-spending.ts`,
  `src/workers/queue-consumer.ts` (reengage)
- Coach: `lib/budget-methods/coach-summary.ts` (fiftyThirtyTwenty rollup) ·
  `app/api/coach/clients/[clientId]/budget-setup/route.ts` ·
  `app/(coach)/coach/{ClientBudgetPanel,ClientsTable}.tsx`
- Skeletons: `components/skeletons/screens/FiftyThirtyTwentyOnboardingSkeleton.tsx`
- Tests: `__tests__/lib/budget-methods/percentages.test.ts` ·
  `__tests__/lib/ai/summaries-router.test.ts` · status test 50/30/20 cases

Sprint 4 files:
- `src/db/migrations/0087_custom_method.sql`
- `lib/budget-methods/custom/{templates,setup,summary,categorize,prompts,recategorize}.ts`
  · `lib/budget-methods/types.ts` (custom target types, color ramps, custom
  method_data schema; custom joins `IMPLEMENTED_METHODS` +
  `METHOD_ONBOARDING_PATH`) ·
  `lib/budget-methods/availability.ts` (custom flag,
  `coachHasActiveCustomTemplate`, `customAvailableForClient`) ·
  `lib/budget-methods/setup.ts` (`parseCustomMethodData`, custom status arm)
- `app/api/coach/settings/methodology/custom/route.ts` ·
  `app/api/onboarding/custom/{template,income,complete}/route.ts` ·
  `app/api/custom/{summary,mappings}/route.ts` ·
  `app/api/coach/clients/[clientId]/custom-template-override/route.ts`
- `app/(coach)/coach/settings/methodology/custom/{page,CustomTemplateBuilder,loading}.tsx`
  · `app/(app)/app/onboarding/custom/{page,CustomFlow,loading}.tsx` ·
  `components/dashboard/custom/CustomDashboard.tsx` ·
  `app/(app)/app/page.tsx` (custom section)
- `lib/ai/summaries/custom/{session-prep,spending-summary,anomaly-narration,re-engagement}.ts`
  + router registration
- Coach: `lib/budget-methods/coach-summary.ts` (custom rollup) ·
  `app/api/coach/clients/[clientId]/budget-setup/route.ts` (custom detail) ·
  `app/(coach)/coach/{ClientBudgetPanel,ClientsTable}.tsx` (`CustomMiniCards`,
  `CustomDetailSection`, override editor) · `lib/email.ts`
  (`sendClientTemplateUpdatedEmail`)
- Skeletons: `components/skeletons/screens/{CustomTemplateBuilderSkeleton,CustomOnboardingSkeleton}.tsx`
- Tests: `__tests__/lib/budget-methods/custom.test.ts` · status test
  custom factory field

Sprint 5 files:
- `src/db/migrations/0088_method_change.sql`
- `lib/budget-methods/method-change.ts` (changeBudgetMethod,
  findRestorableSetup, restoreArchivedSetup, parseGapReview,
  flagMethodChangeForCoachStmt) · `lib/budget-methods/setup.ts` +
  `lib/budget-methods/coach-summary.ts` (archived_at IS NULL filters;
  partial-index upsert) · `lib/budget-methods/availability.ts` (flags
  removed — custom template gate only) · `lib/hints.ts` (gapReviewHintKey)
- `app/api/budget-method/{route,change/route,restore/route}.ts` ·
  `app/api/coach/clients/[clientId]/acknowledge-method-change/route.ts` ·
  `app/api/coach/clients/[clientId]/budget-method/route.ts` (forceReset →
  archive semantics)
- `app/(app)/app/settings/budget-method/{page,BudgetMethodChanger,loading}.tsx`
  · `app/(app)/app/onboarding/[method]/restore-offer/{page,RestoreOfferActions,loading}.tsx`
  · `app/(app)/app/page.tsx` (setup-in-progress card + gap-review hint) ·
  `app/(app)/app/settings/_components/SettingsNav.tsx`
- Coach: `lib/coach/access.ts` + `lib/coach/roster.ts` +
  `app/(coach)/coach/{page,ClientsTable}.tsx` (methodChangedAt + banner) ·
  `lib/email.ts` (`sendClientMethodChangedEmail`)
- Flag removal: onboarding pages (zero-based, fifty-thirty-twenty, custom,
  method picker), `app/api/onboarding/method/route.ts`, coach methodology
  settings page + routes
- Skeletons: `components/skeletons/screens/RestoreOfferSkeleton.tsx`
- Tests: `__tests__/lib/budget-methods/method-change.test.ts`

Gap 8 + 9 files (2026-06-11):
- `lib/budget-methods/availability.ts` (`customAvailabilityForClient` with
  `requires_coach` / `no_coach_template`) · picker GET + page + welcome-back +
  settings change panel (`unavailableReason` lock copy)
- `lib/budget-methods/mapping.ts` (`resolveTransactionMapping(s)`,
  `refreshTransactionEmbeddings`, `reindexRecentTransactionEmbeddings`) ·
  `lib/ai/embeddings.ts` (transaction embeddings + method-scoped
  `searchTransactions`) · `lib/plaid/sync.ts` (upsert/delete hooks) ·
  `src/workers/cron/vectorize-backfill.ts` (+ daily-cron registration)
- `app/api/app/transactions/search/route.ts` ·
  `app/api/coach/clients/[clientId]/transactions/search/route.ts` ·
  `app/(app)/app/transactions/SmartSearchResults.tsx`
- Tests: `__tests__/lib/budget-methods/mapping.test.ts`

Gap 11 files (2026-06-11 — snapshot validation + durable re-index; no
migration needed: `is_archived` already exists and bucket_id never had an FK):
- `lib/budget-methods/custom/snapshot-validation.ts` (staleSnapshotBuckets,
  validateSnapshotIntegrity) · `lib/budget-methods/custom/setup.ts`
  (snapshot bucket `origin`) · `lib/budget-methods/custom/summary.ts`
  (staleBucketCount) · `lib/budget-methods/custom/templates.ts`
  (targets-aware archival, removedBucketsInUse)
- `lib/budget-methods/reindex.ts` (enqueueVectorizeReindex,
  processVectorizeReindexBatch) · `src/workers/queue-consumer.ts`
  (`vectorize_reindex_user` handler) · `lib/budget-methods/mapping.ts`
  (reindexRecentTransactionEmbeddings removed — superseded by the queue job)
- `app/api/budget-method/{change,restore}/route.ts` (queue enqueue;
  restore `stale_buckets` gate + `force`) ·
  `app/api/coach/settings/methodology/custom/route.ts` (`buckets_in_use` +
  `acknowledge_removals`) ·
  `app/api/coach/clients/[clientId]/custom-template-override/route.ts`
  (origin stamping) · `app/api/custom/summary/route.ts` (staleBucketCount)
- `app/(app)/app/onboarding/[method]/restore-offer/RestoreOfferActions.tsx`
  (restore-anyway flow) · `components/dashboard/custom/CustomDashboard.tsx`
  (divergence banner) ·
  `app/(coach)/coach/settings/methodology/custom/CustomTemplateBuilder.tsx`
  (removal confirm block)
- Tests: `__tests__/lib/budget-methods/snapshot-validation.test.ts`

Existing-user migration files:
- `src/db/migrations/0089_existing_user_setup_migration.sql`
- `lib/budget-methods/migration.ts` (dbMarkSetupPrompted,
  dbMarkMigrationSetupCompleted, recordMigrationCompletionIfAny,
  setupGuardRedirect)
- `app/(app)/app/page.tsx` (dashboard guard) ·
  `app/(app)/app/welcome-back/{page,loading}.tsx` ·
  `app/(app)/app/onboarding/method/MethodPicker.tsx` (reusable
  endpoint/heading/footnote props)
- `app/api/budget-method/initialize/route.ts` · the four method complete
  routes (migration-completion stamping)
- `src/workers/cron/cost-alerts.ts` (checkUsersWithoutBudgetSetup)
- Tests: `__tests__/lib/budget-methods/migration.test.ts`

Gap 2 files (2026-06-11 — household / spouse shared budget; no migration
needed: households + `profiles.household_id` already exist):
- `lib/budget-methods/household.ts` (getBudgetView, getBudgetOwnerId,
  ownerOnlyGuard, requireBudgetOwner) · `lib/budget-methods/resolve.ts`
  (partner view resolves as the owner, choice forced off)
- Owner-scoped reads: `app/(app)/app/page.tsx` (setup read + guard + partner
  banner) · `app/api/{zero-based,fifty-thirty-twenty,custom}/summary/route.ts`
  · `app/api/budget-method/route.ts` (`isSharedBudget` +
  `sharedBudgetOwnerName`) · `app/(app)/app/settings/budget-method/page.tsx`
  (managed-by-owner message)
- Owner-stamped mapping writes: `app/api/{zero-based,fifty-thirty-twenty,custom}/mappings/route.ts`
- `owner_only` guards: `app/api/budget-method/{change,restore,initialize}/route.ts`
  + every `app/api/onboarding/*` write route ·
  `app/(app)/app/onboarding/method/page.tsx` (partner redirect)
- Household membership: `app/api/household/leave/route.ts` (member-initiated
  exit; `owner_cannot_leave`) · audit on invite/remove/leave ·
  `app/(app)/app/settings/HouseholdMembersPanel.tsx` (leave UI)
- Coach: `lib/coach/roster.ts` + `app/(coach)/coach/page.tsx` (`household`
  enrichment) · `app/(coach)/coach/ClientsTable.tsx` (HouseholdBadge) ·
  `lib/coach/invitations.ts` (`household_partner_of_client` block) + both
  invite surfaces · `mobile/components/ui/ClientCard.tsx` (badge)
- Mobile: `mobile/lib/api.ts` (`household.leave`) ·
  `mobile/app/(app)/settings/household.tsx` (leave flow, owner-only invite)
- Errors: `HOUSEHOLD_ERRORS` in `lib/errors/messages.ts`
- Tests: `__tests__/lib/budget-methods/{household,resolve}.test.ts`

Sprint 6 files (Pay Yourself First):
- `src/db/migrations/0093_pay_yourself_first.sql` (`pyf_flagged_transactions`)
- `lib/budget-methods/types.ts` (`pay_yourself_first` in BUDGET_METHODS /
  IMPLEMENTED_METHODS / BUDGET_METHOD_INFO / METHOD_ONBOARDING_PATH,
  `METHOD_PICKER_ORDER`, `PayYourselfFirstMethodData` +
  `payYourselfFirstTargetCents`) · `lib/budget-methods/setup.ts`
  (`parsePayYourselfFirstMethodData`, PYF status-ladder inputs) ·
  `lib/budget-methods/pay-yourself-first/setup.ts` (activity, transfer
  detection, flag helpers) · `lib/budget-methods/mapping.ts` (explicit
  `bucketOrCategory: null` case)
- Routes: `app/api/onboarding/pay-yourself-first/{income,savings-target,complete}/route.ts`
  · `app/api/pay-yourself-first/{summary,flag}/route.ts` ·
  `app/api/pay-yourself-first/upgrade-prompt/dismiss/route.ts` ·
  `app/api/coach/clients/[clientId]/pyf-flag-review/route.ts` ·
  `app/api/coach/clients/[clientId]/budget-setup/route.ts` (PYF section +
  upgrade cue) · `app/api/budget-method/change/route.ts`
  (`pyf.method_upgraded`)
- Web UI: `app/(app)/app/onboarding/pay-yourself-first/{page,PayYourselfFirstFlow,loading}.tsx`
  · `components/dashboard/pay-yourself-first/PayYourselfFirstDashboard.tsx`
  · `components/skeletons/screens/PayYourselfFirstOnboardingSkeleton.tsx`
- Coach UI: `lib/budget-methods/coach-summary.ts` (PYF enrichment) ·
  `app/(coach)/coach/ClientBudgetPanel.tsx` (`PayYourselfFirstBar`, detail
  section + Mark reviewed) · `app/(coach)/coach/ClientsTable.tsx` ·
  `app/(coach)/coach/settings/methodology/MethodologySettingsForm.tsx`
  (picker order + coach note)
- AI: `lib/ai/summaries/pay-yourself-first/{context,session-prep,spending-summary,anomaly-narration,re-engagement}.ts`
  + router registration
- Analytics: `lib/analytics/track.ts` + `lib/analytics/events.ts` (the five
  `pyf.*` events)
- Mobile: `mobile/app/onboarding/pay-yourself-first.tsx` ·
  `mobile/components/method-dashboard/PayYourselfFirstSection.tsx` ·
  `mobile/components/ui/ClientMethodSummary.tsx` (PYF variant) ·
  `mobile/constants/{budgetMethods,queryKeys}.ts` · `mobile/lib/api.ts`
  (`budgetMethod.payYourselfFirst`) · `packages/shared/types/budget.ts`
  (wire re-exports)

## Mobile parity

The entire consumer + coach surface is REST-first (no Server Actions), so
mobile can consume it as-is. The mobile *screens* (method picker, zero-based
+ 50/30/20 + custom setup flows + dashboards, coach methodology settings +
custom template builder, per-client overrides, session-prep method badge)
are deferred — tracked in `mobile/docs/session-handoff.md` (2026-06-11
notes). Sprint 5's surface follows the same pattern: the REST endpoints
(`GET /api/budget-method`, `POST /api/budget-method/{change,restore}`,
`POST .../acknowledge-method-change`, and the migration's
`POST /api/budget-method/initialize` with its typed
`BudgetMethodInitializeResponse`) are mobile-ready with typed response
schemas; the mobile screens (settings card, change flow, restore offer,
coach banner, welcome-back interstitial) are deferred with the rest of the
budget-method screens. New
wire fields are `.optional()` (`budgetSummary.fiftyThirtyTwenty`,
`budgetSummary.custom`, `budgetSummary.payYourselfFirst`,
`sessionPrep.method`, budget-setup `fiftyThirtyTwenty` + `custom` +
`payYourselfFirst`, `coachClient.methodChangedAt`) so older app
builds degrade.

Sprint 6 ships its mobile screens in the SAME change (full parity, no
deferral): the PYF onboarding flow (`mobile/app/onboarding/pay-yourself-first.tsx`),
the PYF dashboard section (`PayYourselfFirstSection` in the Gap-3 method
router — the flag action is a row tap + action sheet, the codebase's
established row-action idiom, in place of the spec'd swipe gesture), and the
coach client-card PYF variant. The picker needed no mobile change — cards
and order are API-driven.
