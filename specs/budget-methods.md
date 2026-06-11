# Budget Methods (Sprint 1: Plan Ahead · Sprint 2: coach methodology + zero-based)

Budget methods make the budgeting *methodology* a first-class concept: one
`budget_setup` row per user records which method they budget with, with
method-specific fields in a JSON column and queryable shared concepts
(fixed bills, sinking funds, zero-based categories) in their own tables.
Sprint 1 shipped the three-bucket plan (fixed bills / day-to-day spending /
sinking funds) and its flow at `/app/onboarding/plan-ahead`. Sprint 2 adds
coach-level methodology settings (default + per-client override), the
zero-based method (`/app/onboarding/zero-based` + dashboard view + AI
transaction mapping), the consumer method picker, and method-carrying coach
invites.

## Invariants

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
- **Zero-based availability is a KV kill-switch**, not a feature_flags row
  (that system was removed): `flag:budget_methodology_zero_based` = `"1"` in
  `KV_CACHE` enables it; unset/anything else = disabled (fail closed).
  The flag gates NEW entry only (picker options, coach settings options,
  flow entry); existing zero-based users keep functioning if it's flipped
  off (`lib/budget-methods/availability.ts`).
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
  rows in `zero_based_categories`). Parsed tolerantly (`parseMethodData` /
  `parseZeroBasedMethodData`): missing/corrupt fields read as 0, never
  throw. `dbUpsertBudgetSetup` merges patches over the RAW stored JSON so
  one method's writes never inject the other method's zero-fields.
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
  category's month spend > its budget) → `needs_attention` (any sinking fund
  `updated_at` ≥ 30 days old, OR last transaction ≥ 14 days old or none
  ever) → `on_track`.
- **Coach surfaces are read-only on setup data, with ONE sanctioned
  exception:** the explicit method change with `forceReset` on
  `POST /api/coach/clients/[clientId]/budget-method`. It soft-resets the
  client's setup (completed_at → NULL, method_data → '{}', method
  re-pointed) while KEEPING `fixed_bills` / `sinking_funds` /
  `zero_based_categories` rows, is audit-logged
  (`coach.client.budget_method.updated`) + coach_access_logged, and emails
  the client (`sendClientSetupResetEmail`). Without forceReset a method
  change touches only the connection override — the existing setup stays in
  place and only future setup flows use the new method.
- **All setup writes are audit-logged** (Sprint 1 actions plus
  `budget_setup.method.selected`, `budget_setup.zero_based_categories.saved`,
  `zero_based.mapping.saved`, `coach.settings.methodology.updated`,
  `coach.client.budget_method.updated`).
- **Roster wire contract:** `budgetSummary` stays `.optional()`; `planAhead`
  / `zeroBased` sub-objects are present only for their own method.
- Sprint 1 invariants unchanged: setup-nudge KV rate limit (`rate_limited`),
  first-completion-only coach email (both methods' complete routes),
  day-to-day actual via `computeMonthActualsForUsers`, clean-replace screen
  saves.

## Data model (`compound-core` 0083 + 0084; `compound-sessions` 0085)

- `budget_setup`, `sinking_funds`, `fixed_bills` — Sprint 1 (0083).
- `coach_settings` (0084) — coach_id UNIQUE FK profiles,
  `default_budget_method` (CHECKed, default 'plan_ahead'),
  `allow_client_choice` (0/1, default 0). Missing row reads as defaults.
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

## Flows

**Method-aware entry.** Account-onboarding completion (`completeOnboarding`)
redirects consumers with incomplete budget setup to their resolved method's
flow, or `/app/onboarding/method` when nothing resolves. The picker page
itself redirects locked/already-chosen users straight into the right flow —
making it the universal "start/resume setup" entry that emails deep-link
(nudge + reset emails point at `/app/onboarding/method`). Each method page
redirects to the other flow if resolution disagrees.

**Method picker (`/app/onboarding/method`)** — card grid from
`BUDGET_METHOD_INFO`; unavailable methods render "Coming soon"; the coach's
default is highlighted "Your coach recommends this" when choice is allowed.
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

**Coach methodology settings (`/coach/settings/methodology`)** — radio cards
+ client-choice toggle backed by `GET/POST /api/coach/settings/methodology`
(role-gated coach/admin; POST validates the default against available
methods; audited). Linked from the settings tab strip.

**Per-client override** — the roster detail panel
(`ClientBudgetDetailPanel`) shows a "Budget method" row with an Edit form;
changing methods on a setup-complete client surfaces the redo warning and an
opt-in reset checkbox → `POST .../budget-method` (gate: real active
connection, admin bypass refused).

**Coach invites** — `createCoachInvitation` snapshots coach_settings into
the invitation; `redeemInvitation` stamps `coach_connections.budget_method`
from the snapshot when `allow_client_choice` was 0 (when 1, no override —
the picker recommends live coach settings).

**Coach roster/detail** — `buildClientBudgetSummaries` enriches zero-based
clients (per-chunk: categories + `computeZeroBasedSpendForUsers`) with
income, category count, over-budget count, largest overrun, and top-3
groups by budget (the client-card mini-bars). The detail endpoint
(`GET .../budget-setup`) gains the `zeroBased` sub-object + `methodOverride`.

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

## Mobile parity

The entire consumer + coach surface is REST-first (no Server Actions), so
mobile can consume it as-is. The mobile *screens* (method picker, zero-based
setup flow + dashboard, coach methodology settings, per-client override) are
deferred — tracked in `mobile/docs/session-handoff.md` (2026-06-11 note).
