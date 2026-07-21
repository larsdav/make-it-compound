/**
 * Pay Yourself First data layer (Sprint 6).
 *
 * PYF has NO transaction categories — that is the method (CLAUDE.md rule):
 * transactions flow into a plain feed, never get bucket/category metadata,
 * and the only numbers are the savings target and available-to-spend
 * (income − savings_target_cents, nothing else subtracted). Both derived
 * values live in budget_setup.method_data and are recomputed on every save.
 *
 * Three concerns live here:
 *   1. Month activity — total cash-flow spend + the transaction feed, with
 *      each row's coach-review flag (pyf_flagged_transactions, compound-core;
 *      same cross-DB shape as the 50/30/20 mappings).
 *   2. Savings-transfer detection — BEST-EFFORT (CLAUDE.md rule): an outbound
 *      checking transaction matching the target ±5% in the first 5 days of
 *      the month. 'untrackable' (no savings account connected) is a distinct
 *      state from 'not_detected' — never present a non-detected transfer as
 *      confirmed missing; the client may save to an unconnected account.
 *   3. Flag helpers — client flags/unflags, coach marks reviewed.
 *
 * Behavioral contract: specs/budget-methods.md.
 */

import type { D1Queryable } from "@/lib/db/server-session";
import type { CompoundEnv } from "@/lib/db/env";
import { ledgerForUser } from "@/lib/db/ledger";
import { getHouseholdReadScope } from "@/lib/household";
import { getCashflowExcludedCategoryIdsForUsers, budgetSpendExclusionClause } from "@/lib/categories/system";

export interface PayYourselfFirstTxn {
  id: string;
  merchant: string;
  amountCents: number;
  date: string;
  /** Client flagged it for coach review (open flag only). */
  flagged: boolean;
}

export interface PayYourselfFirstMonthActivity {
  /** Current-month BUDGET-JUDGMENT spend, month-bounded on both ends
   *  (budgetSpendExclusionClause: transfers/rewards excluded — the savings
   *  transfer itself never counts as spending — and one-off rows dropped).
   *  Same basis as the safe-to-spend helper's PYF override and the pace
   *  alert, so page/hero/push/alert all agree. */
  spentCents: number;
  /** Current-month spend transactions, newest first. */
  transactions: PayYourselfFirstTxn[];
  /** OPEN flags (reviewed_at IS NULL), not bounded to the month — these are
   *  the coach's agenda items until reviewed. */
  flaggedCount: number;
}

/**
 * Merge per-user PayYourselfFirstMonthActivity results (over a household's
 * userIds) into one household total: spend + flag counts summed, transactions
 * concatenated newest-first. PYF has no buckets, so this is a plain sum.
 */
export function mergePayYourselfFirstActivity(
  acts: PayYourselfFirstMonthActivity[],
): PayYourselfFirstMonthActivity {
  let spentCents = 0;
  let flaggedCount = 0;
  const transactions: PayYourselfFirstTxn[] = [];
  for (const a of acts) {
    spentCents += a.spentCents;
    flaggedCount += a.flaggedCount;
    transactions.push(...a.transactions);
  }
  transactions.sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0));
  return { spentCents, transactions, flaggedCount };
}

/**
 * Household-merged PYF activity for one budget OWNER — both spouses' spend +
 * flags count against the shared available-to-spend. Convenience for
 * single-subject callers (coach client detail, AI summaries).
 */
export async function householdPayYourselfFirstActivity(
  env: CompoundEnv,
  ownerId: string,
  monthStart: string,
): Promise<PayYourselfFirstMonthActivity> {
  const scope = await getHouseholdReadScope(ownerId, env);
  return mergePayYourselfFirstActivity([
    ...(await computePayYourselfFirstActivityForUsers(scope.userIds, env, monthStart)).values(),
  ]);
}

/**
 * Household savings-transfer detection for one budget OWNER: either spouse may
 * have made the transfer against the shared target. Detected if ANY member's
 * account shows it (earliest date, summed amounts). Convenience for
 * single-subject callers (PYF summary route, coach detail, AI summaries).
 */
export async function householdSavingsTransfer(
  env: CompoundEnv,
  ownerId: string,
  monthStart: string,
  targetCents: number,
): Promise<SavingsTransferDetection> {
  const scope = await getHouseholdReadScope(ownerId, env);
  const map = await detectSavingsTransferForUsers(
    scope.userIds, env, monthStart,
    new Map(scope.userIds.map((uid) => [uid, targetCents])),
  );
  const all = scope.userIds.map((uid) => map.get(uid)).filter((t): t is SavingsTransferDetection => !!t);
  const detected = all.filter((t) => t.status === "detected");
  if (detected.length > 0) {
    return {
      status: "detected",
      detectedDate: detected.map((t) => t.detectedDate).filter((d): d is string => !!d).sort()[0] ?? null,
      detectedAmountCents: detected.reduce((s, t) => s + (t.detectedAmountCents ?? 0), 0),
    };
  }
  if (all.some((t) => t.status === "not_detected")) {
    return { status: "not_detected", detectedDate: null, detectedAmountCents: null };
  }
  return { status: "untrackable", detectedDate: null, detectedAmountCents: null };
}

/** 'YYYY-MM-01' → 'YYYY-MM-<last day>' for that month. */
function lastDayOfMonth(monthStart: string): string {
  const y = Number(monthStart.slice(0, 4));
  const m = Number(monthStart.slice(5, 7));
  return `${monthStart.slice(0, 8)}${new Date(Date.UTC(y, m, 0)).getUTCDate()}`;
}

/**
 * Current-month spend + feed + open-flag counts for a set of PYF users.
 * Roster reads are cross-tenant: routed via the first user's ledger store,
 * same as lib/coach/roster.ts. Keep ids per call ≤ 10 (D1 bound-param limit).
 */
export async function computePayYourselfFirstActivityForUsers(
  userIds: string[],
  env: CompoundEnv,
  monthStart: string,
): Promise<Map<string, PayYourselfFirstMonthActivity>> {
  const out = new Map<string, PayYourselfFirstMonthActivity>();
  if (userIds.length === 0) return out;
  for (const uid of userIds) out.set(uid, { spentCents: 0, transactions: [], flaggedCount: 0 });

  const ph = userIds.map(() => "?").join(",");
  const excludedCatIds = await getCashflowExcludedCategoryIdsForUsers(userIds, env);
  const cashExcl = budgetSpendExclusionClause(excludedCatIds);

  // Bounded on BOTH ends. The original `date >= ?`-only filter let a
  // future-dated row (a manual entry dated next month) count against THIS
  // month's available-to-spend — and diverge from the month-bounded
  // safe-to-spend helper feeding the hero/push (2026-07-21).
  const monthEnd = lastDayOfMonth(monthStart);

  const [txns, flags] = await Promise.all([
    ledgerForUser(userIds[0]!, env)
      .prepare(
        `SELECT id, user_id, COALESCE(merchant_name, name) AS merchant, amount_cents, date
         FROM transactions
         WHERE user_id IN (${ph}) AND date >= ? AND date <= ? AND amount_cents > 0${cashExcl.sql}
         ORDER BY date DESC`,
      )
      .bind(...userIds, monthStart, monthEnd, ...cashExcl.binds)
      .all<{ id: string; user_id: string; merchant: string | null; amount_cents: number; date: string }>(),
    env.DB_CORE
      .prepare(
        `SELECT user_id, transaction_id FROM pyf_flagged_transactions
         WHERE user_id IN (${ph}) AND reviewed_at IS NULL`,
      )
      .bind(...userIds)
      .all<{ user_id: string; transaction_id: string }>(),
  ]);

  const flaggedByUser = new Map<string, Set<string>>();
  for (const f of flags.results ?? []) {
    const set = flaggedByUser.get(f.user_id) ?? new Set<string>();
    set.add(f.transaction_id);
    flaggedByUser.set(f.user_id, set);
  }
  for (const [uid, set] of flaggedByUser) {
    const entry = out.get(uid);
    if (entry) entry.flaggedCount = set.size;
  }

  for (const t of txns.results ?? []) {
    const entry = out.get(t.user_id);
    if (!entry) continue;
    entry.spentCents += t.amount_cents;
    entry.transactions.push({
      id:          t.id,
      merchant:    t.merchant ?? "Unknown",
      amountCents: t.amount_cents,
      date:        t.date,
      flagged:     flaggedByUser.get(t.user_id)?.has(t.id) ?? false,
    });
  }
  return out;
}

// ── Savings-transfer detection ───────────────────────────────────────────────

export type SavingsTransferStatus = "detected" | "not_detected" | "untrackable";

export interface SavingsTransferDetection {
  status: SavingsTransferStatus;
  /** Set when status === 'detected'. */
  detectedDate: string | null;
  detectedAmountCents: number | null;
}

const TRANSFER_WINDOW_DAYS = 5;
const TRANSFER_TOLERANCE = 0.05;

function addDays(isoDate: string, days: number): string {
  const d = new Date(`${isoDate}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/**
 * Best-effort savings-transfer detection: an outbound transaction from a
 * checking account matching the user's target ±5% within the first 5 days of
 * the month. ALL connected checking accounts are scanned (a client with
 * multiple savings destinations still transfers out of checking). Users
 * without a connected savings account are 'untrackable' — the UI copy for
 * that state is "Transfer status unknown", never "not recorded".
 */
export async function detectSavingsTransferForUsers(
  userIds: string[],
  env: CompoundEnv,
  monthStart: string,
  targetCentsByUser: Map<string, number>,
): Promise<Map<string, SavingsTransferDetection>> {
  const out = new Map<string, SavingsTransferDetection>();
  if (userIds.length === 0) return out;
  for (const uid of userIds) {
    out.set(uid, { status: "untrackable", detectedDate: null, detectedAmountCents: null });
  }

  const ph = userIds.map(() => "?").join(",");
  const accounts = await env.DB_CORE
    .prepare(
      `SELECT id, user_id, type, subtype FROM accounts
       WHERE user_id IN (${ph})
         AND (plaid_item_id IS NULL
              OR plaid_item_id NOT IN (
                SELECT id FROM plaid_items WHERE user_id IN (${ph}) AND status = 'disconnected'
              ))`,
    )
    .bind(...userIds, ...userIds)
    .all<{ id: string; user_id: string; type: string; subtype: string | null }>();

  const checkingByUser = new Map<string, Set<string>>();
  const hasSavingsByUser = new Set<string>();
  for (const a of accounts.results ?? []) {
    if (a.type !== "depository") continue;
    if (a.subtype === "checking") {
      const set = checkingByUser.get(a.user_id) ?? new Set<string>();
      set.add(a.id);
      checkingByUser.set(a.user_id, set);
    } else {
      // savings / money market / CD — any non-checking depository counts as a
      // trackable savings destination.
      hasSavingsByUser.add(a.user_id);
    }
  }

  const trackable = userIds.filter(
    (uid) => hasSavingsByUser.has(uid) && (checkingByUser.get(uid)?.size ?? 0) > 0 && (targetCentsByUser.get(uid) ?? 0) > 0,
  );
  if (trackable.length === 0) return out;
  for (const uid of trackable) {
    out.set(uid, { status: "not_detected", detectedDate: null, detectedAmountCents: null });
  }

  // Raw first-window outflows — deliberately NO transfer exclusion here: the
  // savings transfer IS a transfer. Amount/account filtering happens in JS
  // (the ±5% band differs per user).
  const windowEnd = addDays(monthStart, TRANSFER_WINDOW_DAYS);
  const tph = trackable.map(() => "?").join(",");
  const txns = await ledgerForUser(trackable[0]!, env)
    .prepare(
      `SELECT user_id, account_id, amount_cents, date FROM transactions
       WHERE user_id IN (${tph}) AND date >= ? AND date <= ? AND amount_cents > 0
       ORDER BY date ASC`,
    )
    .bind(...trackable, monthStart, windowEnd)
    .all<{ user_id: string; account_id: string; amount_cents: number; date: string }>();

  for (const t of txns.results ?? []) {
    const entry = out.get(t.user_id);
    if (!entry || entry.status === "detected") continue;
    if (!checkingByUser.get(t.user_id)?.has(t.account_id)) continue;
    const target = targetCentsByUser.get(t.user_id) ?? 0;
    if (Math.abs(t.amount_cents - target) <= target * TRANSFER_TOLERANCE) {
      entry.status = "detected";
      entry.detectedDate = t.date;
      entry.detectedAmountCents = t.amount_cents;
    }
  }
  return out;
}

// ── Coach-review flags ───────────────────────────────────────────────────────

/** Client flags/unflags a transaction for coach review. Flagging upserts and
 *  re-opens (clears any prior review); unflagging deletes the row. Returns
 *  whether a row was actually written/removed. */
export async function dbSetTransactionFlag(
  db: D1Queryable,
  userId: string,
  transactionId: string,
  flagged: boolean,
): Promise<void> {
  if (flagged) {
    await db
      .prepare(
        `INSERT INTO pyf_flagged_transactions (id, user_id, transaction_id)
         VALUES (?, ?, ?)
         ON CONFLICT(user_id, transaction_id) DO UPDATE SET
           flagged_at  = strftime('%Y-%m-%dT%H:%M:%fZ','now'),
           reviewed_at = NULL,
           reviewed_by = NULL`,
      )
      .bind(crypto.randomUUID(), userId, transactionId)
      .run();
  } else {
    await db
      .prepare(`DELETE FROM pyf_flagged_transactions WHERE user_id = ? AND transaction_id = ?`)
      .bind(userId, transactionId)
      .run();
  }
}

/** Coach marks a client's flag reviewed (kept, not deleted — the row records
 *  that the conversation happened). Returns true when an open flag existed. */
export async function dbMarkFlagReviewed(
  db: D1Queryable,
  userId: string,
  transactionId: string,
  coachId: string,
): Promise<boolean> {
  const result = await db
    .prepare(
      `UPDATE pyf_flagged_transactions
       SET reviewed_at = strftime('%Y-%m-%dT%H:%M:%fZ','now'), reviewed_by = ?
       WHERE user_id = ? AND transaction_id = ? AND reviewed_at IS NULL`,
    )
    .bind(coachId, userId, transactionId)
    .run();
  return (result.meta?.changes ?? 0) > 0;
}

export interface OpenFlaggedTransaction {
  transactionId: string;
  flaggedAt: string;
  merchant: string;
  amountCents: number;
  date: string;
}

/** Open flags for one user, joined (in JS — cross-DB) against the ledger so
 *  the coach detail panel can render merchant/amount/date. */
export async function dbListOpenFlaggedTransactions(
  env: CompoundEnv,
  userId: string,
): Promise<OpenFlaggedTransaction[]> {
  const flags = await env.DB_CORE
    .prepare(
      `SELECT transaction_id, flagged_at FROM pyf_flagged_transactions
       WHERE user_id = ? AND reviewed_at IS NULL
       ORDER BY flagged_at DESC LIMIT 50`,
    )
    .bind(userId)
    .all<{ transaction_id: string; flagged_at: string }>();
  const rows = flags.results ?? [];
  if (rows.length === 0) return [];

  // ≤ 50 ids per the LIMIT above — inside the D1 bound-param budget.
  const ph = rows.map(() => "?").join(",");
  const txns = await ledgerForUser(userId, env)
    .prepare(
      `SELECT id, COALESCE(merchant_name, name) AS merchant, amount_cents, date
       FROM transactions WHERE user_id = ? AND id IN (${ph})`,
    )
    .bind(userId, ...rows.map((r) => r.transaction_id))
    .all<{ id: string; merchant: string | null; amount_cents: number; date: string }>();
  const byId = new Map((txns.results ?? []).map((t) => [t.id, t]));

  return rows.flatMap((r) => {
    const t = byId.get(r.transaction_id);
    if (!t) return [];
    return [{
      transactionId: r.transaction_id,
      flaggedAt:     r.flagged_at,
      merchant:      t.merchant ?? "Unknown",
      amountCents:   t.amount_cents,
      date:          t.date,
    }];
  });
}
