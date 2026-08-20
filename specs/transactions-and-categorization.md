# Transactions & Categorization

## Purpose

Transactions are the core data of the app: synced from Plaid (or created
manually), categorized (manually, by rule, or by AI), splittable, and the basis
for budgets, savings rate, cash flow, and analytics. Categories carry two
orthogonal axes — `kind` (cash-flow) and `flow_role` (reporting) — that must not
be confused.

## Invariants

- **`kind` is the cash-flow axis; `flow_role` is an orthogonal reporting tag.**
  - `category.kind` ∈ `expense | income | transfer | reward | interest`. Every
    savings-rate / safe-to-spend / cash-flow aggregate keys off `kind` via
    `transferExclusionClause`.
  - `category.flow_role` ∈ `saving | investing | debt_paydown | null` is a
    reporting tag that **no aggregate reads**.
  - A category that moves money toward saving/investing MUST be `kind='transfer'`
    AND may carry a `flow_role`. Setting `flow_role` without `kind='transfer'`
    makes savings-rate double-count it as spending — this was the migration-0060
    bug. (Fixed by 0060; `flow_role` added by 0061.)
- **Aggregates exclude only `kind='transfer'`.** Transfer-like categories seeded
  as `expense` silently inflate spending. New transfer categories MUST be
  `kind='transfer'`.
- **"Money saved" is DIRECTION-AWARE, not just a positive leg (2026-08-18).**
  Both surfaces that sum wealth-building money — the savings-rate breakdown
  (`resolveGrossSavings`) and the dashboard rollup (`getWealthBuildingTotals`) —
  go through the single shared helper `sumEarmarkedContributions`
  ([lib/savings/earmarked.ts](../lib/savings/earmarked.ts)). Never re-implement
  the aggregation at a call site; the two surfaces are contractually forbidden
  from drifting.
  - Counting only positive legs (`amount_cents > 0`) is REQUIRED but NOT
    SUFFICIENT. It exists so a fully-connected transfer whose both legs carry
    the saving category can't net itself to $0. But positive means "money left
    SOME account" — it is account-agnostic, so a **withdrawal out of a linked
    savings/investment account is also positive**, and tagging it with the same
    saving category credits it as saving. Found in production 2026-08-18: $5,500
    withdrawn read as $5,500 saved, inflating a household's gross rate 21% → 28%.
  - The **destination** decides, never the source. A leg out of a wealth account
    counts only when its counterpart lands in another wealth account (savings →
    brokerage is real investing). Destination resolves from a `confirmed`
    `transfer_pairs` row, else an opposing leg (exact negative amount, ±3 days,
    different account); pairing only began 2026-05-26, so the fallback is what
    covers historical rows. No counterpart found → counted (fails to the prior
    behaviour, never to silently zeroing a real transfer).
  - **Do NOT "fix" this by excluding savings/investment accounts.** That was
    tried and reverted — it deletes real funding legs that merely ORIGINATE in a
    wealth account. Guard: `__tests__/lib/savings/rate-earmarked-outflow.test.ts`
    pins all three bugs (netting, the withdrawal over-credit, and this wrong fix).
  - Withdrawals are DROPPED, not NETTED. This measures money moved toward
    savings, not the change in savings balances.
- **Income deposited straight into a wealth account counts as saved (2026-08-18).**
  A paycheck direct-deposit split into a linked savings account is income (it
  belongs in the rate's denominator) AND saved (numerator), but it carries an
  income category and a negative amount, so the transfer-shaped aggregation
  can't see it at all. `sumEarmarkedContributions({ includeIncomeDeposits })`
  credits it, bucketed by the destination account (investment → investing, else
  saving). No double-count with the cash surplus: callers already subtract the
  earmarked total from surplus before crediting. A `kind='transfer'` category on
  such an INFLOW is a data defect — it removes the money from income AND fails
  the `amount_cents > 0` earmarked filter, so the dollars vanish from both sides.
- **Pre-tax savings are added to the dashboard card PRORATED (2026-08-20).**
  401(k)/employer-match/HSA are declared MONTHLY on the profile
  ([lib/savings/pretax.ts](../lib/savings/pretax.ts)) and never appear as
  transactions, so `getWealthBuildingTotals` structurally cannot see them — a
  household saving purely through payroll deferral read as $0 on the
  "Toward Your Future" card. They are folded in via
  `proratePretaxForWindow` ([lib/wealth-building.ts](../lib/wealth-building.ts)),
  which scales the monthly figures onto the card's month-to-date window before
  adding. **Never add them raw**: the transfer sums are month-to-date, so a raw
  add overstates the total every day but the last of the month — the same
  numerator/denominator basis mismatch `savingsRateBasis` exists to prevent.
  Same convention as the weekly health score's `prorateMonthlyCents` (never
  /4-weekly), so the card and the score agree about one household. The current
  day counts as elapsed (day 1 → 1/31, not 0/31) so a pre-tax-only saver's card
  doesn't vanish at the month roll. **Employer match is a separate field**
  (`matchCents` vs `ownCents`) and a separate UI row — it counts toward the
  future and toward the savings rate, but must never be merged into a figure the
  user reads as their own saving. On REST, `totalCents` stays TRANSFERS-ONLY
  (an older mobile build reads it as the headline and auto-hides on `<= 0`);
  `pretaxOwnCents`/`pretaxMatchCents`/`combinedCents` are optional additions.
  Guard: `__tests__/lib/wealth-building-pretax.test.ts`.
- **A rejected transfer pair must stay rejected.** The heuristic pairing pass
  (`findHeuristicPairs`, run every Plaid sync + daily cron via `runPairingForUser`)
  excludes legs already in a `confirmed`/`suggested` pair, but a `rejected` pair's
  legs are otherwise free to re-match. So after `matchPairs` it MUST drop any
  candidate whose two legs (orientation-independent) already sit in a `rejected`
  `transfer_pairs` row — otherwise "Not a transfer" never sticks and the same false
  pair re-appears every sync (the 2026-06-10 repeating-suggestion bug). Suppression
  is per-pair, not per-leg: a leg rejected against one counterparty may still pair
  with a different one.
- **Transfer-pairing mutations bust the dashboard-aggregate cache themselves
  (2026-07-01, TXN-1).** `confirmPair`/`unlinkPair`/`markAsTransferManual`
  (`lib/transfers/pairing.ts`) each call `invalidateRecurringCaches(userId,
  env)` internally — moving a transaction into/out of the transfer-exclusion
  set changes cash-flow, so the caller (Server Action or REST mirror) MUST NOT
  have to remember to bust it separately. `rejectPair` is the one exception:
  it only writes `transfer_pairs` (never touches a transaction's
  `category_id`), so no bust is needed there.
- **Category cache invalidation is mandatory.** After any create/update/delete/
  archive of a category, call `invalidateCategoriesForUser(userId, env)`
  (KV `categories:<userId>:v4`). Active contract in CLAUDE.md.
- **Archived categories RESOLVE, but are never OFFERED (2026-06-12).** Archiving
  is the non-destructive retire path: historical transactions keep their
  `category_id`, so id→name/icon resolution MUST keep working — the categories
  cache (v4) includes archived rows, `getCategoriesForScope` returns the full
  un-deduped household union for lookup maps, and the transaction row pins the
  current archived category in its select as "(archived)". Surfaces that OFFER
  categories filter to active: web pickers via `pickerCategories()` /
  `getActiveCategoriesForScope()`, mobile via `!c.archivedAt`, and the
  NEW-transaction assignment paths (Plaid sync AI candidates, recurring-stream
  PFC auto-categorization, default-rule re-seed) query
  `WHERE is_archived = 0`. Building an id-lookup from an active-only list is
  the bug that rendered every archived-category transaction "Uncategorized"
  (2026-06-12 incident). Archive/unarchive is audited (`settings.update`,
  `op: archive|unarchive`) from BOTH the web action and the REST mirror.
- **Transaction writes bust the dashboard-aggregate cache.** The dashboard's
  6-month cash-flow trend + prior-3-month category spend + current-month
  online-vs-in-store spend split (`getDashboardChannelAgg`, migration 0140's
  `payment_channel` column — the mobile equivalent computes it inline in
  `GET /api/mobile/dashboard` rather than via this cache) are KV-cached
  (`lib/dashboard-agg-cache.ts`, household-scoped, month-keyed, 6h TTL). Any
  add/edit/delete/recategorize/split — and any Plaid sync that lands new/changed
  rows — MUST call `invalidateRecurringCaches(userId, env)`, which now busts the
  recurring caches (`recurring`/`bills`/`income` + the transactions page's
  `recurring-badges` merchant set, `getRecurringMerchantBadges` in
  `lib/recurring.ts`) AND these dashboard aggregates in one call. Web Server
  Actions bust eagerly; the mobile `/api/*` mutation path relies on the TTL.
  Active contract in CLAUDE.md.
- **One-offs are excluded from budget judgment, kept in charts (2026-06-12).**
  The user-marked one-off flag (`excluded_from_rate`, migration 0067) is honored
  by every budget-JUDGMENT surface via `budgetSpendExclusionClause`
  (`lib/categories/system.ts`): all six method spend aggregations
  (`compute*SpendForUsers`, envelope `netSpendByMonthEnvelope`,
  `MonthActuals`, PYF month activity), the classic
  budget page + GET `/api/budget` (`lib/budget/envelopes.ts`), threshold alerts,
  the wins detector, and the AI summary spend lines. Split shares of a one-off
  parent are dropped too (`loadSplitsInRange(..., { excludeOneOffs: true })`,
  budget page only). Spending charts, analytics, cash-flow aggregates, and
  income math still COUNT one-offs — only target-vs-actual surfaces ignore
  them; the savings rate / FI base keep their own `excluded_from_rate = 0`
  filter. The flag is expense-only — income can never be marked a one-off, now
  enforced server-side on EVERY write path (2026-07-08): the bulk helper
  `dbBulkSetExcludedFromRate` AND both single-row writers — the
  `setTransactionExcludedFromRate` Server Action and `PATCH
  /api/transactions/[id]` — guard the column with `excluded_from_rate = CASE
  WHEN amount_cents > 0 THEN ? ELSE excluded_from_rate END` (a per-COLUMN guard,
  not a WHERE filter, so an in-scope income row still bumps `updated_at` and so
  doesn't fall into the 0-changes branch and misfire the cross-household anomaly
  signal on the caller's own row). Previously only the bulk helper enforced it;
  the two single-row paths were unguarded. Flipping the flag
  on a PAST month's transaction does not recompute materialized envelope
  `carry_in` snapshots or persisted budget `rollover_cents` — surfaced, never
  auto-healed. **Envelope exception — "explicit mapping wins" (2026-06-16):**
  the envelope method's helpers (`computeEnvelopeSpendForUsers` +
  `netSpendByMonthEnvelope`) apply the transfer/one-off exclusion ONLY to the
  UNmapped review queue; a transaction the user EXPLICITLY mapped to an
  envelope counts regardless of `kind` or the one-off flag, so saving/
  investing envelopes (mapped transfers) show their spend instead of reading
  $0. (Detail: [budget-methods.md](budget-methods.md) §Envelope.)
- **Every transaction query filters by `user_id`** (D1 has no RLS) and uses a
  `LIMIT`. No `SELECT *`; cursor pagination, not OFFSET. See
  [database-and-migrations.md](database-and-migrations.md).
- **Manual rows are protected from Plaid deletes.** Transaction delete paths carry
  `is_manual=1` in the WHERE clause so Plaid-sourced rows can't be deleted via the
  manual path.
- **Splits: the parent amount lives in core; the ledger parent is nulled.** Splits
  are stored in `compound-core`; the ledger parent row is zeroed/nulled so totals
  don't double-count. The transactions page loads + attaches `splits[]` for the
  row's badge / breakdown / un-split UI.
- **Split legs MUST sum to the parent's absolute amount (2026-07-01, TXN-5).**
  `splitTransaction` (`app/(app)/_actions/transactions.ts`) rejects when
  `Σ|split.amount_cents| !== abs(parent.amount_cents)` with stable code
  `splits_sum_mismatch` — never rename (reserved for a future REST mirror; none
  exists yet). Without this check, aggregations that count split legs in place
  of the nulled parent could silently invent or vanish money from a client bug
  or crafted call that saved unbalanced legs.
- **Income is stored as negative cents** in the manual-create path (`POST
  /api/transactions`), matching the sign convention the aggregates expect.

## Data model

- `transactions` (compound-ledger) — hot rows, 24-month window. Has FTS5 for
  search (triggers cascade on delete/archive). `plaid_transaction_id` (partial
  index where not null), `is_manual`, merchant logo (0015), `excluded_from_rate`
  (0067), entity id (0041), category fields.
- Transaction splits — stored in `compound-core` (parent nulled in ledger).
- `transaction_links` (0057) / `transaction-links` API — link related txns.
- `transaction_monthly_summary` (compound-ledger) — permanent per-`(user, month,
  category_key)` aggregates for >24-month analytics.
- `categories` — user/household categories; `kind` (0003), `flow_role` (0061),
  `source` (0043), household scoping (0051). Tax-line mapping
  (`categories/[id]/tax-line`).
- `category_rules` — auto-categorization rules; household + normalization (0013),
  amount bound (0019), collapse amount rules (0045), entity id (0039).
- `dismissed_default_rules` (0075) — tombstones for deleted default rules.

## Flows

### Auto-categorization
- On Plaid sync (queue consumer), uncategorized transactions are categorized by
  `llama-3.2-3b-instruct` (Workers AI). See [ai-features.md](ai-features.md).
- **The AI pass is skipped for redelivered rows that already have a category
  (2026-07-16 cost fix).** `upsertTransactions` (`lib/plaid/sync.ts`) never
  overwrites a set `category_id` on resync (`ON CONFLICT` COALESCE), so
  re-running the Workers AI call on a Plaid redelivery of an
  already-categorized row (pending→posted, merchant refinement, amount
  finalization) produced a result that was silently discarded — burning a
  model call on every redelivery for no effect. A row that exists but is
  still uncategorized still reaches AI (the COALESCE backfills it); a
  brand-new row is unaffected. Detail + the pure skip-decision helpers:
  [plaid-integration.md](plaid-integration.md) §Sync.
- Deterministic `category_rules` (merchant/amount-bound) apply first/alongside;
  AI is the fallback. Rules are managed at `/app/settings/rules` (web) and the
  mobile rules screen via the `/api/category-rules` REST mirror (GET list +
  conflict analysis, POST, DELETE, POST `/apply`).
- **Precedence is `system → rule → PFC → AI`, with ONE gated exception
  (2026-08-18).** `detectSystemCategory` runs first and its matches are removed
  from the rule pass (`afterSystem` / `afterSystemRound2`), so a user rule was
  never even *evaluated* for a row Plaid tagged `TRANSFER_IN`/`TRANSFER_OUT`.
  A "Fidelity → Investment Transfer" rule was therefore ignored whenever Plaid
  supplied the PFC and honoured whenever it didn't — the same merchant landing
  in a different category depending on invisible Plaid metadata. Found in prod
  2026-08-18; it is why one household's SoFi/Fidelity transfers had to be
  repaired by hand before their earmarked savings sum was right.
  - A user rule may now override a system hit **only when the rule's target
    category is also `kind='transfer'`** (`canRuleOverrideSystemCategory`,
    `lib/plaid/sync.ts`). The user refines the generic "Account transfer" into
    their own Savings/Investment Transfer; since both are transfers, every
    cash-flow aggregate behaves identically.
  - **Do NOT widen this to arbitrary categories.** The detector's precedence
    guarantees a detected transfer gets a `kind='transfer'` category and is
    excluded from spending; a rule pointing a `TRANSFER_OUT` row at a spending
    category would make real transfers count as spending (the migration-0060
    class of bug). An unresolvable rule target (renamed/archived category)
    fails CLOSED for the same reason.
  - An overridden row is handed to the normal rule path (dropped from
    `systemHits`, added to `ruleHits`), so `category_source` reads `'rule'` not
    `'system'`, and the Vectorize embedding gets the refined category instead
    of the `"Other"` fallback. These rows still skip the Enrich lookup + AI pass
    (cost), so rule matching uses raw-payload entity ids + the pattern passes.
  - Guard: `__tests__/lib/plaid/system-rule-override.test.ts`.
- Rule create/delete SQL + validation are shared in
  `lib/mutations/category-rules.ts`; the "apply to uncategorized" engine is
  `lib/categories/apply-rules.ts` — Server Action and REST mirror both call it,
  and it uses the SAME `matchRule` logic as Plaid sync (a previous divergent
  fork made "Apply rules" disagree with sync — don't re-fork it). The
  uncategorized scan is bounded (`ORDER BY date DESC LIMIT 2000`) so a large
  backlog can't blow the request budget.
- **CSV/OFX import now uses the canonical rule matcher too (2026-07-01,
  TXN-4).** `importTransactions` (`app/(app)/_actions/transactions.ts`) calls
  `loadRulesForScope` + `matchRule` (`lib/categories/match-rule.ts`) — the same
  helper Plaid sync and "Apply rules" use — instead of a hand-rolled inline
  matcher. This closes a divergent fork that read raw `pattern`/`match_type`
  scoped to `user_id` only, ignoring `pattern_normalized`, `amount_cents`
  binding, entity keys, pass-through gating, and household-scoped rules (an
  amount-bound rule could blanket every imported row from that merchant
  regardless of amount). All three surfaces — Plaid sync, "Apply rules", and
  import — must stay on this one matcher; never re-fork it again.
- **Entity ids are sourced payload-first (2026-07-22).** The base
  `/transactions/sync` payload carries free entity ids (top-level
  `merchant_entity_id` + `counterparties[].entity_id`); `payloadEntityIds`
  (`lib/plaid/sync.ts`) extracts them mirroring Enrich's column semantics,
  and every sync consumer (rule matching, the AI flip-flop guard, the
  transactions INSERT, goal/debt links) reads Enrich-cache-first with the
  payload ids as fallback — so entity-keyed rules match on the FIRST sighting
  of a merchant, before Enrich has run. The payload's counterparty slot is
  filled only from a `type==='merchant'` party; for payment-app/marketplace-
  only payloads it stays NULL — resolving a pass-through's real recipient
  (Venmo → Daycare) remains Enrich's job, and a payment app's own entity id
  there would poison recipient-keyed rules. Pinned by
  `__tests__/lib/plaid/payload-entity-ids.test.ts`.
- The categorize-time auto-learn ("make this a rule": entity-keyed vs legacy
  pattern-keyed rule upsert + household back-apply, payment-network amount
  binding) is shared in `lib/mutations/category-rule-learn.ts` (2026-06-12) —
  the `updateTransactionCategory` Server Action (`applyToAll`) and
  `PATCH /api/transactions/[id]` (`createRule: true`) both call it.
  Best-effort by contract: a rule-write failure never fails the category
  change itself.

### Default category rules (re-seed behavior)
- The default-rule seed runs on **every login**, not just first login. Without a
  tombstone, a deleted default rule re-appears on next login. Migration 0075
  (`dismissed_default_rules`) records dismissals so deleted defaults stay deleted.
  Seed logic: `lib/onboarding/default-category-rules.ts`.

### Manual transactions
- `POST /api/transactions` (income → negative cents); `PATCH /api/transactions/[id]`
  (category/note); `DELETE` (manual-only); `POST /api/transactions/bulk`
  (`op: categorize|delete`). All mirror Server Actions in `app/(app)/_actions/transactions.ts`
  (re-exported via the `app/(app)/actions.ts` barrel).
- **Manual create + CSV/OFX import validate `account_id`/`category_id` against
  the household scope (2026-07-01).** Both the web action(s) in
  `app/(app)/_actions/transactions.ts` and the REST create mirror
  (`POST /api/transactions`) return stable codes `account_not_found` /
  `category_not_found` (400) when the supplied id doesn't resolve within the
  caller's household scope — rather than inserting a phantom row referencing
  an id that isn't really the user's. (No cross-user data leak either way,
  since every aggregate still filters by `user_id`/household scope — this is
  about preventing orphaned/mismatched rows, not authz.)
- **Assigning a category stamps `category_source='user'` + `ai_confidence='high'`,
  on EVERY path.** This holds for the Server Action, the single-transaction
  `PATCH /api/transactions/[id]`, and the `POST /api/transactions/bulk` mirror —
  all set both columns when a real (non-null) category is assigned (the bulk +
  Server-Action paths via the shared `dbBulkCategorize` helper; the single PATCH
  via an inline `CASE WHEN ? IS NOT NULL` matching it). Without the stamp a later
  AI sync treats the row as un-confirmed and silently re-categorizes it — the
  exact bug both REST mirrors had (PATCH set only `category_id`; bulk set only
  `ai_confidence`). Clearing a category to null leaves both columns untouched.
  The bulk categorize + exclude mirrors are now **household-scoped** (either
  member may bulk-edit the other's rows — see the household-sharing invariant
  below); only the bulk **delete** op stays owner-scoped (`user_id`,
  `is_manual = 1`).
- **Household-shared transactions: reads union, METADATA edits shared, delete
  owner-only — on BOTH platforms (2026-06-28).** The list + single-txn reads
  expand to `user_id IN (<all household members>)` (`getHouseholdReadScope` +
  `householdScopeSql`) so the list reconciles with the shared budget; solo users
  collapse to a single id. A SIBLING member's row carries the optional wire
  field `transactionSchema.owner` (`{id,name,avatarUrl}`, non-null only for a
  non-caller row) → a "Shared from X" attribution avatar chip (web row chip +
  mobile `OwnerChip`). **Category, note, split, and one-off
  (`excluded_from_rate`) are shared budget metadata: any member may edit them on
  any member's row** — every single-row + bulk categorize/exclude write scopes
  its UPDATE to the household (not the caller), and split rows + the nulled
  parent re-key to the txn OWNER's `user_id` (who the row belongs to), not the
  editor. **Delete (single + bulk) and manual-row creation stay owner-only**
  (`user_id = caller`, `is_manual = 1`); the clients hide the delete affordance
  on a sibling's row. A truly cross-household write matches 0 rows → 404 +
  `detectUnauthorizedAccess`. Edits are audited under the actor (caller).

### Search
- Text search via FTS5; **semantic** search via `bge-base-en-v1.5` + Vectorize
  (user-isolated filter mandatory — see [ai-features.md](ai-features.md)).

### Transaction detail (2026-07-15)
- One transaction's full story lives at **`/app/transactions/[id]`** (web) and
  the mobile detail screen, both fed by the SAME shared read —
  `getTransactionDetail` in [lib/transactions/detail.ts](../lib/transactions/detail.ts)
  — which also backs `GET /api/transactions/[id]`
  (`transactionDetailResponseSchema`). The two clients can't drift because
  there is exactly one assembly point.
- Beyond the list-row fields it exposes: the RAW bank descriptor (`name`) next
  to the cleaned merchant name; **how the category was decided**
  (`category_source` + `ai_confidence` — "Set by you" / rule / AI-with-
  confidence / bank-suggested); account name+mask+institution; the split
  breakdown; **transfer-pair membership** with a link to the counterpart leg
  (confirmed beats suggested; rejected never shows); recurring status; and a
  **12-month same-merchant history** (count, spend total, recent rows —
  household-scoped, keyed on the indexed `merchant_entity_id` when present,
  normalized-name fallback; omitted when the merchant is unidentifiable or
  this is its only row).
- **Recurring is tier-split:** the heuristic badge (`isRecurring`, same set as
  the list) is all-tiers; the stored Plaid stream card (`recurringStream` —
  frequency / average / next expected date) is **Plus-gated server-side**
  (`resolvePlanTier`), mirroring the bills read path so a downgrade's stale
  streams never surface as authoritative dates.
- **Every enrichment is best-effort and additive-optional** on the wire: a
  section lookup failure logs and omits the section (never fails the read),
  and an older mobile build parses fine and renders less. Internal identifiers
  (`merchant_entity_id`, `counterparty_entity_id`, `plaid_transaction_id`)
  are never exposed.
- Household rules match the list: read + metadata edits household-wide, delete
  owner-only (own manual rows). Row lookups outside the household 404
  indistinguishably from missing rows.
- Entry points: smart-search result rows, the transactions-list expanded panel
  ("View full details"), merchant-history rows, and transfer counterpart links
  all navigate here — it is the stable deep-link target for a single
  transaction.
- **Round 2 (2026-07-15b):** merchant history carries per-month spend buckets
  (`merchantHistory.monthly`, activity-months only, clients zero-fill — the
  mini bar chart + "~$X per active month"); the web page shows the same
  budget-impact line mobile always had ("used N% of your <category> budget
  for <month>" — envelope = `amount_cents + rollover_cents` for the TXN's
  month, `sharedResourceWhere` scope, suppressed for income/one-offs/splits);
  splits are editable in place on the web detail page (same
  `splitTransaction`/`unsplitTransaction` actions as the list row); recurring
  cards cross-link to `/app/subscriptions` (expenses only).
- **Round 3 (2026-07-21, migration 0140) — location + payment channel +
  marketplace disambiguation.** `location` (`city`/`region`/`country`/`lat`/
  `lon`, null when Plaid didn't return one) and `paymentChannel` (`in store`/
  `online`/`other`) are additive-optional detail fields, both detail-only —
  list rows are unchanged. `counterparties` (capped at 3, parsed from the
  `enrichment_data` JSON blob) drives a small "via X" caption under the
  merchant name when a `type==='marketplace'` **or `type==='payment_app'`
  (2026-07-22)** party differs from the displayed merchant (e.g. "via
  DoorDash" when the actual merchant is Burger King, "via PayPal" for a
  pass-through charge) — mirrors the existing "Appears on your bank statement
  as…" caption pattern on both clients, not a new card. `paymentChannel` also
  renders per-transaction (2026-07-22): an "Online purchase" / "In-store
  purchase" caption in the same stack on both clients (`other`/null renders
  nothing — absence of signal, not a third kind), the per-transaction
  complement to the dashboard's aggregate online-vs-in-store split. This is
  purely a DISPLAY concern: `merchant_entity_id`/`counterparty_entity_id`
  still own rule-keying. The blob's shape is pinned by the shared
  `EnrichmentBlob` type ([lib/plaid/enrichment-blob.ts](../lib/plaid/enrichment-blob.ts),
  2026-07-22) — writer (`buildEnrichmentData`) and reader
  (`parseEnrichmentBlob`) import one interface, round-trip-tested in
  `__tests__/lib/plaid/enrichment-data.test.ts`; never re-declare the shape
  at a call site.
- **Round 4 (2026-07-21, same migration) — address/store number + website.**
  `location.address`/`storeNumber` and a top-level `website` field are parsed
  out of the SAME `enrichment_data` blob (via `parseEnrichmentBlob`, shared
  by all three blob-derived fields so the JSON is only parsed once per detail
  read) rather than getting their own columns — display-only, matching the
  "queryable fields get columns, the rest lives in the blob" rule. Drives a
  "📍 city/address" caption (mirroring the marketplace caption's placement)
  and a "Visit website →" link on both clients. All absent (not error) on a
  pre-migration row or one Plaid didn't enrich this far.

### Receipt attachments (2026-07-15, migration 0137)
- A transaction holds up to **3** receipt/photo/PDF attachments (**5 MB**
  each). Metadata in DB_CORE `transaction_attachments`; bytes ONLY in the
  private bucket (`requirePrivateR2`) under
  `receipts/<uploaderId>/<transactionId>/<attachmentId>.<ext>` — never the
  public bucket, never a public URL. Shared layer:
  [lib/transactions/attachments.ts](../lib/transactions/attachments.ts);
  design/decisions: [docs/receipts-attachments-plan.md](../docs/receipts-attachments-plan.md).
- **Type allowlist by magic bytes** (JPEG/PNG/WebP/PDF — never the client
  header); images are re-encoded to webp via the IMAGES binding (strips
  EXIF/GPS + active content), PDFs stored as sniffed. SVG is rejected by
  construction.
- Surface: `POST /api/transactions/[id]/attachments` (multipart `file`;
  household-scoped like other txn metadata; stable codes `attachment_limit`
  409 / `attachment_too_large` 413), `GET /api/attachments/[id]` (streams
  after a household check — the ONLY read path; `nosniff`, private cache),
  `DELETE /api/attachments/[id]` (uploader or txn owner). Web + mobile call
  the REST routes directly — deliberately no Server-Action twin (uploads).
  Detail payload carries additive-optional `attachments`.
- **Lifecycle:** deleting a manual transaction purges its attachments
  (`purgeAttachmentsForTransaction`, best-effort, both delete paths);
  account deletion sweeps the `receipts/<userId>/` prefix
  (lib/lifecycle/deletion.ts) and rows cascade off profiles. Keys are
  UPLOADER-prefixed, so a member's uploads onto a sibling's rows are erased
  with the uploader's account (and become unreadable to the sibling then —
  accepted v1 semantics). Audited as `attachment.add`/`attachment.delete`.
- **Receipt intelligence (0138):** one extraction pass per uploaded receipt.
  **Plus-gated (2026-07-15):** capture is free on every tier; the AI pass is
  Compound Plus — non-Plus uploads insert with a NULL extraction status (=
  never scanned) and skip dispatch, the re-scan route 402s `plus_required`,
  and an upgrade makes old uploads scannable with no backfill
  ([subscriptions-and-billing.md](subscriptions-and-billing.md) §Plus-gated features).
  Execution is QUEUED, never `waitUntil`: the upload/re-scan route marks the
  row `pending` and POSTs the consumer's `/__run-receipt-extract`
  (x-jobs-secret), which enqueues a `receipt_extract` fanout message — the
  full ladder (PDF text + raster + vision, up to ~75s) outlives a
  post-response `waitUntil` window and was killed silently, stranding rows
  `pending` (2026-07-15). The fanout handler never retries a receipt
  message (the runner writes a terminal status internally; the UI re-scan
  button is the retry path). Images go through the vision ladder —
  **Llama 4 accepts images ONLY via the multimodal `messages`
  content-parts format** (a top-level `image` field is silently ignored
  and Scout hallucinates the prompt's own example values — the 2026-07-15
  "Walmart $12.34" bug); the legacy `{prompt, image}` shape is only for
  the 3.2-vision fallback. **Digital PDFs (2026-07-15b) extract their
  TEXT layer (`unpdf`, layout-aware lines, consumer-only module
  `src/workers/pdf-text.ts`) and run the text ladder under a 30s
  sub-budget** (reserving the deadline for the fallback); PDFs whose text
  pass fails arithmetic or has no text layer fall back to
  **raster→vision** (Browser Rendering screenshots a pdf.js render of
  page 1). Each pass stores a zod-clamped extraction
  (merchant/date/total/line items with category guesses against the
  ACTIVE picker list) on the attachment row; status
  `pending|done|failed|skipped_opt_out|unsupported` (NULL = pre-0138 →
  re-scannable). Suggestions are DERIVED at read time by
  `computeReceiptSuggestions` (pure, unit-tested): **split suggestion**
  (unsplit expense, ≥2 category groups, item total within 30% of the
  charge; rows scaled pro-rata onto the FULL charge — tax/tip distributed —
  and pinned to sum EXACTLY to |amount|, the shape `splitTransaction`
  demands), **category suggestion** (≥80% item-value dominance by a real
  category ≠ current), and **total verify** (±max($1, 2%)). NEVER
  auto-applied — user taps only; mobile shows the split suggestion
  read-only (split editing stays web-only). Model ladder, budget + opt-out
  rules: [ai-features.md](ai-features.md) §Receipt-extraction. Manual
  re-scan: `POST /api/attachments/[id]/extract` (images only, 10/hr/user,
  stable code `extract_unsupported`).
- **Item tags are user-correctable (2026-07-16):** each line item's category
  chip is editable on both clients — web renders it as a select over the
  household picker list, mobile taps into a `CategoryPickerSheet` (with a
  "No category" clear row). `PATCH /api/attachments/[id]/item-category`
  `{index, categoryId|null}` writes the chosen category's NAME back into the
  stored extraction via `setStoredItemCategory` (pure, unit-tested) — the
  same representation the model emits, so read-time resolution stays one code
  path — and returns the refreshed wire attachment with the suggestion bundle
  RECOMPUTED from the corrected tags (a correction can create or dissolve a
  split/category suggestion live). `index` on wire items addresses the STORED
  extraction array (zero-amount noise is filtered from the wire, so wire
  position ≠ stored position); it's `.optional()` — clients degrade to a
  read-only chip when absent. Receipt metadata ONLY — never writes the
  transaction; nothing downstream learns from it (no merchant/category
  rules). NOT Plus-gated (no model call; a downgraded user may tidy an
  extraction they already have). Only ACTIVE picker categories are
  assignable (stable codes `bad_category`, `bad_item_index`, `no_extraction`);
  a re-scan overwrites corrections (explicit start-over). Items never
  explode into child transactions — one bank charge stays one ledger row;
  the category-level split IS the breakdown (industry-standard shape).
- **Receipt item search + list peek (2026-07-16):** the transactions-list
  `q` search (web page + `GET /api/transactions`, so mobile inherits) ALSO
  matches receipt LINE-ITEM names — `searchReceiptItems`
  ([lib/transactions/receipt-item-search.ts](../lib/transactions/receipt-item-search.ts))
  prefilters DB_CORE with LIKE, verifies in JS against parsed item names
  only (word-PREFIX per token, mirroring FTS semantics — "shake" matches
  "Shakes", not vice versa), and the ids are OR'd into the ledger WHERE
  (cross-DB, so never a join; capped at 50, best-effort — failure degrades
  to plain FTS). Matched rows carry `receiptItemMatch` (additive-optional)
  → the "Receipt: …" hint on both clients so a result that doesn't mention
  the query in its name explains itself. The web list's 📎 badge is a
  button opening `ReceiptPeekDialog` — an on-demand fetch of the existing
  detail endpoint rendering receipts READ-ONLY (image/PDF + extraction
  summary + items; all editing stays on the detail page). Mobile
  deliberately skips the peek (row tap = detail, one tap away —
  rationale in mobile/docs/web-parity-gaps.md).

### Receipt inbox (2026-07-15, migration 0139)
- Capture-FIRST receipts: upload/photograph with no transaction chosen
  (`POST /api/receipts/inbox`, same sniff→webp pipeline via
  `prepareReceiptUpload` — the ONE upload path both routes share). The 0138
  vision pass runs on it; `GET /api/receipts/inbox` returns the household's
  unmatched receipts each with ≤3 server-suggested matches (expenses,
  |amount| within ±max($1, 2%) of the extracted total, date ±3 days,
  under the attachment cap). **Matching is always a user tap** —
  `POST /api/receipts/inbox/[id]/match {transactionId}` (any household
  transaction accepted, not just candidates) creates the
  `transaction_attachments` row pointing at the SAME R2 object with the
  extraction carried over; the inbox row flips to `matched` (kept, never
  re-listed). Dismiss (`DELETE`) hard-deletes object + row. Caps: 20
  unmatched/household (`inbox_full`), 20 uploads/hr/user.
- Objects live under `receipts/<userId>/inbox/<id>.<ext>` — inside the
  deletion sweep's existing prefix; rows cascade off profiles. Read path:
  `GET /api/receipts/inbox/[id]` (streams, household-scoped — same rules as
  `/api/attachments/[id]`).
- Surfaces: web strip atop `/app/transactions`
  (`ReceiptInboxStrip`) + list-row quick-attach (📎 in the expanded panel,
  paperclip badge via `countAttachmentsForTransactions`); mobile
  `ReceiptInboxCard` on the transactions screen with camera/library capture.

### Tax receipts bundle (2026-07-15, Plus)
- `GET /api/tax-summary/receipts?year=YYYY` — one store-only ZIP
  ([lib/zip.ts](../lib/zip.ts)) of every attachment on the year's tax-line
  transactions (same universe as the CPA CSV), entries named
  `<date>_<merchant>_$<amount>[_n].<ext>`. Plus-gated like the CSV export
  (402 `plus_required`); 404 `no_tax_receipts` when empty; bounded ≤200
  files / ≤80 MB (413 `tax_receipts_too_large`). Audited as
  `data_export.completed`.

### Manual transaction edits (2026-07-15)
- The CORE fields of a manual row (`name`, `date`, `amount` + `isIncome`) are
  editable via `dbUpdateManualTransactionFields`
  ([lib/mutations/transactions.ts](../lib/mutations/transactions.ts)) — the
  single write path behind BOTH the `updateManualTransaction` Server Action
  and the widened `PATCH /api/transactions/[id]`.
- **Owner-only + `is_manual = 1` in the WHERE** (mirrors DELETE — unlike
  category/note/one-off metadata, which stays household-editable). A synced
  or foreign row 404s indistinguishably; the amount arrives as a positive
  dollars string + `isIncome` flag exactly like create (income stores
  negative).
- Guards: an amount edit is REFUSED while splits exist (stable code
  `has_splits`, 409 on REST — split rows would no longer sum to the parent;
  unsplit first); flipping to income clears `excluded_from_rate` (the one-off
  flag is expense-only); `merchant_name` tracks `name` (matching create). In
  a mixed PATCH, manual fields apply FIRST and a failure fails the whole
  request — never a half-applied edit. Amount/date changes bust the
  transaction-derived caches (`invalidateRecurringCaches`).

### Import (CSV / QFX / OFX)
- `app/(app)/app/transactions/CsvImport.tsx` accepts CSV (papaparse, manual
  column mapping, "negative = income" heuristic) and OFX/QFX (`lib/import/ofx.ts`,
  pure parser, no mapping step). OFX uses the bank's sign convention —
  TRNAMT > 0 = income — the OPPOSITE of the CSV heuristic; never re-apply the
  CSV sign flip to OFX rows. In-file dedup by FITID; no dedup against existing
  rows (same as CSV). Both feed `importTransactions` → `lib/mutations/transactions.ts`
  with rule auto-categorization + Enrich placeholder queueing. Web-only — no
  REST mirror (deferred, see mobile/docs/session-handoff.md).

### Export
- `/api/transactions/export` (CSV, cap 5,000) and `/api/transactions/export-pdf`
  (server-rendered PDF — replaced the client-side jsPDF generator in
  `TransactionsActionsMenu`, removing ~500KB from the client bundle). Export
  falls back to the R2 archive for months older than the hot window — see
  [data-lifecycle-and-retention.md](data-lifecycle-and-retention.md).
- **CSV exports neutralize spreadsheet formula injection (2026-07-01, TXN-3).**
  A text cell whose value starts with `=`, `+`, `-`, `@`, tab, or CR is
  evaluated as a formula when the CSV opens in Excel/Sheets, so an
  attacker-influenced `merchant_name` (Plaid-sourced) or a user-set note like
  `=HYPERLINK(...)` could execute on the recipient's machine. Both CSV export
  paths — `/api/transactions/export` and the GDPR data-export CSV
  (`lib/lifecycle/data-export.ts`) — prefix such cells with a literal
  apostrophe before quote-escaping. The numeric Amount column is exempt (it's
  derived from integer cents and must stay numeric-parsable — its leading `-`
  is a legitimate sign, not a formula trigger).

## Edge cases & rationale

- **Default-split penny bug** was fixed — the default split row reconciles to the
  cent so the parent total matches the sum of splits.
- **`transactions_category_text` was dropped (0027)** — category is referenced by
  id, not free text.
- **Clearbit logos were scrubbed (0046/0047)** from ledger + cache.

## Implemented by

- `app/(main)/c/[slug]` is unrelated; transactions UI is under
  `app/(app)/app/transactions` + `app/(app)/_actions/{transactions,categories}.ts`
  (Server Actions, re-exported via the `app/(app)/actions.ts` barrel)
- `lib/mutations/transactions.ts`, `lib/mutations/categories.ts` — shared SQL
- `lib/categories/system.ts` — `transferExclusionClause`, transfer category ids;
  `lib/categories/flow-role.ts` — `kind`/`flow_role` mapping
- `lib/categories-cache.ts` — `invalidateCategoriesForUser` + KV key
  `categories:<userId>:v4` (`v3` added `flow_role`; `v4` includes archived
  rows — resolve-vs-offer split via `pickerCategories` /
  `getActiveCategoriesForScope`)
- `lib/dashboard-agg-cache.ts` — KV-cached dashboard cash-flow + prev-3-month
  aggregates (`dash-cf:`/`dash-prevagg:` keys); busted via
  `invalidateRecurringCaches`
- `lib/transactions/` — transaction logic, splits, `transferExclusionClause`;
  `detail.ts` — the shared single-transaction detail assembly behind the web
  `[id]` page and `GET /api/transactions/[id]` (2026-07-15)
- `lib/transfers/` — transfer pairing (0038)
- `lib/savings/earmarked.ts` — `sumEarmarkedContributions`, the direction-aware
  "money moved toward savings" sum + `isWealthAccount`. The ONLY implementation;
  `lib/savings/rate.ts` (`resolveGrossSavings`) and `lib/wealth-building.ts`
  (`getWealthBuildingTotals`) both call it so they can't drift
- `lib/onboarding/default-category-rules.ts` — default rule seed
- `app/api/transactions/*`, `app/api/categories/*`, `app/api/transaction-links/*`

## Tests

- `__tests__/` transaction/category/splits suites (jest); `slug.test.ts` for coach
  slug is unrelated
- `__tests__/lib/transactions/detail.test.ts` — detail-assembly contract: null
  on missing/out-of-household rows, Plus-gated stream lookup (base never
  queries `recurring_streams`), merchant-history presence/omission +
  entity-id-first matching, transfer-pair direction
- `__tests__/lib/savings/rate-earmarked-outflow.test.ts` — the direction-aware
  earmarked contract. Pins all three historical bugs so none can be reintroduced
  by "fixing" another: leg netting, the withdrawal over-credit, and the
  exclude-wealth-accounts wrong fix; plus pair-beats-heuristic precedence and
  direct-deposit splits. Mirrored for the dashboard rollup in
  `__tests__/lib/wealth-building{,-cache}.test.ts`
