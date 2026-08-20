/**
 * budget_setup / fixed_bills / sinking_funds data layer (compound-core).
 *
 * Shared by the Plan Ahead onboarding API routes and the coach surfaces, the
 * same way lib/mutations/* is shared by Server Actions + REST mirrors. All
 * helpers accept a D1Queryable so callers can route through a write session
 * (openWriteSession + flushBookmark) for read-your-writes.
 *
 * Behavioral contract: specs/budget-methods.md.
 */

import type { D1Queryable } from "@/lib/db/server-session";
import type { CompoundEnv } from "@/lib/db/env";
import { ledgerForUser } from "@/lib/db/ledger";
import { getHouseholdReadScope } from "@/lib/household";
import { getCashflowExcludedCategoryIdsForUsers, budgetSpendExclusionClause } from "@/lib/categories/system";
import { normalizeMerchant } from "@/lib/merchants/normalize";
import { applyProfileTakeHome, resolveProfileTakeHomeCents } from "@/lib/budget-methods/income";
import {
  customMethodDataSchema,
  envelopeMethodDataSchema,
  fiftyThirtyTwentyMethodDataSchema,
  fiftyThirtyTwentyTargetCents,
  payYourselfFirstMethodDataSchema,
  planAheadMethodDataSchema,
  zeroBasedMethodDataSchema,
  type BudgetMethod,
  type BudgetSetupStatus,
  type CustomMethodData,
  type EnvelopeMethodData,
  type FiftyThirtyTwentyMethodData,
  type PayYourselfFirstMethodData,
  type PlanAheadMethodData,
  type ZeroBasedMethodData,
} from "@/lib/budget-methods/types";

// ── budget_setup ─────────────────────────────────────────────────────────────

export interface BudgetSetupRow {
  id: string;
  userId: string;
  budgetMethod: BudgetMethod;
  setupVersion: number;
  /** EFFECTIVE monthly income: the household-summed profile take-home when
   *  set (resolved at read time — lib/budget-methods/income.ts), else the
   *  income entered at setup. `incomeSource` says which won. */
  monthlyIncomeCents: number | null;
  /** 'profile' = synced from profiles.monthly_income_cents (household-summed,
   *  edited in Settings); 'setup' = the setup's own stored income; null =
   *  neither set. */
  incomeSource: "profile" | "setup" | null;
  /** Plan Ahead view of method_data — meaningful only when budgetMethod === 'plan_ahead'. */
  methodData: PlanAheadMethodData;
  /** Zero-based view of method_data — meaningful only when budgetMethod === 'zero_based'. */
  zeroBasedData: ZeroBasedMethodData;
  /** 50/30/20 view of method_data — meaningful only when budgetMethod === 'fifty_thirty_twenty'. */
  fiftyThirtyTwentyData: FiftyThirtyTwentyMethodData;
  /** Custom view of method_data — meaningful only when budgetMethod === 'custom'. */
  customData?: CustomMethodData;
  /** PYF view of method_data — meaningful only when budgetMethod === 'pay_yourself_first'. */
  payYourselfFirstData: PayYourselfFirstMethodData;
  /** Envelope view of method_data — meaningful only when budgetMethod === 'envelope'. */
  envelopeData: EnvelopeMethodData;
  completedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

function parseRawMethodData(raw: string | null): Record<string, unknown> {
  if (!raw) return {};
  try {
    const parsed: unknown = JSON.parse(raw);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

// Internal per-schema views over an ALREADY-PARSED method_data object —
// dbGetBudgetSetup parses the JSON once and feeds all six views from it
// instead of re-running JSON.parse per view. The exported parse* wrappers
// keep the raw-string signature for callers that hold the raw column.
function planAheadView(obj: Record<string, unknown>): PlanAheadMethodData {
  const result = planAheadMethodDataSchema.safeParse(obj);
  return result.success
    ? result.data
    : { daytoday_budget_cents: 0, fixed_total_cents: 0, sinking_total_cents: 0 };
}

function zeroBasedView(obj: Record<string, unknown>): ZeroBasedMethodData {
  const result = zeroBasedMethodDataSchema.safeParse(obj);
  return result.success
    ? result.data
    : { category_count: 0, income_assigned_cents: 0 };
}

function fiftyThirtyTwentyView(obj: Record<string, unknown>): FiftyThirtyTwentyMethodData {
  const result = fiftyThirtyTwentyMethodDataSchema.safeParse(obj);
  return result.success
    ? result.data
    : { needs_target_pct: 50, wants_target_pct: 30, savings_target_pct: 20 };
}

function customView(obj: Record<string, unknown>): CustomMethodData {
  const result = customMethodDataSchema.safeParse(obj);
  return result.success ? result.data : { template_id: null, bucket_count: 0 };
}

function envelopeView(obj: Record<string, unknown>): EnvelopeMethodData {
  const result = envelopeMethodDataSchema.safeParse(obj);
  return result.success
    ? result.data
    : { envelope_count: 0, funded_total_cents: 0, unfunded_income_cents: 0 };
}

function payYourselfFirstView(obj: Record<string, unknown>): PayYourselfFirstMethodData {
  const result = payYourselfFirstMethodDataSchema.safeParse(obj);
  return result.success
    ? result.data
    : { savings_target_type: "percentage", savings_target_value: 0, savings_target_cents: 0, available_to_spend_cents: 0, savings_target_basis: "take_home" };
}

/** Tolerant parse of the stored method_data JSON — bad/missing data reads as
 *  zeros rather than throwing, so a coach view never 500s on a client row. */
export function parseMethodData(raw: string | null): PlanAheadMethodData {
  return planAheadView(parseRawMethodData(raw));
}

/** Tolerant zero-based view of method_data — same never-throw contract. */
export function parseZeroBasedMethodData(raw: string | null): ZeroBasedMethodData {
  return zeroBasedView(parseRawMethodData(raw));
}

/** Tolerant 50/30/20 view of method_data — missing/corrupt fields read as the
 *  classic 50/30/20 defaults, never throw. */
export function parseFiftyThirtyTwentyMethodData(raw: string | null): FiftyThirtyTwentyMethodData {
  return fiftyThirtyTwentyView(parseRawMethodData(raw));
}

/** Tolerant custom view of method_data — same never-throw contract. */
export function parseCustomMethodData(raw: string | null): CustomMethodData {
  return customView(parseRawMethodData(raw));
}

/** Tolerant envelope view of method_data — same never-throw contract. */
export function parseEnvelopeMethodData(raw: string | null): EnvelopeMethodData {
  return envelopeView(parseRawMethodData(raw));
}

/** Tolerant PYF view of method_data — same never-throw contract. */
export function parsePayYourselfFirstMethodData(raw: string | null): PayYourselfFirstMethodData {
  return payYourselfFirstView(parseRawMethodData(raw));
}

// NOTE: active = archived_at IS NULL AND cancelled_at IS NULL — archived rows
// are historical setups from method changes; cancelled rows belong to a lapsed
// subscription (un-cancelled or expired on reactivation). Neither appears in
// active views.
export async function dbGetBudgetSetup(db: D1Queryable, userId: string): Promise<BudgetSetupRow | null> {
  const [row, profileTakeHomeCents] = await Promise.all([
    db
      .prepare(
        `SELECT id, user_id, budget_method, setup_version, monthly_income_cents,
                method_data, completed_at, created_at, updated_at
         FROM budget_setup WHERE user_id = ? AND archived_at IS NULL AND cancelled_at IS NULL LIMIT 1`,
      )
      .bind(userId)
      .first<{
      id: string;
      user_id: string;
      budget_method: BudgetMethod;
      setup_version: number;
      monthly_income_cents: number | null;
      method_data: string | null;
      completed_at: string | null;
      created_at: string;
      updated_at: string;
    }>(),
    resolveProfileTakeHomeCents(db, userId),
  ]);
  if (!row) return null;
  // Parse the JSON column ONCE; the six schema views read the same object.
  const md = parseRawMethodData(row.method_data);
  return applyProfileTakeHome({
    id:                 row.id,
    userId:             row.user_id,
    budgetMethod:       row.budget_method,
    setupVersion:       row.setup_version,
    monthlyIncomeCents: row.monthly_income_cents,
    incomeSource:       row.monthly_income_cents !== null ? "setup" : null,
    methodData:            planAheadView(md),
    zeroBasedData:         zeroBasedView(md),
    fiftyThirtyTwentyData: fiftyThirtyTwentyView(md),
    customData:            customView(md),
    payYourselfFirstData:  payYourselfFirstView(md),
    envelopeData:          envelopeView(md),
    completedAt:           row.completed_at,
    createdAt:             row.created_at,
    updatedAt:             row.updated_at,
  }, profileTakeHomeCents);
}

/**
 * True when this is the user's FIRST budget setup — no archived budget_setup
 * rows exist. Method changes, coach resets, restores, and post-cancellation
 * expiry all archive the prior row, so their re-entries into the
 * /app/onboarding/* routes are distinguishable from a brand-new user. Used to
 * gate new-user-only chrome (the OnboardingProgress strip, the completion
 * celebration) on the method picker and method setup flows.
 */
export async function dbIsFirstBudgetSetup(db: D1Queryable, userId: string): Promise<boolean> {
  const row = await db
    .prepare("SELECT 1 AS one FROM budget_setup WHERE user_id = ? AND archived_at IS NOT NULL LIMIT 1")
    .bind(userId)
    .first<{ one: number }>();
  return !row;
}

/**
 * Upsert the user's single ACTIVE budget_setup row (keyed on the partial
 * unique index user_id WHERE archived_at IS NULL — archived rows from method
 * changes never conflict), merging the supplied method_data fields into
 * whatever is already stored so each onboarding step can write only its own
 * slice.
 */
export async function dbUpsertBudgetSetup(
  db: D1Queryable,
  userId: string,
  patch: {
    budgetMethod: BudgetMethod;
    monthlyIncomeCents?: number | null;
    methodData?: Partial<PlanAheadMethodData & ZeroBasedMethodData & FiftyThirtyTwentyMethodData & CustomMethodData & PayYourselfFirstMethodData & EnvelopeMethodData>;
    completedAt?: string;
  },
): Promise<void> {
  // Merge over the RAW stored JSON (not a method-coerced view) so writing a
  // zero_based field never injects Plan Ahead zero-fields into the stored
  // blob, and vice versa — each method's keys appear only when written.
  // NOTE: always filter archived_at IS NULL — archived rows are historical
  // setups from method changes and must not appear in active views
  const existing = await db
    .prepare(`SELECT monthly_income_cents, method_data, completed_at FROM budget_setup WHERE user_id = ? AND archived_at IS NULL LIMIT 1`)
    .bind(userId)
    .first<{ monthly_income_cents: number | null; method_data: string | null; completed_at: string | null }>();
  const merged: Record<string, unknown> = {
    ...parseRawMethodData(existing?.method_data ?? null),
    ...(patch.methodData ?? {}),
  };
  const income = patch.monthlyIncomeCents !== undefined
    ? patch.monthlyIncomeCents
    : existing?.monthly_income_cents ?? null;
  const completedAt = patch.completedAt ?? existing?.completed_at ?? null;

  await db
    .prepare(
      `INSERT INTO budget_setup (id, user_id, budget_method, monthly_income_cents, method_data, completed_at)
       VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(user_id) WHERE archived_at IS NULL DO UPDATE SET
         budget_method        = excluded.budget_method,
         monthly_income_cents = excluded.monthly_income_cents,
         method_data          = excluded.method_data,
         completed_at         = excluded.completed_at,
         updated_at           = strftime('%Y-%m-%dT%H:%M:%fZ','now')`,
    )
    .bind(crypto.randomUUID(), userId, patch.budgetMethod, income, JSON.stringify(merged), completedAt)
    .run();
}

// ── fixed_bills ──────────────────────────────────────────────────────────────

export interface FixedBillRow {
  id: string;
  merchantName: string;
  amountCents: number;
  dueDay: number | null;
  sourceAccountId: string | null;
}

export async function dbListFixedBills(db: D1Queryable, userId: string): Promise<FixedBillRow[]> {
  const { results } = await db
    .prepare(
      `SELECT id, merchant_name, amount_cents, due_day, source_account_id
       FROM fixed_bills WHERE user_id = ?
       ORDER BY amount_cents DESC`,
    )
    .bind(userId)
    .all<{ id: string; merchant_name: string; amount_cents: number; due_day: number | null; source_account_id: string | null }>();
  return (results ?? []).map((r) => ({
    id:              r.id,
    merchantName:    r.merchant_name,
    amountCents:     r.amount_cents,
    dueDay:          r.due_day,
    sourceAccountId: r.source_account_id,
  }));
}

/** Clean replace of the user's fixed bills in one batch (single transaction
 *  semantics on D1). Returns the new fixed total in cents. */
export async function dbReplaceFixedBills(
  db: D1Queryable,
  userId: string,
  bills: Array<{ merchantName: string; amountCents: number; dueDay: number | null; sourceAccountId?: string | null }>,
): Promise<number> {
  const stmts = [
    db.prepare(`DELETE FROM fixed_bills WHERE user_id = ?`).bind(userId),
    ...bills.map((b) =>
      db
        .prepare(
          `INSERT INTO fixed_bills (id, user_id, merchant_name, amount_cents, due_day, source_account_id)
           VALUES (?, ?, ?, ?, ?, ?)`,
        )
        .bind(crypto.randomUUID(), userId, b.merchantName, b.amountCents, b.dueDay, b.sourceAccountId ?? null),
    ),
  ];
  await db.batch(stmts);
  return bills.reduce((sum, b) => sum + b.amountCents, 0);
}

// ── sinking_funds ────────────────────────────────────────────────────────────

export interface SinkingFundRow {
  id: string;
  name: string;
  monthlyContributionCents: number;
  annualTargetCents: number;
  savedToDateCents: number;
  updatedAt: string;
}

export async function dbListSinkingFunds(db: D1Queryable, userId: string): Promise<SinkingFundRow[]> {
  const { results } = await db
    .prepare(
      `SELECT id, name, monthly_contribution_cents, annual_target_cents, saved_to_date_cents, updated_at
       FROM sinking_funds WHERE user_id = ?
       ORDER BY monthly_contribution_cents DESC`,
    )
    .bind(userId)
    .all<{ id: string; name: string; monthly_contribution_cents: number; annual_target_cents: number; saved_to_date_cents: number; updated_at: string }>();
  return (results ?? []).map((r) => ({
    id:                       r.id,
    name:                     r.name,
    monthlyContributionCents: r.monthly_contribution_cents,
    annualTargetCents:        r.annual_target_cents,
    savedToDateCents:         r.saved_to_date_cents,
    updatedAt:                r.updated_at,
  }));
}

/** Clean replace of the user's sinking funds. Returns the new monthly
 *  contribution total in cents. */
export async function dbReplaceSinkingFunds(
  db: D1Queryable,
  userId: string,
  funds: Array<{ name: string; monthlyContributionCents: number; annualTargetCents: number }>,
): Promise<number> {
  const stmts = [
    db.prepare(`DELETE FROM sinking_funds WHERE user_id = ?`).bind(userId),
    ...funds.map((f) =>
      db
        .prepare(
          `INSERT INTO sinking_funds (id, user_id, name, monthly_contribution_cents, annual_target_cents)
           VALUES (?, ?, ?, ?, ?)`,
        )
        .bind(crypto.randomUUID(), userId, f.name, f.monthlyContributionCents, f.annualTargetCents),
    ),
  ];
  await db.batch(stmts);
  return funds.reduce((sum, f) => sum + f.monthlyContributionCents, 0);
}

// ── Day-to-day actuals (ledger) ──────────────────────────────────────────────

export interface MonthActuals {
  /** Current-month cash-flow spend excluding transfers/rewards and
   *  user-flagged one-offs (budget-judgment surface). */
  totalSpendCents: number;
  /** totalSpendCents minus charges whose merchant matches a fixed bill. */
  daytodayActualCents: number;
  /** Most recent transaction date (YYYY-MM-DD), unbounded by month. */
  lastTransactionAt: string | null;
}

/**
 * Compute current-month day-to-day actuals for a set of users in two grouped
 * queries per call (one core read for fixed-bill merchants is the caller's
 * job — pass the per-user merchant lists in). Spend is grouped by normalized
 * merchant in the ledger, then fixed-bill merchants are subtracted in JS so
 * "day-to-day actual" matches what the client's own screens would show.
 *
 * Roster reads are cross-tenant: routed via the first user's store, same as
 * lib/coach/roster.ts. Keep ids per call ≤ 10 (D1 100-bound-param limit).
 */
export async function computeMonthActualsForUsers(
  userIds: string[],
  fixedMerchantsByUser: Map<string, string[]>,
  env: CompoundEnv,
  monthStart: string,
): Promise<Map<string, MonthActuals>> {
  const out = new Map<string, MonthActuals>();
  if (userIds.length === 0) return out;

  const ph = userIds.map(() => "?").join(",");
  const excludedCatIds = await getCashflowExcludedCategoryIdsForUsers(userIds, env);
  const cashExcl = budgetSpendExclusionClause(excludedCatIds);

  const [spend, lastTxn] = await Promise.all([
    ledgerForUser(userIds[0]!, env)
      .prepare(
        `SELECT user_id, COALESCE(merchant_name, name) AS merchant, COALESCE(SUM(amount_cents),0) AS spent
         FROM transactions
         WHERE user_id IN (${ph}) AND date >= ? AND amount_cents > 0${cashExcl.sql}
         GROUP BY user_id, COALESCE(merchant_name, name)`,
      )
      .bind(...userIds, monthStart, ...cashExcl.binds)
      .all<{ user_id: string; merchant: string | null; spent: number }>(),
    ledgerForUser(userIds[0]!, env)
      .prepare(
        `SELECT user_id, MAX(date) AS last_date FROM transactions
         WHERE user_id IN (${ph}) GROUP BY user_id`,
      )
      .bind(...userIds)
      .all<{ user_id: string; last_date: string | null }>(),
  ]);

  const lastByUser = new Map<string, string | null>();
  for (const r of lastTxn.results ?? []) lastByUser.set(r.user_id, r.last_date);

  const fixedNormByUser = new Map<string, Set<string>>();
  for (const [uid, merchants] of fixedMerchantsByUser) {
    fixedNormByUser.set(uid, new Set(merchants.map((m) => normalizeMerchant(m)).filter(Boolean)));
  }

  for (const uid of userIds) {
    out.set(uid, { totalSpendCents: 0, daytodayActualCents: 0, lastTransactionAt: lastByUser.get(uid) ?? null });
  }
  for (const r of spend.results ?? []) {
    const entry = out.get(r.user_id);
    if (!entry) continue;
    entry.totalSpendCents += r.spent;
    const isFixed = fixedNormByUser.get(r.user_id)?.has(normalizeMerchant(r.merchant)) ?? false;
    if (!isFixed) entry.daytodayActualCents += r.spent;
  }
  return out;
}

/**
 * Household-merged Plan Ahead actuals for one budget OWNER — resolves the
 * owner's household, gathers BOTH spouses' fixed-bill merchants (so each
 * member's day-to-day subtracts their own fixed bills), and sums the household.
 * Convenience for single-subject callers (coach client detail, AI summaries).
 */
export async function householdMonthActuals(
  env: CompoundEnv,
  ownerId: string,
  monthStart: string,
): Promise<MonthActuals> {
  const scope = await getHouseholdReadScope(ownerId, env);
  const ph = scope.userIds.map(() => "?").join(",");
  const { results } = await env.DB_CORE
    .prepare(`SELECT user_id, merchant_name FROM fixed_bills WHERE user_id IN (${ph})`)
    .bind(...scope.userIds)
    .all<{ user_id: string; merchant_name: string }>();
  const fixedByUser = new Map<string, string[]>(scope.userIds.map((u) => [u, []]));
  for (const r of results ?? []) fixedByUser.get(r.user_id)?.push(r.merchant_name);
  const map = await computeMonthActualsForUsers(scope.userIds, fixedByUser, env, monthStart);
  let totalSpendCents = 0;
  let daytodayActualCents = 0;
  let lastTransactionAt: string | null = null;
  for (const a of map.values()) {
    totalSpendCents += a.totalSpendCents;
    daytodayActualCents += a.daytodayActualCents;
    if (a.lastTransactionAt && (!lastTransactionAt || a.lastTransactionAt > lastTransactionAt)) {
      lastTransactionAt = a.lastTransactionAt;
    }
  }
  return { totalSpendCents, daytodayActualCents, lastTransactionAt };
}

// ── Status derivation ────────────────────────────────────────────────────────

const OVER_BUDGET_TOLERANCE = 1.05;
const SINKING_INACTIVE_DAYS = 30;
const NO_TRANSACTIONS_DAYS  = 14;

function daysSince(iso: string | null): number | null {
  if (!iso) return null;
  const ms = Date.now() - new Date(iso).getTime();
  return Number.isFinite(ms) ? Math.floor(ms / 86_400_000) : null;
}

/**
 * Status ladder (specs/budget-methods.md):
 *   not_started → no budget_setup row
 *   in_progress → row exists, completed_at IS NULL
 *   over_budget → Plan Ahead: day-to-day actual > budget × 1.05;
 *                 zero-based: any category's month spend > its budget;
 *                 50/30/20: any bucket's month spend > its derived $ target
 *                 × 1.05 (targets derive from income × stored pct);
 *                 custom: any bucket's month spend > its client target × 1.05;
 *                 PYF: month spend > available-to-spend × 1.05;
 *                 envelope: any envelope's net month spend > (funded +
 *                 carry_in) × 1.05 (carry-inclusive — a carried surplus
 *                 legitimately absorbs an over-funding month)
 *   needs_attention → any sinking fund untouched 30+ days, OR no
 *                     transactions for 14+ days (or none ever), OR (PYF) any
 *                     transaction flagged for coach review
 *   on_track → otherwise
 */
export function computeBudgetSetupStatus(input: {
  setup: BudgetSetupRow | null;
  daytodayActualCents: number;
  sinkingFundUpdatedAts: string[];
  lastTransactionAt: string | null;
  /** Zero-based only: count of categories whose month spend exceeds budget. */
  zeroBasedCategoriesOverBudget?: number;
  /** 50/30/20 only: current-month spend per bucket in cents. */
  fiftyThirtyTwentySpendByBucket?: { needs: number; wants: number; savings: number };
  /** Custom only: count of buckets whose month spend exceeds the client's
   *  target × 1.05 (untargeted buckets never count). */
  customBucketsOverTarget?: number;
  /** PYF only: total current-month spend in cents (no per-bucket breakdown —
   *  the method has one number). */
  payYourselfFirstSpentCents?: number;
  /** PYF only: transactions the client flagged for coach review. */
  payYourselfFirstFlaggedCount?: number;
  /** Envelope only: count of envelopes whose net month spend exceeds
   *  (funded + carry_in) × 1.05 — the caller computes this from the
   *  envelope_ledger rows + computeEnvelopeSpendForUsers. */
  envelopesOverBudget?: number;
}): BudgetSetupStatus {
  const { setup } = input;
  if (!setup) return "not_started";
  if (!setup.completedAt) return "in_progress";

  if (setup.budgetMethod === "plan_ahead") {
    const budget = setup.methodData.daytoday_budget_cents;
    if (budget > 0 && input.daytodayActualCents > budget * OVER_BUDGET_TOLERANCE) {
      return "over_budget";
    }
  }
  if (setup.budgetMethod === "zero_based" && (input.zeroBasedCategoriesOverBudget ?? 0) > 0) {
    return "over_budget";
  }
  if (setup.budgetMethod === "fifty_thirty_twenty" && input.fiftyThirtyTwentySpendByBucket) {
    const md = setup.fiftyThirtyTwentyData;
    const spend = input.fiftyThirtyTwentySpendByBucket;
    const over = ([
      ["needs", md.needs_target_pct],
      ["wants", md.wants_target_pct],
      ["savings", md.savings_target_pct],
    ] as const).some(([bucket, pct]) => {
      const target = fiftyThirtyTwentyTargetCents(setup.monthlyIncomeCents, pct);
      return target !== null && target > 0 && spend[bucket] > target * OVER_BUDGET_TOLERANCE;
    });
    if (over) return "over_budget";
  }
  if (setup.budgetMethod === "custom" && (input.customBucketsOverTarget ?? 0) > 0) {
    return "over_budget";
  }
  if (setup.budgetMethod === "envelope" && (input.envelopesOverBudget ?? 0) > 0) {
    return "over_budget";
  }
  if (setup.budgetMethod === "pay_yourself_first") {
    const available = setup.payYourselfFirstData.available_to_spend_cents;
    if (available > 0 && (input.payYourselfFirstSpentCents ?? 0) > available * OVER_BUDGET_TOLERANCE) {
      return "over_budget";
    }
    if ((input.payYourselfFirstFlaggedCount ?? 0) > 0) return "needs_attention";
  }

  const sinkingStale = input.sinkingFundUpdatedAts.some((iso) => {
    const d = daysSince(iso);
    return d !== null && d >= SINKING_INACTIVE_DAYS;
  });
  const txnDays = daysSince(input.lastTransactionAt);
  if (sinkingStale || txnDays === null || txnDays >= NO_TRANSACTIONS_DAYS) {
    return "needs_attention";
  }
  return "on_track";
}
