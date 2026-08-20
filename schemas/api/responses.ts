/**
 * Response schemas for the REST routes the **mobile app** consumes.
 *
 * SINGLE SOURCE OF TRUTH for the cross-client wire shape. Two consumers:
 *   • Server routes serialize through these (`xxxResponseSchema.parse(...)`
 *     in dev/test, or just `satisfies z.infer<...>` on the returned object)
 *     so a route can't silently change shape.
 *   • The mobile client imports the `z.infer`'d TYPES (via `import type`,
 *     which TypeScript erases — no zod ends up in the RN bundle).
 *
 * RULES for this file:
 *   • Zero imports except `zod`. It is bundled (as types only) by the mobile
 *     Metro build, which cannot resolve server-side `@/lib/*` modules.
 *   • Field names + nullability MUST match what the route actually emits.
 *     When you change a route's serialize(), change the schema here in the
 *     same commit — that's the whole point.
 *
 * History: created after the 2026-06 mobile audit found goals + debts shapes
 * had silently drifted from the server (hand-written mobile types). See
 * apps/mobile/src/api/types.ts which now re-exports from here.
 */

import { z } from "zod";

// ── Accounts ────────────────────────────────────────────────────────────────

export const accountSchema = z.object({
  id:                    z.string(),
  name:                  z.string(),
  mask:                  z.string().nullable(),
  type:                  z.string(),
  subtype:               z.string().nullable(),
  institutionName:       z.string().nullable(),
  institutionId:         z.string().nullable(),
  currentBalanceCents:   z.number(),
  availableBalanceCents: z.number().nullable(),
  balanceUpdatedAt:      z.string().nullable(),
  /** plaid_items.last_synced_at for the account's item — the stamp the web
   *  accounts page shows as "Synced X ago" (balanceUpdatedAt moves on a
   *  different cadence and must not drive that label). Null for manual rows. */
  lastSyncedAt:          z.string().nullable(),
  plaidItemId:           z.string().nullable(),
  isManual:              z.boolean(),
  createdAt:             z.string(),
  /** Plain street address for a manual property account (home). Editable
   *  independent of the AVM auto-valuation link. `.optional()` so an app build
   *  that predates the server field degrades instead of failing to parse. */
  address:               z.string().nullable().optional(),
  /** Tax bucket (migration 0143) — null = untagged. `.optional()` for the
   *  same older-build reason as address; lets clients prefill the picker. */
  taxTreatment:          z.string().nullable().optional(),
});
export const accountsResponseSchema = z.object({ accounts: z.array(accountSchema) });

/** POST /api/plaid/link-token/create — the token web + mobile hand to the
 *  native/JS Plaid Link SDK. `link_token` is Plaid's own field name; drifting
 *  it to camelCase crashed the mobile SDK with an undefined token (2026-06-16). */
export const plaidLinkTokenResponseSchema = z.object({
  link_token: z.string(),
  expiration: z.string(),
});

// ── Transactions ──────────────────────────────────────────────────────────────

export const transactionSchema = z.object({
  id:           z.string(),
  date:         z.string(),
  merchantName: z.string().nullable(),
  name:         z.string(),
  amountCents:  z.number(),
  categoryId:   z.string().nullable(),
  accountId:    z.string(),
  notes:        z.string().nullable(),
  pending:      z.boolean(),
  logoUrl:      z.string().nullable(),
  createdAt:    z.string(),
  /** User-marked one-off — excluded from the savings rate, health score, and
   *  every budget-method category/envelope/bucket (migration 0067), but still
   *  shown in spending charts. */
  excludedFromRate: z.boolean(),
  /** True for user-created manual rows (is_manual=1) — the only transactions
   *  the user may delete (Plaid-synced rows are immutable). Optional for
   *  wire-compat with older servers/stored fixtures. */
  isManual: z.boolean().optional(),
  /** Method-aware bucket chip (2026-06-12): the bucket/category this row is
   *  assigned to under the caller's budget method (zero-based category,
   *  50/30/20 bucket, custom bucket). Null/absent = unmapped, a method
   *  without per-transaction mappings (plan-ahead, PYF), or an older
   *  server. Optional so existing stored fixtures and older servers parse. */
  methodBucket: z.string().nullable().optional(),
  /** The assignment TARGET id behind methodBucket — zero-based category id,
   *  envelope id, custom bucket id, or the 50/30/20 bucket key
   *  ('needs'|'wants'|'savings'). Preselects the manual bucket picker.
   *  Optional for the same wire-compat reasons as methodBucket. */
  methodBucketId: z.string().nullable().optional(),
  /** Household attribution (2026-06-28). Present + non-null ONLY when this row
   *  belongs to a DIFFERENT household member than the caller — drives the
   *  "whose transaction is this" avatar chip and the read-only treatment on
   *  the list (a member may not edit a sibling's rows; the server gates the
   *  write too). Null/absent for the caller's own rows, solo users, or an
   *  older server. `avatarUrl` is an absolute R2 URL, or null → render
   *  initials. Optional so existing stored fixtures and older servers parse. */
  owner: z
    .object({
      id:        z.string(),
      name:      z.string(),
      avatarUrl: z.string().nullable(),
    })
    .nullable()
    .optional(),
  /** Receipt line-item search hit (2026-07-16): when a `q` search matched
   *  this row via its RECEIPT's items rather than the txn name, the matched
   *  item's name — drives the "Receipt: …" hint so the result explains
   *  itself. Null/absent off-search or on older servers. */
  receiptItemMatch: z.string().nullable().optional(),
});
export const transactionsResponseSchema = z.object({
  transactions: z.array(transactionSchema),
  nextCursor:   z.string().nullable(),
});

/** GET /api/transactions/[id] — the single-transaction DETAIL shape
 *  (2026-07-15), assembled by lib/transactions/detail.ts and shared by the
 *  web `/app/transactions/[id]` page and mobile's detail screen. Every field
 *  beyond the base row is additive + optional/nullable by contract: each is
 *  a best-effort enrichment the server may omit, and an older mobile build
 *  must keep parsing. Internal ids (merchant_entity_id etc.) stay server-side. */
export const transactionDetailResponseSchema = transactionSchema.extend({
  /** Plaid Enrich's cleaned merchant name; `name` (base schema) stays the
   *  raw bank-statement descriptor — the detail page shows both. */
  merchantNameNormalized: z.string().nullable().optional(),
  /** How the category was decided — drives the "why is it categorized this
   *  way" line. Same enum as the DB CHECK on transactions.category_source. */
  categorySource: z.enum(["system", "rule", "pfc", "ai", "user"]).nullable().optional(),
  aiConfidence:   z.enum(["high", "medium", "low"]).nullable().optional(),
  account: z.object({
    id:              z.string(),
    name:            z.string(),
    mask:            z.string().nullable(),
    institutionName: z.string().nullable(),
  }).nullable().optional(),
  /** Resolved category (includes archived — id→name resolution contract). */
  category: z.object({
    id:    z.string(),
    name:  z.string(),
    icon:  z.string().nullable(),
    color: z.string().nullable(),
  }).nullable().optional(),
  /** Split breakdown; non-empty ⇒ the parent's categoryId is null. */
  splits: z.array(z.object({
    id:           z.string(),
    categoryId:   z.string().nullable(),
    categoryName: z.string().nullable(),
    categoryIcon: z.string().nullable(),
    amountCents:  z.number(),
    note:         z.string().nullable(),
  })).optional(),
  /** This row is one leg of a detected account-to-account transfer.
   *  `counterpart` is null when the other leg is missing/deleted. */
  transferPair: z.object({
    id:        z.string(),
    status:    z.enum(["confirmed", "suggested"]),
    direction: z.enum(["out", "in"]),
    counterpart: z.object({
      id:          z.string(),
      date:        z.string(),
      name:        z.string(),
      amountCents: z.number(),
      accountName: z.string().nullable(),
    }).nullable(),
  }).nullable().optional(),
  /** Heuristic recurring-merchant badge (all tiers — same set as the list). */
  isRecurring: z.boolean().optional(),
  /** Stored Plaid recurring stream (Plus only — base builds never see it;
   *  the server tier-gates the lookup, mirroring the bills read path). */
  recurringStream: z.object({
    frequency:          z.string(),
    averageAmountCents: z.number(),
    lastAmountCents:    z.number(),
    nextDate:           z.string().nullable(),
    lastDate:           z.string().nullable(),
    status:             z.string(),
    streamType:         z.enum(["outflow", "inflow"]),
  }).nullable().optional(),
  /** Receipt/photo attachments (migration 0137). Bytes stream from
   *  GET /api/attachments/[id] (auth-gated, private bucket — no public URL).
   *  `.optional()` for wire-compat with pre-attachment servers. */
  attachments: z.array(z.object({
    id:          z.string(),
    filename:    z.string(),
    contentType: z.string(),
    sizeBytes:   z.number(),
    createdAt:   z.string(),
    /** Receipt intelligence (0138) — the vision pass's extraction plus
     *  read-time-derived suggestions. Absent on pre-0138 rows/servers;
     *  status-only while pending/failed/skipped/unsupported. SUGGESTIONS
     *  ONLY — nothing is ever auto-applied; the user taps. */
    extraction: z.object({
      status: z.enum(["pending", "done", "failed", "skipped_opt_out", "unsupported"]),
      merchant:   z.string().nullable().optional(),
      date:       z.string().nullable().optional(),
      totalCents: z.number().nullable().optional(),
      /** Line items with the model's category guess resolved to the ledger.
       *  `index` (2026-07-16) is the item's position in the STORED extraction
       *  — the handle for PATCH /api/attachments/[id]/item-category (user
       *  chip corrections). Optional so older mobile builds degrade to a
       *  read-only chip. */
      items: z.array(z.object({
        index:        z.number().optional(),
        name:         z.string(),
        amountCents:  z.number(),
        categoryId:   z.string().nullable(),
        categoryName: z.string().nullable(),
      })).optional(),
      /** Extracted total vs the charge (±max($1, 2%)); null = no total read. */
      totalMatch: z.boolean().nullable().optional(),
      suggestedCategory: z.object({ id: z.string(), name: z.string() }).nullable().optional(),
      /** Rows sum exactly to |amountCents| — ready for splitTransaction. */
      suggestedSplit: z.array(z.object({
        categoryId:   z.string().nullable(),
        categoryName: z.string().nullable(),
        amountCents:  z.number(),
      })).nullable().optional(),
    }).optional(),
  })).optional(),
  /** Same-merchant rollup over the trailing `windowMonths`, household-scoped.
   *  Null when the merchant is unidentifiable or this is its only row. */
  merchantHistory: z.object({
    merchantLabel: z.string(),
    windowMonths:  z.number(),
    /** Row count in the window (includes this transaction). */
    count:         z.number(),
    /** Sum of positive (outflow) amounts in the window. */
    spendCents:    z.number(),
    firstDate:     z.string().nullable(),
    /** Per-month spend buckets (YYYY-MM, ascending) for the merchant
     *  mini-chart — only months WITH activity; clients zero-fill the window.
     *  `.optional()` for wire-compat: absent on servers predating 2026-07-15b. */
    monthly: z.array(z.object({
      month:      z.string(),
      spendCents: z.number(),
    })).optional(),
    /** Most recent other rows from this merchant, newest first. */
    recent: z.array(z.object({
      id:          z.string(),
      date:        z.string(),
      amountCents: z.number(),
      pending:     z.boolean(),
    })),
  }).nullable().optional(),
  /** Plaid location (migration 0140) — rides the base Transactions product,
   *  no separate billing. Null when Plaid didn't return location data for
   *  this transaction (e.g. an online-only merchant, or a manual row). */
  location: z.object({
    city:    z.string().nullable(),
    region:  z.string().nullable(),
    country: z.string().nullable(),
    lat:     z.number().nullable(),
    lon:     z.number().nullable(),
    /** Street address + store/unit number (2026-07-21), parsed from the
     *  enrichment_data blob rather than their own columns — display-only,
     *  never queried/filtered on. */
    address:     z.string().nullable(),
    storeNumber: z.string().nullable(),
  }).nullable().optional(),
  /** Plaid's payment_channel ('in store' | 'online' | 'other'), migration 0140. */
  paymentChannel: z.string().nullable().optional(),
  /** Multi-party breakdown from Plaid's counterparties[] (migration 0140) —
   *  e.g. DoorDash the marketplace vs. Burger King the actual merchant.
   *  Display-only; drives the "via X" caption. Capped at 3, most-confident
   *  first (Plaid's own ordering). */
  counterparties: z.array(z.object({
    name:    z.string(),
    type:    z.string().nullable(),
    logoUrl: z.string().nullable(),
  })).nullable().optional(),
  /** Merchant website (2026-07-21), parsed from the enrichment_data blob.
   *  Drives a "Visit merchant" link on the detail page. */
  website: z.string().nullable().optional(),
});

// ── Receipt inbox (0139) ─────────────────────────────────────────────────────
// Capture-first receipts awaiting a user-confirmed transaction match.
// GET /api/receipts/inbox; POST .../[id]/match {transactionId}; DELETE
// .../[id] dismisses. Candidates are server-suggested (amount ±max($1,2%),
// date ±3d) — matching is always an explicit user tap.

export const receiptInboxItemSchema = z.object({
  id:          z.string(),
  filename:    z.string(),
  contentType: z.string(),
  createdAt:   z.string(),
  /** Same status enum as attachment extraction; summary fields only. */
  extraction: z.object({
    status:     z.string(),
    merchant:   z.string().nullable().optional(),
    date:       z.string().nullable().optional(),
    totalCents: z.number().nullable().optional(),
  }).optional(),
  candidates: z.array(z.object({
    transactionId: z.string(),
    date:          z.string(),
    name:          z.string(),
    amountCents:   z.number(),
    accountId:     z.string(),
  })),
});
export const receiptInboxResponseSchema = z.object({
  receipts: z.array(receiptInboxItemSchema),
});

// ── Transfer pairs (suggested-transfer review) ──────────────────────────────
//
// Plaid sync + the heuristic pairing pass insert `transfer_pairs` rows as
// status='suggested' for user review (lib/transfers/pairing.ts). GET
// /api/transactions/transfer-pairs lists them; POST .../transfer-pairs/[pairId]
// `{action: confirm|reject|unlink}` resolves one; POST .../transfer-pairs
// `{txnId}` manually marks a single transaction as a transfer (half-pair).
// Mirrors the web Server Actions in app/(app)/app/transactions/transfer-actions.ts.

/** One leg of a pair — `name` is the same display-preference resolution as the
 *  transactions list (Enrich-normalized merchant > raw merchant > description).
 *  Null when the underlying transaction has been deleted. */
export const transferPairLegSchema = z.object({
  id:          z.string(),
  date:        z.string(),
  name:        z.string(),
  accountId:   z.string(),
  amountCents: z.number(),
});
export const suggestedTransferPairSchema = z.object({
  id:          z.string(),
  /** Absolute value — both legs match on |amount|. */
  amountCents: z.number(),
  detectedVia: z.enum(["plaid", "heuristic", "manual"]),
  confidence:  z.enum(["high", "medium", "low"]),
  createdAt:   z.string(),
  outflow:     transferPairLegSchema.nullable(),
  inflow:      transferPairLegSchema.nullable(),
});
export const transferPairsResponseSchema = z.object({
  pairs: z.array(suggestedTransferPairSchema),
});
/** Confirm / reject / unlink / mark-as-transfer all return this. */
export const transferPairMutationResponseSchema = z.object({ ok: z.literal(true) });

// ── Forecast planned events (POST/DELETE /api/forecast/planned-events) ──────
//
// Write mirrors of the web createPlannedEvent/deletePlannedEvent Server
// Actions (app/(app)/app/forecast/actions.ts). The events themselves ride the
// GET /api/forecast payload (`plannedEvents` + per-week plannedExpenses/
// plannedIncome — lib/forecast-build.ts is the shape source). Stable error
// code on create: `event_cap_reached` (409) when the 100-event cap is hit.
export const plannedEventCreateResponseSchema = z.object({ id: z.string() });
export const plannedEventDeleteResponseSchema = z.object({ ok: z.literal(true) });

// ── Budget bucket drill-down ────────────────────────────────────────────────
//
// "Tap a budget envelope / category / bucket → see the transactions inside it"
// (GET /api/budget/bucket-transactions). Owner-scoped + reconciliation-exact:
// `spentCents` equals the bucket's spend bar on the budget dashboard (refunds
// netted, explicit mappings counted regardless of kind / one-off flag). Only
// the four mapping-table methods (envelope, zero_based, fifty_thirty_twenty,
// custom) expose a drill-down; plan_ahead (inferred, no stored mapping) and
// PYF (no buckets, by design) do not.
export const bucketTransactionRowSchema = transactionSchema.extend({
  /** How this transaction came to be mapped here — 'manual' (user), 'ai'
   *  (confident model pass), 'rule' (merchant/category rule replay), or
   *  'pfc' (50/30/20 only, migration 0141 — Plaid's own classifier at
   *  VERY_HIGH confidence). Drives the "AI-categorized" affordance. */
  mappingSource: z.enum(["manual", "ai", "rule", "pfc"]).optional(),
  /** The household member who owns this transaction — for "you vs partner"
   *  attribution in a shared budget. Optional (older clients ignore it; absent
   *  for solo budgets where it would always be the viewer). */
  ownerId: z.string().optional(),
});
export const bucketTransactionsResponseSchema = z.object({
  /** Resolved budget method the drill-down ran under. */
  method:     z.string(),
  /** The requested bucket id — envelope id, zero-based category id, custom
   *  bucket id, or the 50/30/20 bucket key ('needs'|'wants'|'savings'). */
  bucketId:   z.string(),
  /** Display name of the bucket/category. */
  bucketName: z.string(),
  /** YYYY-MM-01 the drill-down covers (the live budget month). */
  month:      z.string(),
  /** NET cents spent in this bucket this month — reconciles EXACTLY to the
   *  bucket's on-screen spend bar. May be negative if refunds exceed spend. */
  spentCents: z.number(),
  /** Mapped transactions, newest first. Includes refunds (negative amounts) so
   *  the list sums to spentCents. */
  transactions: z.array(bucketTransactionRowSchema),
});

// ── Categories ────────────────────────────────────────────────────────────────

export const categorySchema = z.object({
  id:         z.string(),
  name:       z.string(),
  icon:       z.string().nullable(),
  /** Hex display color ("#3b82f6") — set by the web/mobile category managers;
   *  null for rows that predate the picker. */
  color:      z.string().nullable(),
  isIncome:   z.boolean(),
  kind:       z.string(),
  /** Wealth-building reporting tag: 'saving' | 'investing' | 'debt_paydown' | null.
   *  Orthogonal to `kind` — see lib/categories/flow-role on the server. */
  flowRole:   z.string().nullable(),
  taxLine:    z.string().nullable(),
  archivedAt: z.string().nullable(),
  createdAt:  z.string(),
});
export const categoriesResponseSchema = z.object({ categories: z.array(categorySchema) });

// ── Category rules (auto-categorization) ────────────────────────────────────

/** One analyzed issue from lib/categories/rule-conflicts — surfaced verbatim
 *  so mobile renders the same warnings as /app/settings/rules. */
export const categoryRuleIssueSchema = z.object({
  level:   z.enum(["error", "warning", "info"]),
  code:    z.string(),
  message: z.string(),
});

/** GET /api/category-rules (list item) — a rule plus its conflict analysis. */
export const categoryRuleSchema = z.object({
  id:          z.string(),
  /** Verbatim merchant pattern as the user typed it. */
  pattern:     z.string(),
  matchType:   z.string(),
  /** null = matches any amount; non-null = exact-cents trigger. */
  amountCents: z.number().nullable(),
  categoryId:  z.string(),
  /** Entity-keyed auto-learned rule (matches by Plaid entity, not pattern). */
  smart:       z.boolean(),
  /** false = dead rule (never categorizes anything) — see issues for why. */
  fires:       z.boolean(),
  issues:      z.array(categoryRuleIssueSchema),
  createdAt:   z.string().nullable(),
});
export const categoryRulesResponseSchema = z.object({
  rules:        z.array(categoryRuleSchema),
  errorCount:   z.number(),
  warningCount: z.number(),
});

// ── Wealth-building rollup ──────────────────────────────────────────────────

/** GET /api/wealth-building — "money moved toward your future" over a window.
 *  The inverse view of the transfer exclusion: sums `flow_role` saving +
 *  investing transfers (see server lib/wealth-building). Household-scoped.
 *  `monthsBack` echoes the requested window so the client can label it. */
export const wealthBuildingSchema = z.object({
  savingCents:    z.number(),
  investingCents: z.number(),
  /** OBSERVED transfers only. Deliberately unchanged: an older mobile build
   *  reads this as the headline and auto-hides on <= 0, so folding pre-tax in
   *  here would silently restate that build's number. New clients add the
   *  optional pre-tax fields below. */
  totalCents:     z.number(),
  monthsBack:     z.number(),
  /** Employee 401(k)/403(b) + HSA, prorated onto the same window as the sums
   *  above (see lib/wealth-building.proratePretaxForWindow — the declared
   *  buckets are monthly, the transfer sums are month-to-date). Absent when the
   *  household has declared no pre-tax buckets. */
  pretaxOwnCents:   z.number().optional(),
  /** Employer match, prorated. Separate from `pretaxOwnCents` on purpose — it
   *  counts toward the future but is not the user's own saving. */
  pretaxMatchCents: z.number().optional(),
  /** totalCents + pretaxOwnCents + pretaxMatchCents — what the web card shows
   *  as its headline. */
  combinedCents:    z.number().optional(),
});

// ── Merchant auto-categorization overrides ──────────────────────────────────

/** One merchant in the auto-map override list
 *  (GET /api/settings/merchant-automap). `abstain=true` = never auto-mapped
 *  (always left for manual review); `isDefault` marks the hardcoded
 *  everything-store seeds (Amazon, eBay, …) the user may toggle back on.
 *  See lib/budget-methods/merchant-automap. */
export const merchantAutomapEntrySchema = z.object({
  merchantNormalized: z.string(),
  merchantLabel:      z.string(),
  abstain:            z.boolean(),
  isDefault:          z.boolean(),
});
export const merchantAutomapResponseSchema = z.object({
  merchants: z.array(merchantAutomapEntrySchema),
});

// ── Budgets ─────────────────────────────────────────────────────────────────

export const budgetRowSchema = z.object({
  /** budgets row id — the key the rollover toggle PATCHes. */
  id:          z.string(),
  categoryId:  z.string(),
  month:       z.string(),
  amountCents: z.number(),
  /** Whether unspent budget carries into next month (budgets.rollover).
   *  Toggled via PATCH /api/budget/[id] — the toggleBudgetRollover mirror. */
  rollover:    z.boolean(),
  /** Persisted envelope carry from last month (may be 0 until the web budget
   *  page backfills it for the new month — same caveat as threshold alerts). */
  rolloverCents: z.number(),
  /** Net spend in the category for `month`: transfer-excluded, refunds netted,
   *  floored at 0, income categories always 0 — the same envelope math as the
   *  web budget page and lib/budget/threshold-alerts.ts. */
  spentCents:  z.number(),
  /** Same envelope math for the month before `month` — drives the mobile
   *  month-over-month trend chip. 0 when the prior month had no spend. */
  previousMonthSpentCents: z.number(),
});
export const budgetsResponseSchema = z.object({
  month:   z.string(),
  budgets: z.array(budgetRowSchema),
});

// ── Category sinking-fund targets (GET /api/budget/targets) ─────────────────

export const categoryTargetStatusSchema = z.enum(["no_date", "reached", "overdue", "on_track"]);

/** One per (scope, category). Progress is computed server-side from the
 *  category's CURRENT-month rollover carry ("saved so far") with the same
 *  math as the web budget page's targets panel (lib/category-targets.ts). */
export const categoryTargetSchema = z.object({
  categoryId:  z.string(),
  targetCents: z.number(),
  /** YYYY-MM-DD deadline, or null for an open-ended target. */
  targetDate:  z.string().nullable(),
  note:        z.string().nullable(),
  /** Rollover carry accumulated toward the target (≥ 0). */
  savedCents:     z.number(),
  remainingCents: z.number(),
  /** 0–100. */
  pctComplete:    z.number(),
  monthsLeft:     z.number().nullable(),
  /** ceil(remaining / monthsLeft); null when no deadline or already reached. */
  suggestedMonthlyCents: z.number().nullable(),
  status:         categoryTargetStatusSchema,
});
export const categoryTargetsResponseSchema = z.object({
  targets: z.array(categoryTargetSchema),
});

// ── Interest paid (GET /api/interest) — 2026-06-12 parity fix ───────────────

export const interestKindSchema = z.enum(["mortgage", "student", "credit_card", "auto", "other"]);
// Explicit object (not z.record) so the inferred type is a FULL record —
// every kind key is always present, zero when unused.
const interestByKindSchema = z.object({
  mortgage:    z.number(),
  student:     z.number(),
  credit_card: z.number(),
  auto:        z.number(),
  other:       z.number(),
});

export const interestAccountSchema = z.object({
  accountId:       z.string().nullable(),
  name:            z.string(),
  institution:     z.string().nullable(),
  kind:            interestKindSchema,
  /** YTD interest paid on this account. */
  cents:           z.number(),
  /** YTD pace annualized — basis for the effective-APR back-calc. */
  annualizedCents: z.number(),
  balanceCents:    z.number(),
  /** Explicit APR from a tracked debt; null when not set. */
  aprBps:          z.number().nullable(),
  /** Back-calc (annualized ÷ balance), flagged "est." in UI; null when an
   *  explicit APR exists or there is no balance. */
  effectiveAprBps: z.number().nullable(),
  debtId:          z.string().nullable(),
});

export const interestSummaryResponseSchema = z.object({
  year:                 z.number(),
  ytdCents:             z.number(),
  lastYearCents:        z.number(),
  lifetimeCents:        z.number(),
  /** Earliest profile created_at in the household (ISO) — "since you joined". */
  joinedAt:             z.string().nullable(),
  monthsElapsed:        z.number(),
  projectedYearCents:   z.number(),
  householdMonthlyIncomeCents: z.number(),
  /** Trailing ~13 months, ascending. */
  monthly: z.array(z.object({
    ym:         z.string(),
    totalCents: z.number(),
    byKind:     interestByKindSchema,
  })),
  accounts: z.array(interestAccountSchema),
  byKind:   interestByKindSchema,
  /** Newest-first, max 50. */
  recentCharges: z.array(z.object({
    date:            z.string(),
    merchant:        z.string(),
    amountCents:     z.number(),
    accountName:     z.string().nullable(),
    institutionName: z.string().nullable(),
  })),
  taxInputs: z.object({
    mortgageInterest1098Cents:     z.number().nullable(),
    studentLoanInterest1098ECents: z.number().nullable(),
  }),
});

// ── Goals ───────────────────────────────────────────────────────────────────

export const goalTypeSchema = z.enum(["savings", "emergency_fund", "sinking_fund", "debt_payoff"]);
export const goalStatusSchema = z.enum(["active", "completed", "paused"]);

export const goalProjectionSchema = z.object({
  monthsRemaining: z.number().nullable(),
  requiredMonthly: z.number(),
  recentMonthly:   z.number(),
  onTrack:         z.boolean().nullable(),
  forecastDate:    z.string().nullable(),
});

/** GET /api/goals (list item). */
export const goalSchema = z.object({
  id:              z.string(),
  title:           z.string(),
  type:            goalTypeSchema,
  emoji:           z.string().nullable(),
  color:           z.string(),
  targetAmount:    z.number(),
  currentAmount:   z.number(),
  targetDate:      z.string().nullable(),
  isFamilyVisible: z.boolean(),
  status:          goalStatusSchema,
  accountId:       z.string().nullable(),
  percentComplete: z.number(),
  projection:      goalProjectionSchema,
});
export const goalsResponseSchema = z.object({ goals: z.array(goalSchema) });

// ── HSA vault (migration 0144; Plus-gated) ──────────────────────────────────

export const hsaReimbursableStatusSchema = z.enum(["unreimbursed", "reimbursed"]);

/** One shoebox claim. amountCents is the ELIGIBLE portion. */
export const hsaReimbursableSchema = z.object({
  id:            z.string(),
  transactionId: z.string().nullable(),
  attachmentId:  z.string().nullable(),
  amountCents:   z.number(),
  serviceDate:   z.string(),
  provider:      z.string().nullable(),
  status:        hsaReimbursableStatusSchema,
  reimbursedAt:  z.string().nullable(),
  notes:         z.string().nullable(),
  createdAt:     z.string(),
});

/** GET /api/planning/settings — FIRE plan config (defaults when unsaved). */
export const planningSettingsResponseSchema = z.object({
  fireTargetCents:       z.number().nullable(),
  targetAge:             z.number().nullable(),
  expectedRealReturnBps: z.number(),
  swrBps:                z.number(),
  waterfall: z.object({
    schemaVersion: z.number(),
    steps: z.array(z.object({
      key:               z.string(),
      label:             z.string(),
      enabled:           z.boolean(),
      targetMode:        z.enum(["max", "custom", "none"]),
      customTargetCents: z.number().nullish(),
      manualYtdCents:    z.number().nullish(),
      hsaCoverage:       z.enum(["self", "family"]).nullish(),
    })),
  }),
  birthYear: z.number().nullable(),
});

/** GET /api/hsa/vault — summary + claims in one shot. */
export const hsaVaultResponseSchema = z.object({
  unreimbursedCents: z.number(),
  unreimbursedCount: z.number(),
  reimbursedCents:   z.number(),
  hsaAccounts: z.array(z.object({
    id:           z.string(),
    name:         z.string(),
    balanceCents: z.number(),
  })),
  reimbursables: z.array(hsaReimbursableSchema),
});

export const goalContributionSchema = z.object({
  id:             z.string(),
  amount_cents:   z.number(),
  note:           z.string().nullable(),
  contributed_at: z.string(),
});

/** GET /api/goals/[id] — adds the contribution ledger. */
export const goalDetailSchema = z.object({
  id:              z.string(),
  title:           z.string(),
  type:            goalTypeSchema,
  emoji:           z.string().nullable(),
  color:           z.string(),
  targetAmount:    z.number(),
  currentAmount:   z.number(),
  targetDate:      z.string().nullable(),
  isFamilyVisible: z.boolean(),
  status:          goalStatusSchema,
  accountId:       z.string().nullable(),
  contributions:   z.array(goalContributionSchema),
});

// ── Debts ───────────────────────────────────────────────────────────────────

export const debtPayoffStrategySchema = z.enum(["avalanche", "snowball"]);

/** GET /api/debts (list item). */
export const debtSchema = z.object({
  id:                   z.string(),
  name:                 z.string(),
  type:                 z.string(),
  balanceCents:         z.number(),
  originalBalanceCents: z.number(),
  aprBasisPoints:       z.number(),
  minPaymentCents:      z.number(),
  payoffStrategy:       debtPayoffStrategySchema,
  /** Freedom-classification override (migration 0074): null = automatic
   *  (classify by type + APR), "payoff" = forced into the debt-free
   *  countdown, "strategic" = carried on purpose. Optional so an older
   *  server build's response still parses. */
  treatment:            z.enum(["payoff", "strategic"]).nullable().optional(),
  accountId:            z.string().nullable(),
  createdAt:            z.string(),
});
export const debtsResponseSchema = z.object({ debts: z.array(debtSchema) });

export const debtPaymentSchema = z.object({
  id:           z.string(),
  amount_cents: z.number(),
  note:         z.string().nullable(),
  paid_at:      z.string(),
});

/** GET /api/debts/[id] — leaner than the list row; adds payment ledger. */
export const debtDetailSchema = z.object({
  id:            z.string(),
  name:          z.string(),
  type:          z.string(),
  balanceCents:  z.number(),
  originalCents: z.number(),
  accountId:     z.string().nullable(),
  payments:      z.array(debtPaymentSchema),
});

// ── Recurring / Subscriptions ──────────────────────────────────────────────

export const recurringMerchantSchema = z.object({
  key:             z.string(),
  display:         z.string(),
  monthlyCents:    z.number(),
  frequencyMonths: z.number(),
  /** Sub-monthly cadence in days (7 = weekly, 14 = biweekly); null/absent =
   *  use frequencyMonths. Optional for stored-payload backward compat. */
  frequencyDays:   z.number().nullable().optional(),
  lastSeenDate:    z.string(),
  typicalDay:      z.number(),
  category:        z.string().nullable(),
  logoUrl:         z.string().nullable(),
  stale:           z.boolean(),
  priceChange: z.object({
    fromCents: z.number(),
    toCents:   z.number(),
    pctDelta:  z.number(),
  }).nullable(),
  /** Plan-ahead tie-in (2026-06-12): whether this merchant is in the user's
   *  fixed-bills bucket (same normalized-merchant match as the bills-page
   *  coverage band). ABSENT for every method except a completed plan_ahead
   *  setup, and absent on stale rows — `.optional()` so older
   *  servers/clients degrade. false = the charge eats day-to-day spending. */
  planAheadCovered: z.boolean().optional(),
});
export const recurringResponseSchema = z.object({ merchants: z.array(recurringMerchantSchema) });

// ── Bills (GET /api/bills) ──────────────────────────────────────────────────

/** Recurring bills + recurring income for the bill-reminders surface —
 *  the same lib/recurring data the web /app/bills page reads server-side. */
export const billsResponseSchema = z.object({
  bills: z.array(z.object({
    merchant:        z.string(),
    icon:            z.string(),
    category:        z.string(),
    typicalCents:    z.number(),
    typicalDay:      z.number(),
    seenThisMonth:   z.boolean(),
    /** Cadence in months (1 = monthly, 3 = quarterly, 12 = annual). 0 when
     *  `frequencyDays` is set — prefer that field then (same rule as web). */
    frequencyMonths: z.number(),
    /** Sub-monthly cadence in days (7 = weekly, 14 = biweekly, 15 = semi-
     *  monthly); null for monthly+. */
    frequencyDays:   z.number().nullable(),
    /** "YYYY-MM-DD" of the most recent observed charge — the anchor for
     *  projecting sub-monthly occurrence days (shared utils/bills math). */
    lastDate:        z.string().nullable(),
    /** "YYYY-MM" of the most recent charge month — the quarterly/annual
     *  cadence anchor for billHitsMonth. */
    anchorMonth:     z.string().nullable(),
    /** User-pinned expected amount (wins over typicalCents); null = none. */
    expectedCents:   z.number().nullable(),
    /** Plaid Enrich merchant logo — clients render it via MerchantAvatar with
     *  `icon` as fallback (same look as transaction rows). `.optional()` so
     *  older app builds degrade (new-aggregate-field rule). */
    logoUrl:         z.string().nullable().optional(),
  })),
  income: z.array(z.object({
    source:        z.string(),
    icon:          z.string(),
    typicalCents:  z.number(),
    typicalDay:    z.number(),
    seenThisMonth: z.boolean(),
    frequencyDays: z.number().nullable(),
    /** Same semantics as bills[].logoUrl. */
    logoUrl:       z.string().nullable().optional(),
  })),
  /** Plan-ahead tie-in (2026-06-12): detected active bills vs the fixed-
   *  bills bucket. Present only for a completed plan_ahead setup; optional
   *  so older servers/clients degrade. */
  planAheadCoverage: z
    .object({
      fixedBucketCents:      z.number().int(),
      coveredCount:          z.number().int(),
      uncovered:             z.array(z.object({ merchant: z.string(), monthlyCents: z.number().int() })),
      uncoveredMonthlyCents: z.number().int(),
    })
    .nullable()
    .optional(),
});
export type BillsResponse = z.infer<typeof billsResponseSchema>;

// ── Notifications ───────────────────────────────────────────────────────────

export const notificationSchema = z.object({
  id:          z.string(),
  type:        z.string(),
  title:       z.string(),
  body:        z.string().nullable(),
  actionUrl:   z.string().nullable(),
  // Arbitrary stored JSON (object/array/primitive) — matches the server's
  // Json type. The mobile client treats it opaquely.
  metadata:    z.unknown().nullable(),
  readAt:      z.string().nullable(),
  dismissedAt: z.string().nullable(),
  createdAt:   z.string(),
});
export const notificationsResponseSchema = z.object({
  notifications: z.array(notificationSchema),
  unreadCount:   z.number(),
});

// ── Coach client invitations ────────────────────────────────────────────────

/** One coach client invitation (GET /api/coach/invites). The token hash is
 *  never serialized — resend regenerates a fresh raw token server-side. */
export const coachInvitationSchema = z.object({
  id:        z.string(),
  email:     z.string(),
  status:    z.string(),
  expiresAt: z.string(),
  createdAt: z.string(),
});
export const coachInvitationsResponseSchema = z.object({
  invitations: z.array(coachInvitationSchema),
});

// ── Coach referrals (coach-refers-coach, 2026-07-09) ────────────────────────

/** GET /api/coach/referrals — the coach's share link + program stats
 *  (`lib/coach/referrals.getCoachReferralStats`; mirrors the consumer
 *  GET /api/referrals shape). `url` is the full /r/coach/<code> link. */
export const coachReferralsResponseSchema = z.object({
  code:             z.string(),
  url:              z.string(),
  /** ALL referred coaches ever (cumulative; statuses below are exclusive
   *  buckets). Additive 2026-07-13 — `.optional()` so a NEW app build against
   *  an older server degrades (mobile falls back to pending+rewarded). */
  totalCount:       z.number().optional(),
  pendingCount:     z.number(),
  rewardedCount:    z.number(),
  rewardedThisYear: z.number(),
  cap:              z.number(),
});

// ── Coach <-> client messages ───────────────────────────────────────────────

/** A single coach<->client message. Bodies are plaintext (migration 0030). */
export const coachMessageSchema = z.object({
  id:         z.string(),
  coachId:    z.string(),
  clientId:   z.string(),
  senderRole: z.enum(["coach", "client"]),
  body:       z.string(),
  readAt:     z.string().nullable(),
  createdAt:  z.string(),
});

/** GET thread (coach or client mirror). `counterpartyName` is the other party's
 *  display name for the header; null when unknown. */
export const coachMessagesResponseSchema = z.object({
  messages:         z.array(coachMessageSchema),
  counterpartyName: z.string().nullable(),
});

/** POST send → the persisted message. */
export const coachMessageSendResponseSchema = z.object({
  message: coachMessageSchema,
});

// ── Coach payments (invoicing — v1 track-only) ──────────────────────────────
// Coach-owned, client-referenced (sponsored_seats pattern). v1 tracks status;
// the coach collects via their own pay link. See docs/coach-payments-v1-design.md.

export const coachServiceKindSchema = z.enum(["one_off", "package", "recurring"]);
export const coachRecurringIntervalSchema = z.enum(["month", "year"]);

/** A reusable offering a coach defines. `recurringInterval` is set iff kind='recurring'. */
export const coachServiceSchema = z.object({
  id:                z.string(),
  name:              z.string(),
  description:       z.string().nullable(),
  kind:              coachServiceKindSchema,
  amountCents:       z.number().int(),
  currency:          z.string(),
  recurringInterval: coachRecurringIntervalSchema.nullable(),
  archivedAt:        z.string().nullable(),
  createdAt:         z.string(),
});
export const coachServicesResponseSchema = z.object({
  services: z.array(coachServiceSchema),
});

export const coachInvoiceStatusSchema = z.enum([
  "draft", "sent", "paid", "overdue", "void", "refunded",
]);

/** An issued bill. `amountCents` is the snapshot at issue time (not the live
 *  service price). `status='overdue'` is derived at read time from `dueAt`. */
export const coachInvoiceSchema = z.object({
  id:           z.string(),
  coachId:      z.string(),
  clientUserId: z.string(),
  serviceId:    z.string().nullable(),
  status:       coachInvoiceStatusSchema,
  amountCents:  z.number().int(),
  currency:     z.string(),
  memo:         z.string().nullable(),
  payLinkUrl:   z.string().nullable(),
  dueAt:        z.string().nullable(),
  issuedAt:     z.string().nullable(),
  paidAt:       z.string().nullable(),
  // Client-facing enrichment (coach display name); null when unknown.
  coachName:    z.string().nullable().optional(),
  clientName:   z.string().nullable().optional(),
  createdAt:    z.string(),
});
export const coachInvoicesResponseSchema = z.object({
  invoices: z.array(coachInvoiceSchema),
});

/** POST issue / mark-paid / void → the persisted invoice. */
export const coachInvoiceMutationResponseSchema = z.object({
  invoice: coachInvoiceSchema,
});

// ── Profile / Household ────────────────────────────────────────────────────

export const householdMemberSchema = z.object({
  userId:   z.string(),
  email:    z.string(),
  fullName: z.string().nullable(),
  isOwner:  z.boolean(),
  joinedAt: z.string(),
});
export const householdResponseSchema = z.object({
  householdId:    z.string().nullable(),
  members:        z.array(householdMemberSchema),
  pendingInvites: z.array(z.object({ email: z.string(), sentAt: z.string() })),
});

// ── Pay schedule (Spec 3, Tier A) ─────────────────────────────────────────────

export const payFrequencySchema = z.enum(["weekly", "biweekly", "semimonthly", "monthly"]);

export const payScheduleSchema = z.object({
  frequency:   payFrequencySchema,
  anchorDate:  z.string(),            // YYYY-MM-DD
  amountCents: z.number().nullable(), // expected per-check take-home, or null
});

// GET returns `{ schedule: null }` when the user hasn't set one.
export const payScheduleResponseSchema = z.object({
  schedule: payScheduleSchema.nullable(),
});

// ── Monthly reports ───────────────────────────────────────────────────────────

// Declared here (above its first use in the report schema) rather than in the
// Budget-methods section below — module-level z.object literals evaluate in
// file order, so a later const can't be referenced earlier.
export const budgetMethodSchema = z.enum(["plan_ahead", "zero_based", "fifty_thirty_twenty", "custom", "pay_yourself_first", "envelope"]);

// Full report payload (GET /api/reports/monthly/[month]). Mirrors
// monthlyReportSchema in lib/reports/monthly.ts — keep the two in lockstep.
export const monthlyReportResponseSchema = z.object({
  month:            z.string(),
  label:            z.string(),
  headline:         z.string(),
  totalIncomeCents: z.number(),
  totalSpentCents:  z.number(),
  totalSavedCents:  z.number(),
  /** Forward-looking "safe to spend this month" (income − recurring bills),
   *  floored at 0. null when income isn't known. */
  safeToSpendCents: z.number().nullable(),
  topCategories:    z.array(z.object({
    name:          z.string(),
    spentCents:    z.number(),
    budgetedCents: z.number(),
    deltaCents:    z.number(),
  })),
  biggestWin:       z.object({ title: z.string(), narrative: z.string() }).nullable(),
  goalProgress:     z.array(z.object({
    title:        z.string(),
    currentCents: z.number(),
    targetCents:  z.number(),
    percent:      z.number(),
  })),
  healthScore:      z.number().nullable(),
  prevHealthScore:  z.number().nullable(),
  coachInsight:     z.string().nullable(),
  nextMonthPreview: z.string(),
  generatedAt:      z.string(),
  /** Method framing (2026-06-12): the budget method active when the report
   *  was generated + a deterministic one-line summary in that method's
   *  terms. Optional/nullable so reports generated before this field — and
   *  older servers — keep parsing. */
  method:        budgetMethodSchema.nullable().optional(),
  methodName:    z.string().nullable().optional(),
  methodSummary: z.string().nullable().optional(),
  /** Whether category rows may show an over/under-budget verdict. TRUE only for
   *  CLASSIC users (no active method) — they alone budget per transaction
   *  category. Optional so older servers/reports (all classic-framed) that omit
   *  it are treated as true by clients. Keep in lockstep with monthlyReportSchema. */
  showBudgetComparison: z.boolean().optional(),
});

// At-a-glance list item (GET /api/reports/monthly). `hasPdf` gates the
// Download button on web + mobile.
export const monthlyReportListItemSchema = z.object({
  month:            z.string(),
  label:            z.string(),
  headline:         z.string(),
  totalIncomeCents: z.number(),
  totalSpentCents:  z.number(),
  totalSavedCents:  z.number(),
  healthScore:      z.number().nullable(),
  hasPdf:           z.boolean(),
});
export const monthlyReportsListResponseSchema = z.object({
  reports: z.array(monthlyReportListItemSchema),
});

// ── Compound Wrapped (growth WS-14) ─────────────────────────────────────────

/** GET /api/wrapped?year= — the authenticated year-in-review stats object
 *  (mirrors AnnualWrapped in lib/reports/annual.ts — keep in lockstep). This
 *  is the OWNER's own data; the public share page uses the separate frozen
 *  whitelist snapshot, never this shape. */
export const annualWrappedResponseSchema = z.object({
  year:                z.number(),
  monthsActive:        z.number(),
  transactionCount:    z.number(),
  totalSpentCents:     z.number(),
  totalIncomeCents:    z.number(),
  savingsRatePct:      z.number().nullable(),
  topCategory:         z.object({ name: z.string(), cents: z.number() }).nullable(),
  debtPaidCents:       z.number(),
  goalsCompletedCount: z.number(),
  netWorthStartCents:  z.number().nullable(),
  netWorthEndCents:    z.number().nullable(),
  netWorthDeltaCents:  z.number().nullable(),
  winsCelebrated:      z.number(),
});

/** The caller's active public share link for one Wrapped year. */
export const wrappedShareSchema = z.object({
  url:       z.string(),
  year:      z.number(),
  createdAt: z.string(),
});

/** GET /api/wrapped/share?year= (share: null when none active) and
 *  POST /api/wrapped/share (share always set on success; POST is idempotent
 *  while a share is active — same URL comes back). Stable error code on
 *  POST: 409 `wrapped_not_ready` (< 3 active months — nothing to share). */
export const wrappedShareStateResponseSchema = z.object({
  share: wrappedShareSchema.nullable(),
});

/** DELETE /api/wrapped/share?year= — `revoked: false` = nothing was active
 *  (idempotent). */
export const wrappedShareRevokeResponseSchema = z.object({
  revoked: z.boolean(),
});

// ── Mobile dashboard aggregate ──────────────────────────────────────────────

/** One account row on the mobile dashboard / accounts screen, with the
 *  server-computed health state for the status dot. */
export const mobileDashboardAccountSchema = z.object({
  id:                  z.string(),
  name:                z.string(),
  mask:                z.string().nullable(),
  type:                z.string(),
  /** Plaid/manual subtype — REQUIRED for canonical net-worth classification
   *  (a `type='other'` row is an asset only when subtype is property/vehicle).
   *  Nullable + tolerated-absent so an older server that predates it degrades
   *  to type-only classification rather than crashing. */
  subtype:             z.string().nullable().optional(),
  institutionName:     z.string().nullable(),
  institutionId:       z.string().nullable(),
  currentBalanceCents: z.number(),
  balanceUpdatedAt:    z.string().nullable(),
  plaidItemId:         z.string().nullable(),
  /** healthy | stale (last sync >24h) | reauth (Plaid login required).
   *  Manual accounts are always healthy. */
  health:              z.enum(["healthy", "stale", "reauth"]),
  /** True while Plaid's historical backfill is still running behind the
   *  recent window that's already visible (migration 0142's
   *  transactions_update_status === 'INITIAL_UPDATE_COMPLETE'). Orthogonal
   *  to `health` — an importing item is still perfectly healthy, just not
   *  done yet. Omitted (not false) for manual accounts / older servers. */
  importingHistory:    z.boolean().optional(),
});

/** GET /api/mobile/dashboard — one-round-trip home screen aggregate.
 *  Same household scoping + transfer-exclusion math as the web dashboard
 *  (app/(app)/app/page.tsx); month boundaries use the profile timezone. */
export const mobileDashboardResponseSchema = z.object({
  month:              z.string(), // YYYY-MM-01
  monthLabel:         z.string(), // "June 2026"
  daysLeft:           z.number(), // includes today; min 1
  totalSpentCents:    z.number(),
  totalIncomeCents:   z.number(),
  totalBudgetedCents: z.number(),
  savedCents:         z.number(), // income − spend (can be negative)
  /** Web dashboard hero's Safe-to-Spend: income − spend − upcoming bills −
   *  goal earmarks. Negative = committed more than this month's income.
   *  Optional so clients tolerate a server that predates the field (deploy
   *  ordering) — hide the card when absent. */
  safeToSpendCents:   z.number().optional(),
  /** round(safeToSpendCents / daysLeft) — clamp to ≥0 for display. */
  safePerDayCents:    z.number().optional(),
  /** "pay_yourself_first" = safeToSpendCents was substituted with the
   *  method's available-to-spend − month spend (relabel the card
   *  "Available to spend"). Optional — older servers omit it. */
  safeToSpendSource:  z.enum(["default", "pay_yourself_first"]).optional(),
  /** Line items behind safeToSpendCents (2026-07-13) — the mobile mirror of
   *  the web hero's tap-to-see-the-math breakdown. Optional: older servers
   *  omit it (and it's omitted alongside the three fields above when the
   *  safe-to-spend computation degrades) — hide the affordance when absent. */
  safeToSpendBreakdown: z.discriminatedUnion("kind", [
    z.object({
      kind:               z.literal("default"),
      incomeCents:        z.number(),
      spentCents:         z.number(),
      upcomingBillsCents: z.number(),
      earmarkedCents:     z.number(),
    }),
    z.object({
      kind:               z.literal("pyf"),
      incomeCents:        z.number(),
      savingsTargetCents: z.number(),
      availableCents:     z.number(),
      spentCents:         z.number(),
    }),
  ]).optional(),
  topCategories: z.array(z.object({
    categoryId:    z.string(),
    name:          z.string(),
    icon:          z.string().nullable(),
    color:         z.string().nullable(),
    spentCents:    z.number(),
    budgetedCents: z.number(),
  })),
  recentTransactions: z.array(transactionSchema),
  accounts:           z.array(mobileDashboardAccountSchema),
  hasCoach:           z.boolean(),
  /** Current-month online-vs-in-store spend split (Plaid payment_channel,
   *  migration 0140). Optional/omitted when there's no channel data yet
   *  (older synced rows, manual-only accounts) — hide the card when absent. */
  channelBreakdown: z.object({
    onlineCents:  z.number(),
    inStoreCents: z.number(),
  }).optional(),
});

// ── Client's connected coach (GET /api/coach/mine) ─────────────────────────

/** Same privacy reduction as the directory: first name + last initial only. */
export const coachMineResponseSchema = z.object({
  coach: z.object({
    id:          z.string(),
    firstName:   z.string(),
    lastInitial: z.string(),
    bio:         z.string(),
    specialties: z.array(z.string()),
    bookingUrl:  z.string(),
    avatarUrl:   z.string().nullable(),
    connectedAt: z.string(),
  }).nullable(),
});

// ── Budget methods (Plan Ahead onboarding + coach surfaces) ─────────────────
// budgetMethodSchema is declared above the Monthly-reports section (first use).

export const budgetSetupStatusSchema = z.enum(["not_started", "in_progress", "on_track", "over_budget", "needs_attention"]);

/** GET /api/onboarding/fixed-bills — recurring charges detected from the
 *  ledger (Plaid streams + heuristic), candidate fixed bills. */
export const detectedFixedBillSchema = z.object({
  id:                 z.string(),
  merchantName:       z.string(),
  amountCents:        z.number(),
  inferredDueDay:     z.number().nullable(),
  sourceAccountLast4: z.string().nullable(),
  confidence:         z.enum(["high", "medium"]),
});
export const detectedFixedBillsResponseSchema = z.object({
  bills: z.array(detectedFixedBillSchema),
});

export const fixedBillSchema = z.object({
  merchantName: z.string(),
  amountCents:  z.number(),
  dueDay:       z.number().nullable(),
});

export const sinkingFundSchema = z.object({
  name:                     z.string(),
  monthlyContributionCents: z.number(),
  annualTargetCents:        z.number(),
  savedToDateCents:         z.number(),
});

/** GET /api/onboarding/daytoday-average */
export const daytodayAverageResponseSchema = z.object({
  averageCents:   z.number(),
  /** Oldest → newest of the last 3 full calendar months. */
  monthBreakdown: z.array(z.object({ month: z.string(), spentCents: z.number() })),
});

/** GET /api/onboarding/summary */
export const onboardingSummaryResponseSchema = z.object({
  monthlyIncomeCents:  z.number().nullable(),
  /** True when the income is synced from the (household-summed) profile
   *  take-home — the income input renders read-only with a "change it in
   *  Settings" note. `.optional()` for app builds that predate it. */
  incomeSyncedFromProfile: z.boolean().optional(),
  fixedTotalCents:     z.number(),
  daytodayBudgetCents: z.number(),
  sinkingTotalCents:   z.number(),
  /** Null when income is unknown — UI shows totals without percentages. */
  remainderCents: z.number().nullable(),
  fixedPct:       z.number().nullable(),
  daytodayPct:    z.number().nullable(),
  sinkingPct:     z.number().nullable(),
  remainderPct:   z.number().nullable(),
  coachConnected: z.boolean(),
});

/** Zero-based roster rollup — present only when method === 'zero_based'. */
export const clientZeroBasedSummarySchema = z.object({
  monthlyIncomeCents:    z.number().nullable(),
  categoryCount:         z.number(),
  categoriesOverBudget:  z.number(),
  largestOverrun:        z.object({ name: z.string(), overCents: z.number() }).nullable(),
  /** Top-3 groups by budgeted amount — drives the client-card mini-bars. */
  topGroups:             z.array(z.object({
    group:       z.string(),
    budgetCents: z.number(),
    spentCents:  z.number(),
  })),
});

export const fiftyThirtyTwentyBucketSchema = z.enum(["needs", "wants", "savings"]);

/** 50/30/20 roster rollup — present only when method === 'fifty_thirty_twenty'.
 *  Actual percentages are of monthly income; null income → null pcts. */
export const clientFiftyThirtyTwentySummarySchema = z.object({
  monthlyIncomeCents: z.number().nullable(),
  needsTargetPct:     z.number(),
  wantsTargetPct:     z.number(),
  savingsTargetPct:   z.number(),
  needsActualPct:     z.number().nullable(),
  wantsActualPct:     z.number().nullable(),
  savingsActualPct:   z.number().nullable(),
  /** Bucket with the largest |actual − target| delta, null when no income. */
  mostOffTargetBucket: fiftyThirtyTwentyBucketSchema.nullable(),
});

export const pyfTargetTypeSchema = z.enum(["fixed_amount", "percentage"]);
/** 'partial' added 2026-08-18. Mobile re-exports these as TYPES only (no
 *  runtime parse), so an older build hits its final `else` branch and shows the
 *  "status unknown" copy rather than crashing — a graceful degrade, not a break. */
export const pyfTransferStatusSchema = z.enum(["detected", "partial", "not_detected", "untrackable"]);

/** Which income a savings target is a share of. `take_home` is the default and
 *  the only meaning any pre-2026-08-20 setup has; `gross` additionally counts
 *  the employee's own pre-tax deferrals toward the target. Mirrors
 *  SAVINGS_BASES (lib/budget-methods/savings-basis) — keep the two in step. */
export const savingsBasisSchema = z.enum(["take_home", "gross"]);

/** PYF roster rollup — present only when method === 'pay_yourself_first'.
 *  savingsTargetPct is computed (target ÷ income); null when income unknown. */
export const clientPayYourselfFirstSummarySchema = z.object({
  monthlyIncomeCents:       z.number().nullable(),
  savingsTargetCents:       z.number(),
  savingsTargetPct:         z.number().nullable(),
  availableToSpendCents:    z.number(),
  spentThisMonthCents:      z.number(),
  /** Best-effort detection — false also covers 'untrackable' (no savings
   *  account connected); the detail panel carries the full status. */
  savingsTransferDetected:  z.boolean(),
  flaggedTransactionsCount: z.number(),
});

export const customTargetTypeSchema = z.enum(["fixed_amount", "percentage", "untargeted"]);
export const customColorRampSchema  = z.enum(["teal", "amber", "coral", "purple", "pink", "blue", "green", "gray"]);
export const customMappingSourceSchema = z.enum(["manual", "ai", "rule", "override-recat"]);

/** Custom roster rollup — present only when method === 'custom'. Bucket
 *  names are the coach's own; deltas compare month actual vs the client's
 *  effective $ target (untargeted buckets are excluded from over/under). */
export const clientCustomSummarySchema = z.object({
  templateName:       z.string(),
  bucketCount:        z.number(),
  bucketsOverTarget:  z.number(),
  bucketsUnderTarget: z.number(),
  mostOffTargetBucket: z.object({
    name:       z.string(),
    deltaCents: z.number(),
    /** Δ as % of the target; null when the target is 0. */
    deltaPct:   z.number().nullable(),
  }).nullable(),
  /** Top 3 buckets by target $ — drives the client-card mini-cards. */
  topBuckets: z.array(z.object({
    name:        z.string(),
    colorRamp:   customColorRampSchema,
    targetCents: z.number().nullable(),
    actualCents: z.number(),
  })),
});

/** Envelope roster rollup — present only when method === 'envelope'. All
 *  balances are DERIVED live (funded + carry_in − netSpend) per the
 *  never-persist-a-computed-balance invariant; carry totals may be NEGATIVE
 *  (strict carry semantics). */
export const clientEnvelopeSummarySchema = z.object({
  envelopeCount:        z.number(),
  fundedTotalCents:     z.number(),
  /** Net carry into the current month across envelopes — may be negative. */
  carryInTotalCents:    z.number(),
  spentThisMonthCents:  z.number(),
  /** funded + carryIn − spent across envelopes — may be negative. */
  remainingTotalCents:  z.number(),
  /** Envelopes whose net month spend exceeds (funded + carry_in) × 1.05. */
  envelopesOverBudget:  z.number(),
  /** Top-3 envelopes by funded $ — drives the client-card mini-bars. */
  topEnvelopes: z.array(z.object({
    name:           z.string(),
    availableCents: z.number(),
    spentCents:     z.number(),
  })),
});

/** Per-client rollup on the coach roster. `planAhead` / `zeroBased` /
 *  `fiftyThirtyTwenty` / `custom` / `payYourselfFirst` / `envelope` are
 *  present only for their own method — the shape supports future methods
 *  without breaking the contract. */
export const clientBudgetSummarySchema = z.object({
  method:           budgetMethodSchema.nullable(),
  setupComplete:    z.boolean(),
  setupCompletedAt: z.string().nullable(),
  status:           budgetSetupStatusSchema,
  planAhead: z.object({
    fixedTotalCents:     z.number(),
    daytodayBudgetCents: z.number(),
    daytodayActualCents: z.number(),
    sinkingTotalCents:   z.number(),
    remainderCents:      z.number().nullable(),
  }).optional(),
  zeroBased: clientZeroBasedSummarySchema.optional(),
  fiftyThirtyTwenty: clientFiftyThirtyTwentySummarySchema.optional(),
  custom: clientCustomSummarySchema.optional(),
  payYourselfFirst: clientPayYourselfFirstSummarySchema.optional(),
  envelope: clientEnvelopeSummarySchema.optional(),
});

/** GET /api/coach/clients/[clientId]/budget-setup — method-aware detail. */
export const clientBudgetSetupResponseSchema = z.object({
  method:             budgetMethodSchema,
  setupCompletedAt:   z.string().nullable(),
  monthlyIncomeCents: z.number().nullable(),
  planAhead: z.object({
    fixedTotalCents:     z.number(),
    fixedBills:          z.array(fixedBillSchema),
    daytodayBudgetCents: z.number(),
    daytodayActualCents: z.number(),
    sinkingTotalCents:   z.number(),
    sinkingFunds:        z.array(sinkingFundSchema),
    remainderCents:      z.number().nullable(),
  }).optional(),
  zeroBased: z.object({
    incomeAssignedCents: z.number(),
    categories: z.array(z.object({
      id:          z.string(),
      name:        z.string(),
      group:       z.string(),
      budgetCents: z.number(),
      spentCents:  z.number(),
    })),
    categoriesOverBudget: z.number(),
  }).optional(),
  fiftyThirtyTwenty: z.object({
    buckets: z.array(z.object({
      bucket:      fiftyThirtyTwentyBucketSchema,
      targetPct:   z.number(),
      targetCents: z.number().nullable(),
      actualCents: z.number(),
      actualPct:   z.number().nullable(),
    })),
    /** Current-month spend with no bucket yet (awaiting AI/manual review). */
    unmappedCount: z.number(),
  }).optional(),
  /** Custom-method detail: the client's SNAPSHOT buckets (full shape so the
   *  coach's per-client override editor can prefill) with month actuals. */
  custom: z.object({
    templateName:        z.string(),
    templateDescription: z.string().nullable(),
    buckets: z.array(z.object({
      id:                  z.string(),
      name:                z.string(),
      description:         z.string().nullable(),
      targetType:          customTargetTypeSchema,
      targetValue:         z.number().nullable(),
      exampleTransactions: z.array(z.string()),
      colorRamp:           customColorRampSchema,
      sortOrder:           z.number(),
      archived:            z.boolean(),
      /** Client's effective $ target (personalized > coach-derived). */
      targetCents: z.number().nullable(),
      actualCents: z.number(),
    })),
    unmappedCount: z.number(),
  }).optional(),
  /** PYF detail: target/available/spent plus the open flagged-transaction
   *  list — the coach's agenda items. .optional() per the mobile
   *  backward-compat rule. */
  payYourselfFirst: z.object({
    savingsTargetType:     pyfTargetTypeSchema,
    savingsTargetValue:    z.number(),
    savingsTargetCents:    z.number(),
    savingsTargetPct:      z.number().nullable(),
    availableToSpendCents: z.number(),
    spentThisMonthCents:   z.number(),
    transferStatus:        pyfTransferStatusSchema,
    transferDetectedDate:  z.string().nullable(),
    /** Running total toward the target this month. Optional (additive). */
    transferSavedCents:    z.number().optional(),
    flaggedTransactions: z.array(z.object({
      transactionId: z.string(),
      merchant:      z.string(),
      amountCents:   z.number(),
      date:          z.string(),
      flaggedAt:     z.string(),
    })),
    /** Coaching cue: 60+ days on PYF with the transfer detected 2+ months in
     *  a row — a good time to introduce a more structured method. */
    upgradeCue: z.boolean(),
  }).optional(),
  /** Envelope detail: per-envelope funded/carry/spent/remaining (all balances
   *  derived live — never persisted) plus the unmapped review count.
   *  .optional() per the mobile backward-compat rule. */
  envelope: z.object({
    envelopes: z.array(z.object({
      id:             z.string(),
      name:           z.string(),
      fundedCents:    z.number(),
      /** May be NEGATIVE — strict carry semantics. */
      carryInCents:   z.number(),
      availableCents: z.number(),
      spentCents:     z.number(),
      remainingCents: z.number(),
    })),
    fundedTotalCents:    z.number(),
    carryInTotalCents:   z.number(),
    spentThisMonthCents: z.number(),
    remainingTotalCents: z.number(),
    /** Current-month spend with no envelope yet (awaiting AI/manual review). */
    unmappedCount: z.number(),
  }).optional(),
  /** Per-client method override on the coach connection (null = none).
   *  .optional() per the mobile backward-compat rule. */
  methodOverride:     budgetMethodSchema.nullable().optional(),
  recentSessionNotes: z.array(z.object({ date: z.string(), text: z.string() })),
  lastTransactionAt:  z.string().nullable(),
});

// ── Budget methods (Sprint 2: coach methodology settings + zero-based) ──────

/** GET/POST /api/coach/settings/methodology */
export const coachMethodologySettingsResponseSchema = z.object({
  defaultBudgetMethod: budgetMethodSchema,
  allowClientChoice:   z.boolean(),
  /** Methods currently open for new setup (flag-filtered, display order). */
  availableMethods:    z.array(budgetMethodSchema),
});

/** GET /api/coach/onboarding/progress — post-approval checklist state.
 *  snake_case wire fields mirror the coach_onboarding_progress columns. */
export const coachOnboardingProgressResponseSchema = z.object({
  step_methodology_set:         z.boolean(),
  step_custom_template_created: z.boolean(),
  step_first_client_invited:    z.boolean(),
  step_first_session_note:      z.boolean(),
  completed_at:                 z.string().nullable(),
  /** False once completed or dismissed (or for coaches approved before the
   *  checklist existed) — clients render nothing when false. */
  should_show:                  z.boolean(),
  /** True when the "Create your custom template" step applies (the coach's
   *  method is custom, or their application said custom and no active
   *  template exists yet). */
  custom_step_applicable:       z.boolean(),
});

/** POST /api/coach/clients/[clientId]/budget-method */
export const clientBudgetMethodUpdateResponseSchema = z.object({
  updated:      z.boolean(),
  /** True when forceReset cleared the client's existing setup. */
  setupReset:   z.boolean(),
  budgetMethod: budgetMethodSchema,
});

/** GET /api/onboarding/method — the consumer method picker. */
export const methodPickerResponseSchema = z.object({
  methods: z.array(z.object({
    method:      budgetMethodSchema,
    name:        z.string(),
    description: z.string(),
    goodFor:     z.string(),
    /** False = locked card (custom without a qualifying coach, or a future
     *  not-yet-implemented method). */
    available:   z.boolean(),
    /** Why the method is locked — set only when available is false. Stable
     *  values: 'requires_coach' (no active coach) | 'no_coach_template'
     *  (coached, but the coach has no active custom template). Optional so
     *  app builds that predate it degrade to the generic locked card. */
    unavailableReason: z.enum(["requires_coach", "no_coach_template"]).nullable().optional(),
  })),
  /** The coach's default when connected with client choice on — the picker
   *  highlights it as "Your coach recommends this". */
  coachRecommended: budgetMethodSchema.nullable(),
});

// ── Semantic transaction search (method-scoped — Gap 9) ─────────────────────

/** One semantic-search hit, hydrated from the ledger and tagged with the
 *  method context from the Vectorize metadata. */
export const transactionSearchResultSchema = z.object({
  id:           z.string(),
  date:         z.string(),
  name:         z.string(),
  merchantName: z.string().nullable(),
  amountCents:  z.number().int(),
  pending:      z.boolean(),
  notes:        z.string().nullable(),
  category:     z.object({ name: z.string(), icon: z.string(), color: z.string() }).nullable(),
  account:      z.object({ name: z.string(), mask: z.string().nullable() }).nullable(),
  /** Vectorize similarity score (0–1, higher = closer). Exact-leg hits
   *  (constraint-verified SQL matches, 2026-07-14) are pinned to 1. */
  score:        z.number(),
  /** The budget method the hit was indexed under — null for unmapped /
   *  pre-method rows. Drives the method pill. */
  budgetMethod:     budgetMethodSchema.nullable().optional(),
  /** The method bucket/category name from the embedding metadata. */
  bucketOrCategory: z.string().nullable().optional(),
  /** Which search leg produced the hit (2026-07-14 smart pipeline):
   *  semantic = Vectorize, exact = constraint/keyword SQL, both. Absent =
   *  older server. */
  source: z.enum(["semantic", "exact", "both"]).optional(),
});

/** What the smart pipeline understood from the query (2026-07-14) — lets
 *  clients render "June · over $50" chips. All bounds inclusive; amounts are
 *  ABSOLUTE cents (direction carries the sign). Absent = older server. */
export const transactionSearchIntentSchema = z.object({
  semanticText:   z.string(),
  dateFrom:       z.string().nullable(),
  dateTo:         z.string().nullable(),
  amountMinCents: z.number().int().nullable(),
  amountMaxCents: z.number().int().nullable(),
  direction:      z.enum(["spend", "income"]).nullable(),
  source:         z.enum(["deterministic", "ai"]),
});

/** POST /api/app/transactions/search */
export const transactionSearchResponseSchema = z.object({
  query:        z.string(),
  /** The caller's resolved method the search was scoped to (null = no
   *  setup → unscoped search). */
  method:       budgetMethodSchema.nullable(),
  transactions: z.array(transactionSearchResultSchema),
  intent:       transactionSearchIntentSchema.optional(),
});

// ── Budget methods (Sprint 5: customer-initiated method change) ─────────────

/** GET /api/budget-method — the consumer's own "Budget method" settings card. */
export const budgetMethodSettingsResponseSchema = z.object({
  method:           budgetMethodSchema.nullable(),
  /** Methodology-neutral display name (BUDGET_METHOD_INFO), null pre-pick. */
  methodName:       z.string().nullable(),
  methodDescription: z.string().nullable(),
  setupCompletedAt: z.string().nullable(),
  /** False = the coach manages the client's method; the change UI is
   *  replaced by a "bring it up with your coach" message. */
  allowClientChoice: z.boolean(),
  coachName:        z.string().nullable(),
  /** Household partner view (Gap 2): true when the caller follows their
   *  household owner's budget — the change UI is replaced by a "managed by
   *  [owner]" message. Optional so an app build that ships before the
   *  server deploy degrades instead of failing parse. */
  isSharedBudget: z.boolean().optional(),
  sharedBudgetOwnerName: z.string().nullable().optional(),
  /** Method-aware page framing: expected monthly income from the active
   *  setup row, for method bands that show plan-vs-income. Optional so an
   *  app build that ships before the server deploy degrades instead of
   *  failing parse. */
  monthlyIncomeCents: z.number().int().nullable().optional(),
  /** Plan-ahead (three buckets) plan totals — present only when the
   *  resolved method is plan_ahead with a completed setup. Drives the
   *  budget screen's bucket band on mobile (web reads method_data
   *  server-side). */
  planAhead: z
    .object({
      fixedTotalCents:     z.number().int().nonnegative(),
      daytodayBudgetCents: z.number().int().nonnegative(),
      sinkingTotalCents:   z.number().int().nonnegative(),
    })
    .optional(),
  /** PYF savings target — present only when the resolved method is
   *  pay_yourself_first with a completed setup (goals-screen tie-in). */
  payYourselfFirst: z
    .object({
      savingsTargetCents: z.number().int().nonnegative(),
    })
    .optional(),
});

/** GET /api/analytics/method-lens — current-month spending in the caller's
 *  budget method's own terms (mobile mirror of the /app/analytics lens
 *  card). `lens: null` for zero-based/custom (their method dashboards
 *  already itemize per bucket) and for users without a completed setup. */
export const methodLensResponseSchema = z.object({
  lens: z
    .object({
      method:     budgetMethodSchema,
      methodName: z.string(),
      /** fifty_thirty_twenty only. */
      buckets: z
        .array(
          z.object({
            bucket:      z.enum(["needs", "wants", "savings"]),
            targetPct:   z.number().int(),
            targetCents: z.number().int().nullable(),
            actualCents: z.number().int(),
            actualPct:   z.number().int().nullable(),
          }),
        )
        .optional(),
      unmappedCents: z.number().int().optional(),
      /** plan_ahead only. */
      planAhead: z
        .object({
          fixedBudgetCents:    z.number().int(),
          daytodayBudgetCents: z.number().int(),
          sinkingBudgetCents:  z.number().int(),
          fixedActualCents:    z.number().int(),
          daytodayActualCents: z.number().int(),
        })
        .optional(),
      /** pay_yourself_first only. */
      payYourselfFirst: z
        .object({
          savingsTargetCents:    z.number().int(),
          availableToSpendCents: z.number().int(),
          spentCents:            z.number().int(),
        })
        .optional(),
    })
    .nullable(),
});

/** POST /api/budget-method/change — archive current setup, start the new
 *  method. Stable error code: `coach_controls_method` (403). */
export const budgetMethodChangeResponseSchema = z.object({
  /** The setup row this change archived — null when there was none. */
  archivedSetupId:           z.string().nullable(),
  newSetupId:                z.string(),
  /** True when a completed prior setup exists for the NEW method — the
   *  client is offered a restore before onboarding. */
  hasPriorSetupForNewMethod: z.boolean(),
  /** Restore-offer interstitial when restorable, else the method's
   *  onboarding flow. */
  redirectTo:                z.string(),
});

/** POST /api/budget-method/initialize — existing-user migration: creates the
 *  budget_setup row (completed_at NULL) from the /app/welcome-back
 *  interstitial. Same gating/stable codes as POST /api/onboarding/method
 *  (`method_unavailable`, `method_locked`, `already_complete`). */
export const budgetMethodInitializeResponseSchema = z.object({
  setupId:    z.string(),
  /** The selected method's onboarding flow. */
  redirectTo: z.string(),
});

/** POST /api/budget-method/restore — un-archive a prior setup. Stable error
 *  codes: `not_found`, `not_restorable`, `method_mismatch`,
 *  `already_complete`. */
export const budgetMethodRestoreResponseSchema = z.object({
  restored:     z.boolean(),
  budgetMethod: budgetMethodSchema,
  /** Transactions dated in [gapStart, gapEnd] were mapped (if at all) under
   *  the abandoned method and are flagged for review on the dashboard. */
  gapStart:     z.string(),
  gapEnd:       z.string(),
  redirectTo:   z.string(),
});

/** GET /api/budget-method/restorable — the restore-offer interstitial's data
 *  (mobile mirror of what /app/onboarding/[method]/restore-offer renders
 *  server-side). `restorable` is null when the caller's ACTIVE setup has no
 *  client-restorable archived predecessor for the same method. */
export const budgetMethodRestorableResponseSchema = z.object({
  /** The active (incomplete) setup's method the offer applies to — null when
   *  there is no active setup (the offer doesn't apply). */
  method: budgetMethodSchema.nullable(),
  restorable: z.object({
    /** budget_setup row id — POST /api/budget-method/restore body. */
    archivedSetupId: z.string(),
    archivedAt:      z.string(),
    /** Pre-built one-line recap of the archived setup (method-specific). */
    summaryLine:     z.string(),
    /** Custom only: the coach's template has changed/gone since the archive —
     *  the snapshot still works but may look different. */
    templateWarning: z.boolean(),
  }).nullable(),
});

/** GET /api/onboarding/zero-based/categories — resume support. */
export const zeroBasedSetupStateResponseSchema = z.object({
  monthlyIncomeCents: z.number().nullable(),
  /** Synced from the (household-summed) profile take-home — income input is
   *  read-only in the flow. `.optional()` for older app builds. */
  incomeSyncedFromProfile: z.boolean().optional(),
  categories: z.array(z.object({
    name:               z.string(),
    group:              z.string(),
    monthlyBudgetCents: z.number(),
    sortOrder:          z.number(),
  })),
});

/** Bucket → goal/debt link summary shape (migration 0099) — rides on the
 *  envelope + zero-based summary payloads per bucket. */
export const methodBucketLinkedTargetSchema = z.object({
  kind:      z.enum(["debt", "goal"]),
  id:        z.string(),
  name:      z.string(),
  applyMode: z.enum(["full", "fixed", "principal"]),
});

/** POST /api/settings/budget/method-links — created/replaced link id, plus
 *  the current-month back-apply outcome (transactions already mapped into
 *  the bucket applied at link time). Optional so older app builds degrade. */
export const methodBucketLinkSaveResponseSchema = z.object({
  id:               z.string(),
  backAppliedCount: z.number().int().optional(),
  backAppliedCents: z.number().int().optional(),
});

/** GET /api/zero-based/summary — the zero-based dashboard payload. */
export const zeroBasedSummaryResponseSchema = z.object({
  monthlyIncomeCents:  z.number().nullable(),
  incomeReceivedCents: z.number(),
  incomeAssignedCents: z.number(),
  categories: z.array(z.object({
    id:             z.string(),
    name:           z.string(),
    group:          z.string(),
    budgetCents:    z.number(),
    spentCents:     z.number(),
    remainingCents: z.number(),
    /** Standing sort position within the group — drives the inline reorder
     *  affordance. `.optional()` so app builds that predate it keep parsing. */
    sortOrder:      z.number().optional(),
    /** Goal/debt the category is linked to (migration 0099): transactions
     *  mapped in auto-apply to it. null/absent = not linked. `.optional()`
     *  so app builds that predate it keep parsing. */
    linkedTarget:   methodBucketLinkedTargetSchema.nullable().optional(),
  })),
  /** Current-month spend with no category yet (confidence < 0.7 or AI off). */
  unmapped: z.array(z.object({
    id:          z.string(),
    merchant:    z.string(),
    amountCents: z.number(),
    date:        z.string(),
  })),
});

/** GET /api/onboarding/envelope/envelopes — resume support (Sprint 7). */
export const envelopeSetupStateResponseSchema = z.object({
  monthlyIncomeCents: z.number().nullable(),
  /** Synced from the (household-summed) profile take-home — income input is
   *  read-only in the flow. `.optional()` for older app builds. */
  incomeSyncedFromProfile: z.boolean().optional(),
  envelopes: z.array(z.object({
    name:                z.string(),
    color:               z.string().nullable(),
    monthlyFundingCents: z.number(),
    sortOrder:           z.number(),
  })),
});

/** GET /api/envelope/summary — the envelope dashboard payload (Sprint 7).
 *  availableCents = fundedCents + carryInCents (carry MAY BE NEGATIVE —
 *  strict envelope semantics); spentCents is the NET mapped month spend
 *  (refunds reduce it); remainingCents = available − spent. carry_out is
 *  never stored or sent — it is always derived. */
export const envelopeSummaryResponseSchema = z.object({
  month:              z.string(),
  monthlyIncomeCents: z.number().nullable(),
  fundedTotalCents:   z.number(),
  envelopes: z.array(z.object({
    id:             z.string(),
    name:           z.string(),
    color:          z.string().nullable(),
    fundedCents:    z.number(),
    carryInCents:   z.number(),
    availableCents: z.number(),
    spentCents:     z.number(),
    remainingCents: z.number(),
    /** STANDING monthly funding (≠ fundedCents, the month's frozen ledger
     *  snapshot) — what the inline edit affordance edits; changes apply from
     *  next month. `.optional()` so app builds that predate it keep parsing. */
    monthlyFundingCents: z.number().optional(),
    /** Goal/debt the envelope is linked to (migration 0099): transactions
     *  mapped in auto-apply to it. null/absent = not linked. `.optional()`
     *  so app builds that predate it keep parsing. */
    linkedTarget:   methodBucketLinkedTargetSchema.nullable().optional(),
  })),
  /** Current-month spend with no envelope yet (confidence < 0.7 or AI off). */
  unmapped: z.array(z.object({
    id:          z.string(),
    merchant:    z.string(),
    amountCents: z.number(),
    date:        z.string(),
  })),
});

/** GET /api/method-links — ledger-category→bucket links for the budget's
 *  resolved method (migration 0098). method null = non-mapping method (PYF /
 *  plan-ahead / no setup); links is then always empty. */
export const methodLinksResponseSchema = z.object({
  method: z.enum(["zero_based", "fifty_thirty_twenty", "custom", "envelope"]).nullable(),
  links: z.array(z.object({
    categoryId: z.string(),
    /** envelope id / zero-based category id / custom bucket id /
     *  'needs'|'wants'|'savings'. */
    targetId:   z.string(),
  })),
});

/** POST /api/method-links — backApplied = current-month unmapped
 *  transactions of the category filled at creation time. */
export const methodLinkSaveResponseSchema = z.object({
  saved:       z.boolean(),
  backApplied: z.number(),
});

/** POST /api/coach/clients/[clientId]/nudge — `reason` is a stable code. */
export const setupNudgeResponseSchema = z.object({
  sent:   z.boolean(),
  reason: z.enum(["rate_limited"]).optional(),
});

/**
 * Sponsored client seats (2026-06-12 repricing). Usage block returned by
 * GET /api/coach/seats and by the sponsor/revoke mutations.
 */
export const coachSeatUsageSchema = z.object({
  plan:           z.enum(["starter", "growth", "pro"]).nullable(),
  includedSeats:  z.number().int(),
  activeSeats:    z.number().int(),
  overageSeats:   z.number().int(),
  overageUnitUsd: z.number(),
  canSponsorMore: z.boolean(),
  /** True when on a trial AND the next seat would be overage — overage seats
   *  can't be added until the trial converts. Optional (older clients degrade). */
  overageBlockedByTrial: z.boolean().optional(),
});

/** POST/DELETE /api/coach/clients/[clientId]/sponsorship. */
export const sponsorshipMutationResponseSchema = z.object({
  sponsored: z.boolean(),
  usage:     coachSeatUsageSchema,
});

/** Coach homework assignment (migration 0102) — coach + client surfaces. */
export const assignmentSchema = z.object({
  id:          z.string(),
  coachId:     z.string(),
  clientId:    z.string(),
  title:       z.string(),
  body:        z.string().nullable(),
  dueDate:     z.string().nullable(),
  status:      z.enum(["open", "done", "dismissed"]),
  clientNote:  z.string().nullable(),
  completedAt: z.string().nullable(),
  createdAt:   z.string(),
  updatedAt:   z.string(),
});

/** GET /api/coach/clients/[clientId]/assignments + GET /api/assignments. */
export const assignmentsResponseSchema = z.object({
  assignments: z.array(assignmentSchema),
});

/** Coach discussion point (migration 0115) — a session-prep 🔖 flag on one
 *  client item. Coach-private (like session notes); `label`/`detail` are
 *  display snapshots taken at flag time. */
export const discussionPointSchema = z.object({
  id:        z.string(),
  itemType:  z.enum(["category", "transaction"]),
  itemId:    z.string(),
  label:     z.string(),
  detail:    z.string().nullable(),
  createdAt: z.string(),
});

/** GET/PUT/DELETE /api/coach/clients/[clientId]/discussion-points. */
export const discussionPointsResponseSchema = z.object({
  points: z.array(discussionPointSchema),
});

/** Client-side sponsorship state (folded into billing surfaces). */
export const clientSponsorshipSchema = z.object({
  status:    z.enum(["active", "revoked", "lapsed"]),
  coachName: z.string().nullable(),
  endedAt:   z.string().nullable(),
  covering:  z.boolean(),
});

/** GET /api/onboarding/fifty-thirty-twenty/categories — resume support. */
export const fiftyThirtyTwentySetupStateResponseSchema = z.object({
  monthlyIncomeCents: z.number().nullable(),
  /** Synced from the (household-summed) profile take-home — income input is
   *  read-only in the flow. `.optional()` for older app builds. */
  incomeSyncedFromProfile: z.boolean().optional(),
  needsTargetPct:     z.number(),
  wantsTargetPct:     z.number(),
  savingsTargetPct:   z.number(),
  categories: z.array(z.object({
    bucket:    fiftyThirtyTwentyBucketSchema,
    name:      z.string(),
    sortOrder: z.number(),
  })),
});

/** GET /api/fifty-thirty-twenty/summary — the 50/30/20 dashboard payload.
 *  $ targets are derived from income × stored pct at read time (never
 *  persisted), so an income change is reflected immediately. */
export const fiftyThirtyTwentySummaryResponseSchema = z.object({
  monthlyIncomeCents: z.number().nullable(),
  totalSpentCents:    z.number(),
  buckets: z.array(z.object({
    bucket:      fiftyThirtyTwentyBucketSchema,
    targetPct:   z.number(),
    /** Null when income is unknown — UI shows percentages only. */
    targetCents: z.number().nullable(),
    actualCents: z.number(),
    /** Actual spend as % of monthly income; null when income is unknown. */
    actualPct:   z.number().nullable(),
  })),
  /** Recent current-month transactions (newest first, capped) with their
   *  bucket pill; bucket null = awaiting AI/manual review. */
  transactions: z.array(z.object({
    id:          z.string(),
    merchant:    z.string(),
    amountCents: z.number(),
    date:        z.string(),
    bucket:      fiftyThirtyTwentyBucketSchema.nullable(),
    /** 'pfc' (migration 0141) — Plaid's own classifier, applied via a static
     *  needs/wants map when Plaid's confidence_level is VERY_HIGH, skipping
     *  the AI call for that transaction. */
    source:      z.enum(["manual", "ai", "rule", "pfc"]).nullable(),
  })),
});

// ── Budget methods (Sprint 6: Pay Yourself First) ───────────────────────────

/** GET /api/onboarding/pay-yourself-first/state — resume support. Target is
 *  null until the savings-target screen has been saved. */
export const payYourselfFirstSetupStateResponseSchema = z.object({
  monthlyIncomeCents: z.number().nullable(),
  /** Synced from the (household-summed) profile take-home — income input is
   *  read-only in the flow. `.optional()` for older app builds. */
  incomeSyncedFromProfile: z.boolean().optional(),
  savingsTarget: z.object({
    type:                  pyfTargetTypeSchema,
    value:                 z.number(),
    savingsTargetCents:    z.number(),
    availableToSpendCents: z.number(),
  }).nullable(),
});

// ── Budget targets editor (Gap 13: /app/settings/budget) ────────────────────

/** GET /api/settings/budget — the method-aware budget-targets edit state.
 *  Exactly one of the method blocks is non-null (matching `method`); the
 *  zero-based editor reads /api/zero-based/summary instead (it needs
 *  spent-this-month context). PYF redirects to the budget-method settings
 *  (the savings target is already editable there); custom is read-only
 *  (coach-managed structure). */
export const budgetTargetsStateResponseSchema = z.object({
  method:             budgetMethodSchema.nullable(),
  setupComplete:      z.boolean(),
  /** Household partner view (Gap 2): targets are read-only; the owner edits. */
  isPartnerView:      z.boolean(),
  ownerName:          z.string().nullable(),
  monthlyIncomeCents: z.number().nullable(),
  /** Where monthlyIncomeCents came from: 'profile' = synced from the
   *  (household-summed) take-home income in Settings — the income card is
   *  read-only and points there; 'setup' = the setup's own stored income
   *  (inline-editable). `.optional()` so app builds that predate it keep
   *  parsing (absent ⇒ old inline-edit behavior). */
  incomeSource: z.enum(["profile", "setup"]).nullable().optional(),
  planAhead: z.object({
    daytodayBudgetCents: z.number(),
    fixedBills: z.array(z.object({
      id:           z.string(),
      merchantName: z.string(),
      amountCents:  z.number(),
      dueDay:       z.number().nullable(),
    })),
    sinkingFunds: z.array(z.object({
      id:                       z.string(),
      name:                     z.string(),
      monthlyContributionCents: z.number(),
      annualTargetCents:        z.number(),
      savedToDateCents:         z.number(),
    })),
  }).nullable(),
  fiftyThirtyTwenty: z.object({
    needsTargetPct:   z.number(),
    wantsTargetPct:   z.number(),
    savingsTargetPct: z.number(),
    categories: z.array(z.object({
      id:        z.string(),
      bucket:    fiftyThirtyTwentyBucketSchema,
      name:      z.string(),
      sortOrder: z.number(),
    })),
  }).nullable(),
  /** Envelope post-setup editor state — funding edits affect FUTURE months
   *  only (the current month's ledger snapshot is frozen). `.optional()` so
   *  app builds that predate it keep parsing. */
  envelope: z.object({
    envelopes: z.array(z.object({
      id:                  z.string(),
      name:                z.string(),
      color:               customColorRampSchema.nullable(),
      monthlyFundingCents: z.number(),
      sortOrder:           z.number(),
      /** Goal/debt link (migration 0099) — `.optional()` for older builds. */
      linkedTarget:        methodBucketLinkedTargetSchema.nullable().optional(),
    })),
  }).nullable().optional(),
});

/** DELETE /api/settings/budget/zero-based/categories/[id] — Gap 13 deletion
 *  flow. `requiresConfirmation` comes back on the dry-run-style 409 when the
 *  category has current-month transactions and the body carried no decision. */
export const zeroBasedCategoryDeleteResponseSchema = z.object({
  deleted:              z.boolean(),
  transactionsRemapped: z.number(),
  transactionsOrphaned: z.number(),
});

/** GET /api/pay-yourself-first/summary — the PYF dashboard payload. The one
 *  number that matters is availableToSpendCents (always income − target,
 *  nothing else subtracted); transactions carry NO category/bucket metadata
 *  — the simplicity is the method. */
export const payYourselfFirstSummaryResponseSchema = z.object({
  monthlyIncomeCents:    z.number().nullable(),
  savingsTargetType:     pyfTargetTypeSchema,
  savingsTargetValue:    z.number(),
  savingsTargetCents:    z.number(),
  availableToSpendCents: z.number(),
  spentCents:            z.number(),
  remainingCents:        z.number(),
  /** Best-effort detection — 'untrackable' = no savings account connected
   *  ("status unknown" copy, never "not recorded"). */
  transferStatus:              pyfTransferStatusSchema,
  transferDetectedDate:        z.string().nullable(),
  transferDetectedAmountCents: z.number().nullable(),
  /** Running total moved toward savings this month, present in EVERY state so
   *  the UI can render "$1,083 of $1,531" instead of a bare not-detected.
   *  Optional — an older mobile build ignores it (CLAUDE.md additive rule). */
  transferSavedCents:          z.number().optional(),
  /** Which income the target is a share of. Absent on older servers = take_home.
   *  On 'gross' the target counts the employee's own 401(k)/HSA, so
   *  `transferSavedCents` includes `transferPretaxCents` — a client rendering a
   *  "you moved" figure must subtract it rather than relabel the total. */
  savingsTargetBasis:          savingsBasisSchema.optional(),
  /** Prorated employee 401(k)+HSA counted toward the target this month. Present
   *  only on the gross basis. Never includes the employer match. */
  transferPretaxCents:         z.number().optional(),
  transactions: z.array(z.object({
    id:          z.string(),
    merchant:    z.string(),
    amountCents: z.number(),
    date:        z.string(),
    flagged:     z.boolean(),
  })),
  flaggedCount: z.number(),
  /** 60-day upgrade prompt (dismissible, once): shown when eligible and not
   *  yet dismissed. hasCoach picks the CTA (ask coach vs explore methods). */
  upgradePrompt: z.object({
    eligible: z.boolean(),
    hasCoach: z.boolean(),
  }),
});

// ── Budget methods (Sprint 4: custom method) ────────────────────────────────

/** A coach-template bucket on the wire (builder + onboarding surfaces). */
export const customTemplateBucketSchema = z.object({
  id:                  z.string(),
  name:                z.string(),
  description:         z.string().nullable(),
  targetType:          customTargetTypeSchema,
  /** Cents when fixed_amount, integer % when percentage, null untargeted. */
  targetValue:         z.number().nullable(),
  exampleTransactions: z.array(z.string()),
  colorRamp:           customColorRampSchema,
  sortOrder:           z.number(),
  archived:            z.boolean(),
});

/** GET/POST /api/coach/settings/methodology/custom — the coach's template.
 *  `template` null = not created yet. POST echoes the saved template plus
 *  any non-blocking warnings (missing examples, similar bucket names). */
export const coachCustomTemplateResponseSchema = z.object({
  template: z.object({
    id:          z.string(),
    name:        z.string(),
    description: z.string().nullable(),
    isActive:    z.boolean(),
    buckets:     z.array(customTemplateBucketSchema),
  }).nullable(),
  warnings: z.array(z.string()).optional(),
});

/** GET /api/onboarding/custom/template — the coach's active template framed
 *  for the client's onboarding flow, plus resume state. */
export const customSetupStateResponseSchema = z.object({
  templateName:        z.string(),
  templateDescription: z.string().nullable(),
  coachName:           z.string().nullable(),
  monthlyIncomeCents:  z.number().nullable(),
  /** Synced from the (household-summed) profile take-home — income input is
   *  read-only in the flow. `.optional()` for older app builds. */
  incomeSyncedFromProfile: z.boolean().optional(),
  buckets:             z.array(customTemplateBucketSchema),
  /** Already-saved personalized targets (resume support). */
  existingTargets: z.array(z.object({
    bucketId:         z.string(),
    targetValueCents: z.number(),
  })),
});

/** GET /api/custom/summary — the custom dashboard payload. Buckets come from
 *  the client's snapshot (coach edits don't cascade), colors from the live
 *  template when the bucket still exists there (the one cascading field). */
export const customSummaryResponseSchema = z.object({
  templateName:       z.string(),
  monthlyIncomeCents: z.number().nullable(),
  totalSpentCents:    z.number(),
  /** Snapshot buckets the coach has since removed from the live template
   *  (Gap 11) — informational divergence banner when > 0. .optional() per
   *  the mobile backward-compat rule. */
  staleBucketCount:   z.number().optional(),
  /** Income minus all effective targets — the "unallocated" virtual bucket.
   *  Null when income is unknown. */
  unallocatedCents:   z.number().nullable(),
  buckets: z.array(z.object({
    bucketId:    z.string(),
    name:        z.string(),
    description: z.string().nullable(),
    colorRamp:   customColorRampSchema,
    /** Client's effective $ target (personalized > coach-derived). */
    targetCents: z.number().nullable(),
    actualCents: z.number(),
    txnCount:    z.number(),
    archived:    z.boolean(),
  })),
  /** Recent current-month transactions (newest first, capped) with their
   *  bucket pill; bucketId null = awaiting AI/manual review. */
  transactions: z.array(z.object({
    id:          z.string(),
    merchant:    z.string(),
    amountCents: z.number(),
    date:        z.string(),
    bucketId:    z.string().nullable(),
    source:      customMappingSourceSchema.nullable(),
  })),
});

/** POST /api/coach/clients/[clientId]/custom-template-override */
export const customTemplateOverrideResponseSchema = z.object({
  saved:           z.boolean(),
  /** True when the 30-day recategorization job was kicked off. */
  recategorizing:  z.boolean(),
});

/** POST /api/coach/clients/[clientId]/session-prep */
export const sessionPrepResponseSchema = z.object({
  headline:           z.string(),
  talkingPoints:      z.array(z.string()),
  suggestedQuestions: z.array(z.string()),
  wins:               z.array(z.string()),
  fromCache:          z.boolean(),
  /** Budget method the prep was framed in (UI badge). .optional() per the
   *  mobile backward-compat rule; null = client has no method yet. */
  method:             budgetMethodSchema.nullable().optional(),
});

// ── Coach: client roster (GET /api/coach/clients) ──────────────────────────

/** One connected client, enriched with the same health signals the web coach
 *  dashboard derives (app/(coach)/coach/page.tsx) — keep the math in lockstep. */
export const coachClientSchema = z.object({
  clientId:      z.string(),
  fullName:      z.string().nullable(),
  connectedAt:   z.string(),
  lastActiveAt:  z.string().nullable(),
  /** Worst Plaid item state across the client's connections. */
  plaidStatus:   z.enum(["healthy", "needs_reauth", "no_connection"]),
  /** Same enum + thresholds as the web ClientsTable (over budget = spent >
   *  110% of budgeted; needs_attention = Plaid re-auth required). */
  budgetHealth:  z.enum(["on_track", "over_budget", "needs_attention", "no_data"]),
  budgetedCents: z.number(),
  spentCents:    z.number(),
  /** Consumer subscription plan slug (free_trial|monthly|annual|legacy_free)
   *  or null when the client has no subscription row. */
  planTier:      z.string().nullable(),
  /** session_date of the coach's most recent session note for this client. */
  lastSessionAt: z.string().nullable(),
  /** Budget-method rollup (Sprint 1: Plan Ahead). Optional so app builds
   *  that shipped before the server deploy degrade instead of breaking. */
  budgetSummary: clientBudgetSummarySchema.optional(),
  /** When the client changed their own budget method and the coach hasn't
   *  dismissed the "review recommended" banner yet (Sprint 5). Null once
   *  reviewed or when never changed. .optional() per the mobile
   *  backward-compat rule. */
  methodChangedAt: z.string().nullable().optional(),
  /** When the client's subscription ended (Gap 5) — the coaching connection
   *  is soft-paused (data preserved) and the card shows a "Subscription
   *  ended" badge until they reactivate. .optional() per the mobile
   *  backward-compat rule. */
  subscriptionEndedAt: z.string().nullable().optional(),
  /** Household sharing (Gap 2): present when the client shares their budget
   *  with household members — the coach sees ONE client card with a
   *  "Household" badge, never a second card for the partner. .optional()
   *  per the mobile backward-compat rule. */
  household: z.object({
    hasPartner:  z.boolean(),
    partnerName: z.string().nullable(),
  }).optional(),
});
export const coachClientsResponseSchema = z.object({
  clients:          z.array(coachClientSchema),
  /** Count of the coach's session notes created in the trailing 7 days. */
  sessionsThisWeek: z.number(),
  /** Reserved for future pagination — rosters are returned whole today. */
  nextCursor:       z.string().nullable(),
});

/** GET /api/coach/clients/[clientId] — header card + latest-note preview.
 *  `latestNote` is null for admin-bypass viewers (session-note privacy
 *  boundary) and when no notes exist. */
export const coachClientDetailResponseSchema = z.object({
  client: coachClientSchema,
  latestNote: z.object({
    id:          z.string(),
    sessionDate: z.string(),
    /** First ~240 chars of the decrypted note body. */
    preview:     z.string(),
    createdAt:   z.string(),
  }).nullable(),
  /** True when the viewing coach actively sponsors this client's consumer
   *  subscription (sponsored seats, 2026-06-12). Optional so an app build
   *  shipping before the server deploy degrades gracefully. */
  sponsoredSeat: z.boolean().optional(),
  /** Seat usage snapshot for the sponsor toggle (optional — same reason). */
  seatUsage: coachSeatUsageSchema.optional(),
});

// ── Coach: session notes (GET/POST .../notes, PATCH/DELETE .../notes/[id]) ──

/** Coach-private session note (decrypted server-side; stored encrypted in
 *  compound-sessions). There is no `type` column — mobile derives the badge
 *  from the note's leading markdown heading by convention. */
export const sessionNoteSchema = z.object({
  id:          z.string(),
  clientId:    z.string(),
  note:        z.string(),
  sessionDate: z.string(), // YYYY-MM-DD
  createdAt:   z.string(),
  updatedAt:   z.string(),
});
export const sessionNotesResponseSchema = z.object({
  notes: z.array(sessionNoteSchema),
});
export const sessionNoteCreateResponseSchema = z.object({
  note: sessionNoteSchema,
});

// ── Coach: note summary (GET .../notes/[noteId]/summary) ───────────────────

/** AI recap of one session note (Workers AI, 24h KV cache per coach+note).
 *  null = no summary available (missing note / AI failure / budget) — UI
 *  renders nothing, never an error. */
export const noteSummaryResponseSchema = z.object({
  summary: z.string().nullable(),
});

// ── Spending insights (GET /api/insights/spending) ─────────────────────────

/** Deterministic anomaly/trend card for the mobile dashboard rail — current
 *  month vs the trailing 3-month average, computed server-side. Max 5. */
export const spendingInsightSchema = z.object({
  /** Stable per-month id for dismissal/dedup (e.g. "cat-up-<categoryId>"). */
  id:       z.string(),
  kind:     z.enum(["category_up", "category_down", "merchant_spike", "budget_pace"]),
  icon:     z.string(),
  headline: z.string(),
  body:     z.string(),
});
export const spendingInsightsResponseSchema = z.object({
  insights: z.array(spendingInsightSchema),
});

// ── Net-worth snapshots (GET /api/net-worth/snapshot) ──────────────────────

/** Latest two monthly snapshots so clients can render a vs-last-month trend.
 *  `current` is this calendar month's row (null until one is recorded).
 *  `history` (oldest→newest, up to 24 rows) is returned only when the
 *  request passes `?history=N` — the mobile net-worth screen's trend list. */
export const netWorthSnapshotsResponseSchema = z.object({
  current:  z.object({ month: z.string(), netWorthCents: z.number() }).nullable(),
  previous: z.object({ month: z.string(), netWorthCents: z.number() }).nullable(),
  history:  z.array(z.object({ month: z.string(), netWorthCents: z.number() })).optional(),
});

// ── Home value / AVM (property net-worth valuation) ───────────────────────

/** A single AVM estimate. Money is integer cents; `confidence` is 0..1 when
 *  the provider supplies one (RentCast does not — it reports a range instead),
 *  else null. `asOf` is the ISO instant the provider computed the value. */
export const homeValueEstimateSchema = z.object({
  valueCents:     z.number().int(),
  rangeLowCents:  z.number().int().nullable(),
  rangeHighCents: z.number().int().nullable(),
  confidence:     z.number().nullable(),
  asOf:           z.string(),
  provider:       z.string(),
});

/** POST /api/home-value/estimate — a preview of an address's value BEFORE the
 *  user commits to linking it (so they see the number first). Nothing persisted. */
export const homeValueEstimateResponseSchema = z.object({
  estimate: homeValueEstimateSchema,
});

/** The home-value linkage state of a property account. `linked` is false for a
 *  plain manual property with no AVM attached. All home-value fields are
 *  optional so an app build that ships before the server deploy degrades. */
export const homeValueLinkResponseSchema = z.object({
  accountId:        z.string(),
  linked:           z.boolean(),
  provider:         z.string().nullable().optional(),
  autoSync:         z.boolean().optional(),
  isManualOverride: z.boolean().optional(),
  lastSyncedAt:     z.string().nullable().optional(),
  currentBalanceCents: z.number().int().optional(),
  latestEstimate:   homeValueEstimateSchema.nullable().optional(),
});

// ── Coach session brief (GET /api/coach/clients/[clientId]/session-brief) ──

/** Mirrors `Brief` in lib/coach/session-brief.ts — the AI pre-session
 *  summary a coach sees before meeting a client. Amounts are cents. */
export const sessionBriefSchema = z.object({
  lastSessionDate:      z.string().nullable(),
  daysSinceLastSession: z.number().nullable(),
  budgetHealthScore:    z.number().nullable(),
  budgetHealthDelta:    z.number().nullable(),
  topInsight:           z.string(),
  categoryAlerts:       z.array(z.object({
    category:    z.string(),
    status:      z.enum(["over", "under"]),
    percentDiff: z.number(),
  })),
  goalProgress:         z.array(z.object({
    title:           z.string(),
    currentAmount:   z.number(),
    targetAmount:    z.number(),
    percentComplete: z.number(),
  })),
  recentWins:           z.array(z.string()),
  suggestedTopics:      z.array(z.string()),
});
export const sessionBriefResponseSchema = z.object({
  generatedAt: z.string(),
  fromCache:   z.boolean(),
  brief:       sessionBriefSchema,
});

// ── Inferred types (what the mobile client imports via `import type`) ──────────

export type AccountResponse        = z.infer<typeof accountSchema>;
export type AccountsResponse       = z.infer<typeof accountsResponseSchema>;
export type PlaidLinkTokenResponse = z.infer<typeof plaidLinkTokenResponseSchema>;
export type TransactionResponse    = z.infer<typeof transactionSchema>;
export type TransactionsResponse   = z.infer<typeof transactionsResponseSchema>;
export type TransactionDetailResponse = z.infer<typeof transactionDetailResponseSchema>;
export type ReceiptInboxItem     = z.infer<typeof receiptInboxItemSchema>;
export type ReceiptInboxResponse = z.infer<typeof receiptInboxResponseSchema>;
export type BucketTransactionRow          = z.infer<typeof bucketTransactionRowSchema>;
export type BucketTransactionsResponse    = z.infer<typeof bucketTransactionsResponseSchema>;
export type TransferPairLegResponse       = z.infer<typeof transferPairLegSchema>;
export type SuggestedTransferPairResponse = z.infer<typeof suggestedTransferPairSchema>;
export type TransferPairsResponse         = z.infer<typeof transferPairsResponseSchema>;
export type TransferPairMutationResponse  = z.infer<typeof transferPairMutationResponseSchema>;
export type PlannedEventCreateResponse    = z.infer<typeof plannedEventCreateResponseSchema>;
export type PlannedEventDeleteResponse    = z.infer<typeof plannedEventDeleteResponseSchema>;
export type CategoryResponse       = z.infer<typeof categorySchema>;
export type CategoriesResponse     = z.infer<typeof categoriesResponseSchema>;
export type CategoryRuleIssue      = z.infer<typeof categoryRuleIssueSchema>;
export type CategoryRuleResponse   = z.infer<typeof categoryRuleSchema>;
export type CategoryRulesResponse  = z.infer<typeof categoryRulesResponseSchema>;
export type WealthBuildingResponse = z.infer<typeof wealthBuildingSchema>;
export type MerchantAutomapEntryResponse = z.infer<typeof merchantAutomapEntrySchema>;
export type MerchantAutomapResponse      = z.infer<typeof merchantAutomapResponseSchema>;
export type BudgetRowResponse      = z.infer<typeof budgetRowSchema>;
export type BudgetsResponse        = z.infer<typeof budgetsResponseSchema>;
export type CategoryTargetResponse  = z.infer<typeof categoryTargetSchema>;
export type CategoryTargetsResponse = z.infer<typeof categoryTargetsResponseSchema>;
export type InterestKindWire        = z.infer<typeof interestKindSchema>;
export type InterestAccountResponse = z.infer<typeof interestAccountSchema>;
export type InterestSummaryResponse = z.infer<typeof interestSummaryResponseSchema>;
export type GoalType               = z.infer<typeof goalTypeSchema>;
export type GoalProjectionResponse = z.infer<typeof goalProjectionSchema>;
export type GoalResponse           = z.infer<typeof goalSchema>;
export type GoalsResponse          = z.infer<typeof goalsResponseSchema>;
export type HsaReimbursableResponse = z.infer<typeof hsaReimbursableSchema>;
export type HsaVaultResponse        = z.infer<typeof hsaVaultResponseSchema>;
export type PlanningSettingsResponse = z.infer<typeof planningSettingsResponseSchema>;
export type GoalContributionResponse = z.infer<typeof goalContributionSchema>;
export type GoalDetailResponse     = z.infer<typeof goalDetailSchema>;
export type DebtPayoffStrategy     = z.infer<typeof debtPayoffStrategySchema>;
export type DebtResponse           = z.infer<typeof debtSchema>;
export type DebtsResponse          = z.infer<typeof debtsResponseSchema>;
export type DebtPaymentResponse    = z.infer<typeof debtPaymentSchema>;
export type DebtDetailResponse     = z.infer<typeof debtDetailSchema>;
export type RecurringMerchantResponse = z.infer<typeof recurringMerchantSchema>;
export type RecurringResponse      = z.infer<typeof recurringResponseSchema>;
export type NotificationResponse   = z.infer<typeof notificationSchema>;
export type NotificationsResponse  = z.infer<typeof notificationsResponseSchema>;
export type HouseholdMemberResponse = z.infer<typeof householdMemberSchema>;
export type HouseholdResponse      = z.infer<typeof householdResponseSchema>;
export type PayFrequency           = z.infer<typeof payFrequencySchema>;
export type PayScheduleResponse    = z.infer<typeof payScheduleSchema>;
export type PayScheduleGetResponse = z.infer<typeof payScheduleResponseSchema>;
// ── Net-worth milestone ─────────────────────────────────────────────────────

export const netWorthMilestoneSchema = z.object({
  /** Stable dedup id: the crossed amount in cents (ladder), or "ath". */
  key:         z.string(),
  kind:        z.enum(["ladder", "all_time_high"]),
  amountCents: z.number().int(),
  title:       z.string(),
  narrative:   z.string(),
});
export const netWorthMilestoneResponseSchema = z.object({
  milestone: netWorthMilestoneSchema.nullable(),
  dismissed: z.boolean(),
});

export type NetWorthMilestoneResponse = z.infer<typeof netWorthMilestoneResponseSchema>;
export type HomeValueEstimateResponse = z.infer<typeof homeValueEstimateResponseSchema>;
export type HomeValueLinkResponse     = z.infer<typeof homeValueLinkResponseSchema>;

// ── Ask Compound ────────────────────────────────────────────────────────────

/** POST /api/ask — always a plain-text answer (fallback/redirect strings on
 *  every pipeline failure), never markdown. Stateless, nothing persisted. */
export const askResponseSchema = z.object({
  answer: z.string(),
  /** Method badge (CLAUDE.md rule: AI-generated UI shows which method the
   *  output used). Null = no completed setup; absent = older server. */
  method:     budgetMethodSchema.nullable().optional(),
  methodName: z.string().nullable().optional(),
});

export type AskResponse = z.infer<typeof askResponseSchema>;

export type MonthlyReportResponse      = z.infer<typeof monthlyReportResponseSchema>;
export type AnnualWrappedResponse           = z.infer<typeof annualWrappedResponseSchema>;
export type WrappedShareWire                = z.infer<typeof wrappedShareSchema>;
export type WrappedShareStateResponse       = z.infer<typeof wrappedShareStateResponseSchema>;
export type WrappedShareRevokeResponse      = z.infer<typeof wrappedShareRevokeResponseSchema>;
export type MonthlyReportListItem      = z.infer<typeof monthlyReportListItemSchema>;
export type MonthlyReportsListResponse = z.infer<typeof monthlyReportsListResponseSchema>;

export type MobileDashboardAccount     = z.infer<typeof mobileDashboardAccountSchema>;
export type MobileDashboardResponse    = z.infer<typeof mobileDashboardResponseSchema>;
export type CoachMineResponse          = z.infer<typeof coachMineResponseSchema>;

export type CoachInvitationResponse      = z.infer<typeof coachInvitationSchema>;
export type CoachInvitationsResponse     = z.infer<typeof coachInvitationsResponseSchema>;
export type CoachReferralsResponse       = z.infer<typeof coachReferralsResponseSchema>;
export type CoachMessageResponse         = z.infer<typeof coachMessageSchema>;
export type CoachMessagesResponse        = z.infer<typeof coachMessagesResponseSchema>;
export type CoachMessageSendResponse     = z.infer<typeof coachMessageSendResponseSchema>;

export type BudgetMethodWire             = z.infer<typeof budgetMethodSchema>;
export type BudgetSetupStatusWire        = z.infer<typeof budgetSetupStatusSchema>;
export type DetectedFixedBillResponse    = z.infer<typeof detectedFixedBillSchema>;
export type DetectedFixedBillsResponse   = z.infer<typeof detectedFixedBillsResponseSchema>;
export type DaytodayAverageResponse      = z.infer<typeof daytodayAverageResponseSchema>;
export type OnboardingSummaryResponse    = z.infer<typeof onboardingSummaryResponseSchema>;
export type ClientBudgetSummaryResponse  = z.infer<typeof clientBudgetSummarySchema>;
export type ClientZeroBasedSummaryResponse = z.infer<typeof clientZeroBasedSummarySchema>;
export type ClientBudgetSetupResponse    = z.infer<typeof clientBudgetSetupResponseSchema>;
export type CoachMethodologySettingsResponse  = z.infer<typeof coachMethodologySettingsResponseSchema>;
export type CoachOnboardingProgressResponse   = z.infer<typeof coachOnboardingProgressResponseSchema>;
export type ClientBudgetMethodUpdateResponse  = z.infer<typeof clientBudgetMethodUpdateResponseSchema>;
export type MethodPickerResponse              = z.infer<typeof methodPickerResponseSchema>;
export type TransactionSearchResult           = z.infer<typeof transactionSearchResultSchema>;
export type TransactionSearchResponse         = z.infer<typeof transactionSearchResponseSchema>;
export type MethodLensResponse                = z.infer<typeof methodLensResponseSchema>;
export type BudgetMethodSettingsResponse      = z.infer<typeof budgetMethodSettingsResponseSchema>;
export type BudgetMethodChangeResponse        = z.infer<typeof budgetMethodChangeResponseSchema>;
export type BudgetMethodInitializeResponse    = z.infer<typeof budgetMethodInitializeResponseSchema>;
export type BudgetMethodRestoreResponse       = z.infer<typeof budgetMethodRestoreResponseSchema>;
export type BudgetMethodRestorableResponse    = z.infer<typeof budgetMethodRestorableResponseSchema>;
export type ZeroBasedSetupStateResponse       = z.infer<typeof zeroBasedSetupStateResponseSchema>;
export type ZeroBasedSummaryResponse          = z.infer<typeof zeroBasedSummaryResponseSchema>;
export type EnvelopeSetupStateResponse        = z.infer<typeof envelopeSetupStateResponseSchema>;
export type EnvelopeSummaryResponse           = z.infer<typeof envelopeSummaryResponseSchema>;
export type MethodBucketLinkedTargetWire      = z.infer<typeof methodBucketLinkedTargetSchema>;
export type MethodBucketLinkSaveResponse      = z.infer<typeof methodBucketLinkSaveResponseSchema>;
export type MethodLinksResponse               = z.infer<typeof methodLinksResponseSchema>;
export type MethodLinkSaveResponse            = z.infer<typeof methodLinkSaveResponseSchema>;
export type FiftyThirtyTwentyBucketWire       = z.infer<typeof fiftyThirtyTwentyBucketSchema>;
export type ClientFiftyThirtyTwentySummaryResponse = z.infer<typeof clientFiftyThirtyTwentySummarySchema>;
export type FiftyThirtyTwentySetupStateResponse    = z.infer<typeof fiftyThirtyTwentySetupStateResponseSchema>;
export type FiftyThirtyTwentySummaryResponse       = z.infer<typeof fiftyThirtyTwentySummaryResponseSchema>;
export type PayYourselfFirstTargetTypeWire     = z.infer<typeof pyfTargetTypeSchema>;
export type PayYourselfFirstTransferStatusWire = z.infer<typeof pyfTransferStatusSchema>;
export type ClientPayYourselfFirstSummaryResponse = z.infer<typeof clientPayYourselfFirstSummarySchema>;
export type ClientEnvelopeSummaryResponse = z.infer<typeof clientEnvelopeSummarySchema>;
export type PayYourselfFirstSetupStateResponse    = z.infer<typeof payYourselfFirstSetupStateResponseSchema>;
export type BudgetTargetsStateResponse            = z.infer<typeof budgetTargetsStateResponseSchema>;
export type ZeroBasedCategoryDeleteResponse       = z.infer<typeof zeroBasedCategoryDeleteResponseSchema>;
export type PayYourselfFirstSummaryResponse       = z.infer<typeof payYourselfFirstSummaryResponseSchema>;
export type CustomTargetTypeWire              = z.infer<typeof customTargetTypeSchema>;
export type CustomColorRampWire               = z.infer<typeof customColorRampSchema>;
export type CustomMappingSourceWire           = z.infer<typeof customMappingSourceSchema>;
export type CustomTemplateBucketWire          = z.infer<typeof customTemplateBucketSchema>;
export type ClientCustomSummaryResponse       = z.infer<typeof clientCustomSummarySchema>;
export type CoachCustomTemplateResponse       = z.infer<typeof coachCustomTemplateResponseSchema>;
export type CustomSetupStateResponse          = z.infer<typeof customSetupStateResponseSchema>;
export type CustomSummaryResponse             = z.infer<typeof customSummaryResponseSchema>;
export type CustomTemplateOverrideResponse    = z.infer<typeof customTemplateOverrideResponseSchema>;
export type SetupNudgeResponse           = z.infer<typeof setupNudgeResponseSchema>;
export type CoachSeatUsageResponse       = z.infer<typeof coachSeatUsageSchema>;
export type SponsorshipMutationResponse  = z.infer<typeof sponsorshipMutationResponseSchema>;
export type ClientSponsorshipResponse    = z.infer<typeof clientSponsorshipSchema>;
export type AssignmentResponse           = z.infer<typeof assignmentSchema>;
export type AssignmentsResponse          = z.infer<typeof assignmentsResponseSchema>;
export type DiscussionPointResponse      = z.infer<typeof discussionPointSchema>;
export type DiscussionPointsResponse     = z.infer<typeof discussionPointsResponseSchema>;
export type SessionPrepResponse          = z.infer<typeof sessionPrepResponseSchema>;
export type CoachClientResponse          = z.infer<typeof coachClientSchema>;
export type CoachClientsResponse         = z.infer<typeof coachClientsResponseSchema>;
export type CoachClientDetailResponse    = z.infer<typeof coachClientDetailResponseSchema>;
export type SessionNoteResponse          = z.infer<typeof sessionNoteSchema>;
export type SessionNotesResponse         = z.infer<typeof sessionNotesResponseSchema>;
export type SessionNoteCreateResponse    = z.infer<typeof sessionNoteCreateResponseSchema>;
export type NoteSummaryResponse          = z.infer<typeof noteSummaryResponseSchema>;
export type SpendingInsightResponse      = z.infer<typeof spendingInsightSchema>;
export type SpendingInsightsResponse     = z.infer<typeof spendingInsightsResponseSchema>;
export type NetWorthSnapshotsResponse    = z.infer<typeof netWorthSnapshotsResponseSchema>;
export type SessionBriefResponse         = z.infer<typeof sessionBriefResponseSchema>;
export type CoachServiceResponse         = z.infer<typeof coachServiceSchema>;
export type CoachServicesResponse        = z.infer<typeof coachServicesResponseSchema>;
export type CoachInvoiceResponse         = z.infer<typeof coachInvoiceSchema>;
export type CoachInvoicesResponse        = z.infer<typeof coachInvoicesResponseSchema>;
export type CoachInvoiceMutationResponse = z.infer<typeof coachInvoiceMutationResponseSchema>;

// ── Progress (engagement P1 — /api/progress) ────────────────────────────────
// Mirror of lib/progress ProgressData. Streaks are tolerance-banded: a month/
// week with no data is `null`/absent (pause), never counted as a break.

export const progressBadgeSchema = z.object({
  key:         z.string(),
  emoji:       z.string(),
  title:       z.string(),
  description: z.string(),
  category:    z.string(),
  /** null = not yet earned (locked badge — render greyed with description). */
  earnedAt:    z.string().nullable(),
});

export const progressResponseSchema = z.object({
  scoreHistory: z.array(z.object({ weekStart: z.string(), score: z.number() })),
  currentScore: z.number().nullable(),
  scoreDelta:   z.number().nullable(),
  greenWeeks:   z.object({ current: z.number(), best: z.number(), threshold: z.number() }),
  monthsUnderBudget: z.object({
    available: z.boolean(),
    current:   z.number(),
    best:      z.number(),
    months:    z.array(z.object({ month: z.string(), onBudget: z.boolean().nullable() })),
  }),
  wins: z.array(z.object({
    weekStart:    z.string(),
    winType:      z.string(),
    winTitle:     z.string(),
    winNarrative: z.string(),
  })),
  badges:      z.array(progressBadgeSchema),
  memberSince: z.string().nullable(),
});
export type ProgressResponse = z.infer<typeof progressResponseSchema>;

// ── Getting-started checklist (/api/getting-started) ────────────────────────
// Mirror of the web dashboard's GettingStartedChecklist items — labels/order/
// done-conditions must stay in lockstep with DashboardBelowFold.tsx.

export const gettingStartedItemSchema = z.object({
  key:   z.string(),
  label: z.string(),
  done:  z.boolean(),
  /** Web route the item links to — mobile maps it via its push-route table. */
  href:  z.string(),
  hint:  z.string().optional(),
});
export const gettingStartedResponseSchema = z.object({
  items:          z.array(gettingStartedItemSchema),
  dismissed:      z.boolean(),
  essentialsDone: z.boolean(),
});
export type GettingStartedResponse = z.infer<typeof gettingStartedResponseSchema>;

// ── Weekly round-up (/api/roundup) ───────────────────────────────────────────

export const roundupResponseSchema = z.object({
  totalCents:  z.number(),
  txnCount:    z.number(),
  windowStart: z.string().nullable(),
  eligibleGoals: z.array(z.object({
    id:                 z.string(),
    name:               z.string(),
    emoji:              z.string().nullable(),
    currentAmountCents: z.number(),
    targetAmountCents:  z.number(),
  })),
});
export type RoundupResponse = z.infer<typeof roundupResponseSchema>;
