# Financial Planning — HSA Vault + FIRE Plan

**Status:** live (shipped 2026-07-21). **Tier:** every surface in this spec is
**Compound Plus** end to end (402 `plus_required`; no free capture leg — the
tax-export precedent, NOT the receipts capture-free split).
**Migrations:** 0143 (`accounts.tax_treatment`), 0144 (`hsa_reimbursables`),
0145 (`planning_settings` + `profiles.birth_year`).
**Implementing files:** `lib/hsa/vault.ts`, `lib/mutations/hsa.ts`,
`lib/planning/{settings,limits,waterfall,whatif}.ts`, `app/api/hsa/*`,
`app/api/planning/settings`, `app/(app)/app/hsa/`, `app/(app)/app/plan/`,
`lib/pdf/templates.ts` (`renderHsaPacketHtml`).

Posture for the whole domain: **informational, never advice** (the
score-narrative rule). Projections are labeled estimates; the waterfall is the
*user's* plan, never a prescription; IRS figures carry the year + "verify at
irs.gov".

---

## Account tax buckets (`accounts.tax_treatment`, 0143)

- Values `taxable | traditional | roth | hsa | 529 | cash`; **NULL = untagged
  and is a legal steady state**. Readers MUST treat NULL as "no bucket" —
  never default to `taxable` (a wrong bucket silently mis-projects for
  years). Canonical list: `TAX_TREATMENTS` in `schemas/domain/account.ts`.
- Deliberately NOT a `subtype`: subtype is Plaid's product taxonomy and its
  CHECK requires a table rebuild (0082); tax treatment is orthogonal (a money
  market can sit inside an IRA).
- **Population:** Plaid link seeds it via `PLAID_SUBTYPE_TO_TAX`
  (`app/api/plaid/exchange/route.ts`) — unknown/liability subtypes stay NULL
  (never guess). The **repoint path only fills NULL** (`COALESCE`) so a
  re-link never clobbers a manual tag. Manual accounts: picker in
  `AccountsManager` ("Tax treatment"), wired through
  `createAccount`/`updateAccount` and the REST mirrors (`taxTreatment`,
  optional; `''` clears to NULL, omitted leaves the column untouched — the
  addressEncrypted touch rule in `dbUpdateAccount`).
- No backfill was run — pre-0143 rows stay NULL until tagged.
- Schema-drift note: like `home_value_*`, the column is NOT in core.sql's
  accounts CREATE (0082 `SELECT *` rebuild constraint) — allow-listed in
  `__tests__/db/schema-drift.test.ts`.

## HSA vault (`hsa_reimbursables`, 0144)

The shoebox strategy: qualified medical expenses paid **out of pocket** (HSA
left invested), each row a future tax-free reimbursement claim. Headline =
`SUM(amount_cents) WHERE status='unreimbursed'`.

**Invariants (enforce in review):**

- `transaction_id` is a CROSS-DB reference (ledger) — app-validated
  (`getTaggableTransaction`), no FK, nullable (manual/cash entries).
  **Only settled expenses qualify** (`amount_cents > 0 AND pending = 0`).
- `amount_cents` is the ELIGIBLE portion — may be below the transaction
  amount (half-groceries pharmacy run), **never above it** (route rejects
  400 `bad_amount`) and never ≤ 0 (CHECK).
- **One claim per transaction** (partial unique index; route pre-checks →
  409 `already_tagged`). Partial eligibility = smaller `amount_cents`,
  never a second row.
- `attachment_id` → `transaction_attachments` (same DB, real FK,
  **SET NULL on delete** — losing the receipt weakens the claim but never
  erases the expense). When provided at create it must belong to the same
  transaction (400 `bad_attachment`).
- Two statuses only: `unreimbursed | reimbursed` (flip stamps/clears
  `reimbursed_at`). Mistaken tags are DELETEd — no `excluded` graveyard.
  The underlying transaction + receipt are never touched by vault writes.
- **Household-scoped** via `sharedResourceWhere` (goals rule: any member
  reads AND edits; out-of-scope rows 404 with no existence leak). Rows
  survive Plaid disconnect / source-account deletion (the claim is against
  the IRS clock, not the bank connection); user deletion cascades via the
  profiles FK.
- **Stable codes (mobile contract, never rename):** `plus_required`,
  `already_tagged`, `bad_transaction`, `bad_amount`, `bad_attachment`.

**Surfaces:** `/app/hsa` (page + `HsaVaultSkeleton`; base tier →
`<UpgradeToPlus>`), the `HsaClaimCard` on the transaction detail page
(hidden entirely on base and for non-qualifying transactions; passes the
first attachment as evidence), and `GET /api/hsa/packet` — the evidence
PDF (Browser Rendering, `renderHsaPacketHtml`): headline totals + full
claim ledger with receipt-backed flags. Receipt IMAGES stay behind
`GET /api/attachments/[id]` — the packet indexes them, never embeds.

**Routes (REST-only, no Server-Action twin — the receipts rule):**
`GET /api/hsa/vault` (summary + claims), `POST /api/hsa/reimbursables`,
`PATCH|DELETE /api/hsa/reimbursables/[id]`, `GET /api/hsa/packet`.
All gated `isPlusTier` → 402; tripwire test
`__tests__/security/plus-gate-hsa-planning.test.ts` fails on any new
ungated route under `app/api/hsa/` or `app/api/planning/`.

Analytics: `hsa_expense_tagged` (value = cents; metadata.source
manual|transaction), `hsa_expense_reimbursed`, `hsa_expense_deleted`,
`hsa_packet_exported`. Audit actions: `hsa.reimbursable_created/updated/
deleted`, `hsa.packet_exported` (resource `hsa_reimbursable`).

## FIRE plan (`planning_settings` + `profiles.birth_year`, 0145)

`/app/plan` promotes the existing Freedom engine (`lib/freedom.ts` — NOT
duplicated; the page consumes `getFreedomSnapshot`) into a first-class Plus
surface: FI date vs the user's own target + age, the contribution waterfall,
and the C-lite what-if levers.

**Settings invariants:**

- One row per household, **goals shared-resource rule** (any member edits;
  reads via `sharedResourceWhere`; a member edit UPDATEs the existing row —
  never a twin insert; UNIQUE(user_id) backstops).
- `fire_target_cents` NULL = derived (annual spend × 25 via SWR). **Never
  write the derived value back** (the income-overlay rule).
- `profiles.birth_year` — year ONLY (privacy-light), NOT a KV-profile-cache
  column (writes need no `invalidateProfileCache`). Written only for the
  CALLER's own profile (`setBirthYear`), never a partner's.
- Bounds are CHECK-enforced (return 0–15%, SWR 2–6%, ages 25–100).

**Waterfall invariants (the honesty rules):**

- The order is the USER'S — `DEFAULT_WATERFALL` (match → HSA → Roth IRA →
  401k → taxable) is a suggested TEMPLATE the user accepts/reorders/disables.
  The app never prescribes it (client copy stays informational).
- `manualYtdCents` ALWAYS beats a derived estimate. Estimates exist ONLY
  where the profile pretax columns give a real payroll signal (401k / match
  / HSA), and are labeled `source: "estimated"`. Backdoor-Roth and taxable
  contributions are undetectable — never estimated (`ytdSource: null`).
- IRS limits come from `CONTRIBUTION_LIMITS` (`lib/planning/limits.ts`) —
  hand-maintained per year. **The January guard test**
  (`__tests__/lib/planning/limits.test.ts`) fails the suite each new year
  until the row is added; an absent year renders "limits unavailable",
  NEVER a silent prior-year fallback. Limits are PER PERSON (UI says so);
  catch-up amounts (50+/55+) are FOOTNOTES from household birth years,
  never silently added to targets.
- Config is versioned JSON (`waterfall_json`, `schemaVersion: 1`,
  zod-validated on read with a DEFAULT_WATERFALL fallback) — the
  `method_data` precedent; nothing queries into it.

**What-if (C-lite) invariants:**

- Exactly three levers (retire-age, return-rate 3/5/7%, big purchase),
  recomputed CLIENT-SIDE via the pure `simulateTrajectory`
  (`lib/planning/whatif.ts` — month-stepped so events land honestly; no
  server round-trip, no AI). Labeled "Estimates, not advice."
- **This panel is the Phase-C go/no-go instrument:** `plan_whatif_used`
  (client-emitted via `POST /api/analytics/event`, metadata.lever) plus
  `plan_viewed` decide whether the full scenario engine gets built. Don't
  remove the events without replacing the metric.
- Deliberately NOT built (Phase C, gated on usage): saved scenarios,
  scenario comparison, Monte Carlo, tax-aware drawdown ordering, RMDs.

**Routes:** `GET|PUT /api/planning/settings` (REST-only, Plus-gated,
patch semantics; `birthYear` rides the PUT but writes profiles).
Analytics: `plan_viewed` (server, page load), `plan_settings_updated`,
`plan_whatif_used` (client-allowlisted).

## Mobile parity

The REST surface is mobile-complete by construction (REST-only routes,
camelCase wire shapes in `schemas/api/responses.ts`:
`hsaVaultResponseSchema`, `planningSettingsResponseSchema`).

- **HSA vault: mobile SHIPPED (2026-07-21)** — vault screen
  (`mobile/app/(app)/hsa.tsx`, Settings → Money, `planTier` gate →
  `PlusUpsellCard`), transaction-detail tag action (same gating as web's
  HsaClaimCard: Plus AND settled expense; first attachment rides as
  evidence), account tax-treatment picker, stable-code strings in
  `mobile/lib/errors/messages.ts`. Analytics for vault actions are
  SERVER-emitted by the REST routes — mobile adds no client events
  (double-count hazard). PDF packet: web-only by design (authenticated
  binary, the tax-zip precedent).
- **FIRE plan screen: the one remaining deferral** — the what-if panel is
  the Phase-C go/no-go instrument; the mobile screen gets built ONCE after
  that decision (read-only summary first, via a to-be-added
  `/api/planning/summary`; lift `simulateTrajectory` into
  `packages/shared`). Pickup notes: `mobile/docs/session-handoff.md`
  (2026-07-21).
- New wire fields mobile later reads must be `.optional()` (standing rule);
  `accounts.taxTreatment` on GET follows it.

## Cross-references

- Plus gating + the feature list: [subscriptions-and-billing.md](subscriptions-and-billing.md) §Plus-gated features.
- Receipts/attachments the vault builds on: [transactions-and-categorization.md](transactions-and-categorization.md) §Receipt attachments.
- Tables/DBs: [database-and-migrations.md](database-and-migrations.md).
- REST mirror policy: [mobile-and-api.md](mobile-and-api.md) §mirror map (REST-only entries).
