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
 *   2. Savings-transfer detection — BEST-EFFORT (CLAUDE.md rule): the total
 *      moved toward savings across the WHOLE month, from both directions
 *      (inflows to a wealth account + categorized checking outflows to
 *      untracked destinations), vs the target ±5%. 'partial' carries a running
 *      total so a month with real saving never reads as "you did nothing";
 *      'untrackable' (nothing observable) is a distinct state from
 *      'not_detected' — never present a non-detected transfer as confirmed
 *      missing; the client may save to an unconnected account.
 *   3. Flag helpers — client flags/unflags, coach marks reviewed.
 *
 * Behavioral contract: specs/budget-methods.md.
 */

import type { D1Queryable } from "@/lib/db/server-session";
import type { CompoundEnv } from "@/lib/db/env";
import { ledgerForUser } from "@/lib/db/ledger";
import { getHouseholdReadScope } from "@/lib/household";
import { getCashflowExcludedCategoryIdsForUsers, budgetSpendExclusionClause } from "@/lib/categories/system";
import { isWealthAccount } from "@/lib/savings/earmarked";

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
  const trackable = all.filter((t) => t.status !== "untrackable");
  if (trackable.length === 0) {
    return { status: "untrackable", detectedDate: null, detectedAmountCents: null, savedCents: 0 };
  }

  // SUM across members, then compare to the shared household target ONCE.
  // Merging per-member statuses instead would report two 'partial's for a
  // couple who each moved half the target — the household did hit it.
  const savedCents = trackable.reduce((s, t) => s + t.savedCents, 0);
  const threshold = targetCents * (1 - TRANSFER_TOLERANCE);
  const status: SavingsTransferStatus =
    savedCents >= threshold ? "detected" : savedCents > 0 ? "partial" : "not_detected";

  return {
    status,
    // Earliest member date when one exists. Null is expected (and fine) when
    // the target was only reached by summing members — no single leg crossed
    // it, so there is no honest "the transfer landed on" date.
    detectedDate: status === "detected"
      ? trackable.map((t) => t.detectedDate).filter((d): d is string => !!d).sort()[0] ?? null
      : null,
    detectedAmountCents: status === "detected" ? savedCents : null,
    savedCents,
  };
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

export type SavingsTransferStatus = "detected" | "partial" | "not_detected" | "untrackable";

export interface SavingsTransferDetection {
  status: SavingsTransferStatus;
  /** Date the running total first reached the target. Set when 'detected'. */
  detectedDate: string | null;
  /** Total at the moment the target was reached. Set when 'detected'. */
  detectedAmountCents: number | null;
  /** Running total moved toward savings this month, ALWAYS present (0 when
   *  nothing was found). Surfaces "$1,083 of $1,531" in every state — a bare
   *  'not_detected' on a month with real saving reads as "you did nothing",
   *  which is the opposite of what this method should tell someone. */
  savedCents: number;
}

/** ±band on the target that still counts as "hit". Exported so the summary
 *  route's household merge uses the SAME threshold as the per-user detector. */
export const PYF_TRANSFER_TOLERANCE = 0.05;
const TRANSFER_TOLERANCE = PYF_TRANSFER_TOLERANCE;
/** Last calendar day of the month containing `monthStart` (YYYY-MM-DD). */
function monthEndFrom(monthStart: string): string {
  const d = new Date(`${monthStart}T00:00:00Z`);
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).toISOString().slice(0, 10);
}

/**
 * Best-effort savings-transfer detection — how much the user moved toward
 * savings this month, and whether it reached their target.
 *
 * ── Why this is not "one checking outflow matching the target" (2026-08-18) ──
 *
 * It used to be exactly that: a single outbound checking transaction within
 * ±5% of the full target, inside the first 5 days of the month. That shape
 * assumes one monthly lump sum out of checking, and it silently reported
 * `not_detected` for anyone who saves any other way. Four independent misses,
 * all hit by one real household:
 *
 *   1. NO SUMMING — it matched each transaction against the WHOLE target, so
 *      someone saving $250 × 4 never matched anything.
 *   2. FIRST-5-DAYS WINDOW — it assumes a monthly paycheck. A biweekly earner
 *      transfers around each payday (the 12th–14th, the 29th–31st), entirely
 *      outside the window. "First" for them means first relative to a
 *      PAYCHECK, not to the calendar month.
 *   3. CHECKING-OUTFLOW ONLY — a paycheck DIRECT-DEPOSIT SPLIT lands straight
 *      in savings and never appears as a checking outflow at all.
 *   4. Pre-tax 401k/HSA never exist as transactions (by design — those belong
 *      to the savings RATE, not to a target defined as a % of take-home;
 *      mixing bases is the bug `savingsRateBasis` exists to prevent).
 *
 * Now: sum everything that reached savings across the WHOLE month, from both
 * directions, and report progress rather than a boolean.
 *
 * ── What counts ─────────────────────────────────────────────────────────────
 *
 *   A. INFLOWS into a wealth account (destination-based, category-free — works
 *      for a pure PYF user who has no categories at all). Catches the
 *      direct-deposit split and any transfer whose destination is connected.
 *   B. OUTFLOWS from checking tagged with a saving/investing `flow_role`,
 *      whose destination is NOT a connected account (no opposing leg found).
 *      Catches contributions to an UNCONNECTED destination — e.g. a manual
 *      brokerage — which have no inflow leg to observe.
 *
 * B skips anything already counted by A (opposing leg: exact negative amount,
 * ±3 days), so a fully-connected transfer is counted once, not twice.
 * Withdrawals OUT of a wealth account are never counted — they are neither an
 * inflow to wealth nor an outflow from checking (same direction-awareness rule
 * as [[lib/savings/earmarked]]).
 *
 * 'untrackable' (nothing observable) stays a distinct state from
 * 'not_detected' — the UI copy is "status unknown", never "not recorded", and
 * never "missed" (CLAUDE.md rule: detection is best-effort; the client may
 * save somewhere we cannot see).
 *
 * KNOWN PROPERTY: A counts any income-categorised inflow to a wealth account,
 * including interest posted there — same deliberate trade-off documented in
 * [[lib/savings/earmarked]] (no structural signal separates a payroll deposit
 * from interest, and matching on description would be fragile).
 */
export async function detectSavingsTransferForUsers(
  userIds: string[],
  env: CompoundEnv,
  monthStart: string,
  targetCentsByUser: Map<string, number>,
): Promise<Map<string, SavingsTransferDetection>> {
  const out = new Map<string, SavingsTransferDetection>();
  if (userIds.length === 0) return out;
  const untrackable = (): SavingsTransferDetection => ({
    status: "untrackable", detectedDate: null, detectedAmountCents: null, savedCents: 0,
  });
  for (const uid of userIds) out.set(uid, untrackable());

  const ph = userIds.map(() => "?").join(",");
  const [accounts, cats] = await Promise.all([
    env.DB_CORE
      .prepare(
        `SELECT id, user_id, type, subtype, is_manual FROM accounts
         WHERE user_id IN (${ph})
           AND (plaid_item_id IS NULL
                OR plaid_item_id NOT IN (
                  SELECT id FROM plaid_items WHERE user_id IN (${ph}) AND status = 'disconnected'
                ))`,
      )
      .bind(...userIds, ...userIds)
      .all<{ id: string; user_id: string; type: string; subtype: string | null; is_manual: number }>(),
    // Saving/investing categories — may legitimately be EMPTY for a pure PYF
    // user (the method assigns no categories), which is why path A above is
    // category-free and this only powers path B.
    env.DB_CORE
      .prepare(
        `SELECT id, user_id FROM categories
         WHERE user_id IN (${ph}) AND kind = 'transfer' AND flow_role IN ('saving','investing')`,
      )
      .bind(...userIds)
      .all<{ id: string; user_id: string }>(),
  ]);

  const checkingByUser = new Map<string, Set<string>>();
  const wealthByUser = new Map<string, Set<string>>();
  const hasConnectedWealth = new Set<string>();
  for (const a of accounts.results ?? []) {
    const isChecking = a.type === "depository" && a.subtype === "checking";
    if (isChecking) {
      const set = checkingByUser.get(a.user_id) ?? new Set<string>();
      set.add(a.id);
      checkingByUser.set(a.user_id, set);
      continue;
    }
    if (!isWealthAccount(a.type, a.subtype ?? "")) continue;
    const set = wealthByUser.get(a.user_id) ?? new Set<string>();
    set.add(a.id);
    wealthByUser.set(a.user_id, set);
    // A manual account produces no transactions, so it can never yield an
    // inflow — it does not by itself make the user trackable.
    if (a.is_manual === 0) hasConnectedWealth.add(a.user_id);
  }

  const ewbCatIds = new Set((cats.results ?? []).map((c) => c.id));
  const hasEwbCats = new Set((cats.results ?? []).map((c) => c.user_id));

  // Trackable when there is SOMETHING observable: a connected wealth account
  // (path A) or tagged categories to read checking outflows through (path B).
  const trackable = userIds.filter(
    (uid) =>
      (checkingByUser.get(uid)?.size ?? 0) > 0 &&
      (targetCentsByUser.get(uid) ?? 0) > 0 &&
      (hasConnectedWealth.has(uid) || hasEwbCats.has(uid)),
  );
  if (trackable.length === 0) return out;

  // Whole month. Account/category filtering happens in JS: the sets differ per
  // user, and pushing them into SQL would blow D1's 100-bind cap on the
  // coach-roster path (which chunks users, not accounts).
  const monthEnd = monthEndFrom(monthStart);
  const tph = trackable.map(() => "?").join(",");
  const txns = await ledgerForUser(trackable[0]!, env)
    .prepare(
      `SELECT id, user_id, account_id, category_id, amount_cents, date FROM transactions
       WHERE user_id IN (${tph}) AND date >= ? AND date <= ? AND amount_cents != 0
       ORDER BY date ASC`,
    )
    .bind(...trackable, monthStart, monthEnd)
    .all<{ id: string; user_id: string; account_id: string; category_id: string | null; amount_cents: number; date: string }>();

  interface Leg { id: string; cents: number; date: string }
  const inflows = new Map<string, Leg[]>();          // path A — arrived in wealth
  const outflowCandidates = new Map<string, Leg[]>(); // path B — left checking, tagged
  const wealthInflowIds = new Set<string>();

  for (const t of txns.results ?? []) {
    if (t.amount_cents < 0 && wealthByUser.get(t.user_id)?.has(t.account_id)) {
      const list = inflows.get(t.user_id) ?? [];
      list.push({ id: t.id, cents: -t.amount_cents, date: t.date });
      inflows.set(t.user_id, list);
      wealthInflowIds.add(t.id);
    } else if (
      t.amount_cents > 0 &&
      checkingByUser.get(t.user_id)?.has(t.account_id) &&
      t.category_id && ewbCatIds.has(t.category_id)
    ) {
      const list = outflowCandidates.get(t.user_id) ?? [];
      list.push({ id: t.id, cents: t.amount_cents, date: t.date });
      outflowCandidates.set(t.user_id, list);
    }
  }

  // Dedup via CONFIRMED transfer_pairs, not an amount+date heuristic. A fuzzy
  // "same amount within ±3 days" match collapses two genuinely DIFFERENT
  // transfers that happen to look alike — e.g. a $250 payroll split into
  // savings on the 12th and a $250 contribution to an unconnected brokerage on
  // the 14th, which is exactly the real household's biweekly pattern. That
  // would have halved their number.
  //
  // Pairing coverage is complete here in a way it isn't for the savings-rate
  // window: this detector only ever runs on the CURRENT month (or the previous
  // one for an early-month score), and pairing has been live since 2026-05-26 —
  // so there are no unpaired legacy rows to fall back for.
  const candidateIds = [...outflowCandidates.values()].flat().map((l) => l.id);
  const pairedToWealth = new Set<string>();
  if (candidateIds.length > 0) {
    const cph = candidateIds.map(() => "?").join(",");
    const pairs = await ledgerForUser(trackable[0]!, env)
      .prepare(
        `SELECT outflow_txn_id, inflow_txn_id FROM transfer_pairs
         WHERE status = 'confirmed' AND outflow_txn_id IN (${cph})`,
      )
      .bind(...candidateIds)
      .all<{ outflow_txn_id: string | null; inflow_txn_id: string | null }>();
    for (const p of pairs.results ?? []) {
      // Skip the outflow ONLY when its counterpart is an inflow we already
      // counted — otherwise the money left checking for somewhere untracked
      // and the outflow is the only evidence it happened.
      if (p.outflow_txn_id && p.inflow_txn_id && wealthInflowIds.has(p.inflow_txn_id)) {
        pairedToWealth.add(p.outflow_txn_id);
      }
    }
  }

  for (const uid of trackable) {
    const target = targetCentsByUser.get(uid) ?? 0;
    const events: Leg[] = (inflows.get(uid) ?? []).map((l) => ({ ...l }));
    for (const cand of outflowCandidates.get(uid) ?? []) {
      if (pairedToWealth.has(cand.id)) continue; // already counted as an inflow
      events.push({ ...cand });
    }

    events.sort((a, b) => a.date.localeCompare(b.date));
    const threshold = target * (1 - TRANSFER_TOLERANCE);
    let running = 0;
    let hitDate: string | null = null;
    for (const e of events) {
      running += e.cents;
      if (hitDate === null && running >= threshold) hitDate = e.date;
    }

    const status: SavingsTransferStatus =
      running >= threshold ? "detected" : running > 0 ? "partial" : "not_detected";
    out.set(uid, {
      status,
      detectedDate:        status === "detected" ? hitDate : null,
      detectedAmountCents: status === "detected" ? running : null,
      savedCents:          running,
    });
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
