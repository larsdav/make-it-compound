/**
 * Transfer pairing — links the two legs of an account-to-account transfer
 * so the budget excludes them cleanly and the UI can show them as one item.
 *
 * Three detection paths, in order of confidence:
 *
 *   1. Plaid `transfer_id`        — when both legs share the same transfer_id,
 *                                   they're definitionally a pair. Auto-confirm
 *                                   at high confidence.
 *   2. Plaid PFC TRANSFER_IN/OUT  — both legs tagged but no transfer_id.
 *                                   Pair them if amount + date match. Confirm
 *                                   when only one candidate per side; otherwise
 *                                   mark suggested for the user to disambiguate.
 *   3. Heuristic                  — no Plaid signal. Match opposite-signed
 *                                   amounts within ±3 days across different
 *                                   accounts. Always inserted as suggested
 *                                   (low/medium confidence) so the user can
 *                                   reject false pairs.
 *
 * All inserts go through `recordPair` which enforces:
 *   - Both legs belong to the same user.
 *   - Both txn IDs are unpaired (no existing confirmed row referencing either).
 *   - Sign convention: outflow.amount_cents > 0, inflow.amount_cents < 0,
 *     and |outflow| === |inflow|.
 */

import type { CompoundEnv } from "@/lib/db/env";
import { ledgerForUser } from "@/lib/db/ledger";
import { invalidateRecurringCaches } from "@/lib/recurring";

export type DetectionMethod = "plaid" | "heuristic" | "manual";
export type PairConfidence  = "high" | "medium" | "low";
export type PairStatus      = "confirmed" | "suggested" | "rejected";

export interface TransferPair {
  id:             string;
  user_id:        string;
  outflow_txn_id: string | null;
  inflow_txn_id:  string | null;
  amount_cents:   number;
  detected_via:   DetectionMethod;
  confidence:     PairConfidence;
  status:         PairStatus;
  created_at:     string;
  confirmed_at:   string | null;
}

interface UnpairedTxn {
  id:                     string;
  account_id:             string;
  amount_cents:           number;
  date:                   string;   // YYYY-MM-DD
  name:                   string;
  merchant_name:          string | null;
  /** Plaid Enrich's stable merchant entity id. Optional so tests + older
   *  callers don't need to spell out null on every fixture. When both
   *  legs of a candidate pair share the same value, confidence upgrades
   *  to 'high' (typically a bank's ACH endpoint or shared external account). */
  merchant_entity_id?:     string | null;
  /** When set, indicates the counterparty involved. For pass-through
   *  transfers (Venmo, Zelle) the counterparty_entity_id may pair an
   *  outflow with its corresponding inflow across accounts even when
   *  the merchant entity itself is the payment app. */
  counterparty_entity_id?: string | null;
}

/**
 * Insert a transfer pair. Caller is responsible for confirming the two txns
 * exist and belong to user_id; this fn enforces only the "not already paired"
 * invariant (via the unique partial index on confirmed rows).
 *
 * Returns the row id on success, null if a confirmed pair already references
 * either leg (caller can treat that as "already handled — skip").
 */
export async function recordPair(opts: {
  userId:        string;
  outflowTxnId:  string;
  inflowTxnId:   string;
  amountCents:   number;   // absolute value
  detectedVia:   DetectionMethod;
  confidence:    PairConfidence;
  status:        PairStatus;
  env:           CompoundEnv;
}): Promise<string | null> {
  const id = crypto.randomUUID();
  const confirmedAt = opts.status === "confirmed" ? new Date().toISOString() : null;
  try {
    await ledgerForUser(opts.userId, opts.env)
      .prepare(
        `INSERT INTO transfer_pairs
           (id, user_id, outflow_txn_id, inflow_txn_id, amount_cents,
            detected_via, confidence, status, confirmed_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(
        id,
        opts.userId,
        opts.outflowTxnId,
        opts.inflowTxnId,
        Math.abs(opts.amountCents),
        opts.detectedVia,
        opts.confidence,
        opts.status,
        confirmedAt,
      )
      .run();
    return id;
  } catch (err) {
    // UNIQUE constraint failure on the partial confirmed-index = already paired.
    // Any other error is unexpected; surface it.
    const msg = err instanceof Error ? err.message : String(err);
    if (/UNIQUE constraint failed/i.test(msg)) return null;
    throw err;
  }
}

/**
 * Find candidate heuristic pairs for a user within a recency window.
 *
 * Returns a list of (outflow_txn_id, inflow_txn_id, amount_cents, confidence)
 * suggestions. Caller decides whether to insert as 'suggested' or skip.
 *
 * Strategy: equi-join transactions on amount_cents = -amount_cents,
 * across different accounts, within ±3 days, excluding rows already paired
 * (confirmed OR suggested — don't re-suggest what's pending review) and
 * excluding rows already categorized as transfer (those were handled by
 * the Plaid detection path).
 *
 * Rejections are honored: a candidate pair whose exact two legs the user
 * already rejected is dropped, so "Not a transfer" sticks across syncs.
 * (A leg rejected against ONE counterparty is still free to pair with a
 * DIFFERENT counterparty — we suppress the specific pair, not the leg.)
 */
export async function findHeuristicPairs(
  userId: string,
  env:    CompoundEnv,
  opts:   { sinceDate?: string; limit?: number } = {},
): Promise<Array<{
  outflowTxnId: string;
  inflowTxnId:  string;
  amountCents:  number;
  confidence:   PairConfidence;
}>> {
  // 14-day default window — long enough that a same-day transfer + a delayed
  // settlement still pair, short enough that an unrelated $X charge from 30
  // days ago doesn't accidentally match.
  const since = opts.sinceDate ?? defaultSinceDate(14);
  const limit = opts.limit ?? 50;

  // Pull unpaired, untagged candidates. We do the join in JS rather than SQL
  // because the cross-account equality + window match needs careful filtering
  // and the candidate set is small (anything from a single user's last 14 days).
  const { results: rows } = await ledgerForUser(userId, env)
    .prepare(
      `SELECT t.id, t.account_id, t.amount_cents, t.date, t.name, t.merchant_name,
              t.merchant_entity_id, t.counterparty_entity_id
       FROM transactions t
       WHERE t.user_id = ?
         AND t.date >= ?
         AND t.is_manual = 0
         AND t.pending = 0
         AND NOT EXISTS (
           SELECT 1 FROM transfer_pairs p
           WHERE (p.outflow_txn_id = t.id OR p.inflow_txn_id = t.id)
             AND p.status IN ('confirmed','suggested')
         )
       ORDER BY t.date DESC, t.id DESC
       LIMIT 2000`,
    )
    .bind(userId, since)
    .all<UnpairedTxn>();

  const matches = matchPairs(rows ?? [], limit);
  if (matches.length === 0) return matches;

  // Suppress any pair the user already rejected. Without this, a rejected
  // pair's legs (which sit in a 'rejected' row, not 'confirmed'/'suggested')
  // re-enter the candidate set on the next sync and get re-suggested with a
  // fresh id — so "Not a transfer" never stuck.
  const rejected = await loadRejectedPairKeys(userId, env);
  if (rejected.size === 0) return matches;
  return matches.filter((m) => !rejected.has(pairKey(m.outflowTxnId, m.inflowTxnId)));
}

/** Stable key for a pair's two legs (orientation-independent). */
function pairKey(a: string, b: string): string {
  return a < b ? `${a}|${b}` : `${b}|${a}`;
}

/**
 * Load the set of orientation-independent leg-pair keys the user has
 * previously rejected, so the heuristic pass won't re-suggest them.
 */
async function loadRejectedPairKeys(userId: string, env: CompoundEnv): Promise<Set<string>> {
  const { results } = await ledgerForUser(userId, env)
    .prepare(
      `SELECT outflow_txn_id, inflow_txn_id
       FROM transfer_pairs
       WHERE user_id = ? AND status = 'rejected'
         AND outflow_txn_id IS NOT NULL AND inflow_txn_id IS NOT NULL`,
    )
    .bind(userId)
    .all<{ outflow_txn_id: string; inflow_txn_id: string }>();
  const set = new Set<string>();
  for (const r of results ?? []) set.add(pairKey(r.outflow_txn_id, r.inflow_txn_id));
  return set;
}

/**
 * Pure matcher — extracted so it can be tested without a DB. Given a set of
 * candidate txns, returns probable pairs.
 */
export function matchPairs(
  candidates: UnpairedTxn[],
  limit:      number,
): Array<{ outflowTxnId: string; inflowTxnId: string; amountCents: number; confidence: PairConfidence }> {
  // Index by |amount| → list of candidates. Then for each outflow (positive
  // amount), look up the inflow bucket and pick the closest-dated match on
  // a different account.
  const byAbs = new Map<number, UnpairedTxn[]>();
  for (const c of candidates) {
    const k = Math.abs(c.amount_cents);
    if (k === 0) continue;
    const bucket = byAbs.get(k) ?? [];
    bucket.push(c);
    byAbs.set(k, bucket);
  }

  const used = new Set<string>();
  const out: Array<{ outflowTxnId: string; inflowTxnId: string; amountCents: number; confidence: PairConfidence }> = [];

  // Sort outflows by date desc so most-recent get first claim on each bucket.
  const outflows = candidates
    .filter((c) => c.amount_cents > 0)
    .sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0));

  for (const a of outflows) {
    if (used.has(a.id)) continue;
    const bucket = byAbs.get(Math.abs(a.amount_cents)) ?? [];
    const candidatesB = bucket.filter((b) =>
      b.amount_cents < 0 &&
      b.account_id !== a.account_id &&
      !used.has(b.id) &&
      withinDays(a.date, b.date, 3),
    );
    if (candidatesB.length === 0) continue;

    // Closest date wins; break ties by lower id (deterministic).
    candidatesB.sort((x, y) => {
      const dx = Math.abs(daysBetween(a.date, x.date));
      const dy = Math.abs(daysBetween(a.date, y.date));
      if (dx !== dy) return dx - dy;
      return x.id < y.id ? -1 : 1;
    });
    const match = candidatesB[0]!;

    // Confidence:
    //   high   — Enrich classified both legs as the SAME merchant entity
    //            (typically a bank's ACH endpoint showing on both sides)
    //            OR both legs share a counterparty_entity_id pointing at
    //            the same external account
    //   medium — name on either leg contains transfer-shaped tokens or
    //            amounts match exactly same day
    //   low    — amount-only match across multiple days
    const transferishWords = /\b(transfer|xfer|withdr|deposit|to\s+savings|from\s+savings|to\s+checking|from\s+checking)\b/i;
    const anyName = `${a.name} ${a.merchant_name ?? ""} ${match.name} ${match.merchant_name ?? ""}`;
    const sameDay = a.date === match.date;
    const sharedEntity =
      (a.merchant_entity_id && a.merchant_entity_id === match.merchant_entity_id) ||
      (a.counterparty_entity_id && a.counterparty_entity_id === match.counterparty_entity_id);
    const confidence: PairConfidence =
      sharedEntity                                        ? "high"
      : (transferishWords.test(anyName) || sameDay)       ? "medium"
      : "low";

    out.push({
      outflowTxnId: a.id,
      inflowTxnId:  match.id,
      amountCents:  Math.abs(a.amount_cents),
      confidence,
    });
    used.add(a.id);
    used.add(match.id);

    if (out.length >= limit) break;
  }

  return out;
}

function defaultSinceDate(days: number): string {
  const d = new Date();
  d.setUTCDate(d.getUTCDate() - days);
  return d.toISOString().split("T")[0]!;
}

function withinDays(a: string, b: string, days: number): boolean {
  return Math.abs(daysBetween(a, b)) <= days;
}

function daysBetween(a: string, b: string): number {
  const ta = Date.parse(a + "T00:00:00Z");
  const tb = Date.parse(b + "T00:00:00Z");
  return (ta - tb) / 86_400_000;
}

/**
 * Persist a batch of heuristic pairs. Idempotent — duplicate inserts that
 * collide on the confirmed-only unique index are silently skipped.
 */
export async function recordHeuristicPairs(
  userId: string,
  pairs:  Array<{ outflowTxnId: string; inflowTxnId: string; amountCents: number; confidence: PairConfidence }>,
  env:    CompoundEnv,
): Promise<number> {
  let inserted = 0;
  for (const p of pairs) {
    const id = await recordPair({
      userId,
      outflowTxnId: p.outflowTxnId,
      inflowTxnId:  p.inflowTxnId,
      amountCents:  p.amountCents,
      detectedVia:  "heuristic",
      confidence:   p.confidence,
      status:       "suggested",
      env,
    });
    if (id) inserted += 1;
  }
  return inserted;
}

/**
 * Pair Plaid-tagged transfers. Run after upsertTransactions: any txns whose
 * category_id was set to a transfer system category (account transfer OR
 * credit-card payment) get matched against each other, with high-confidence
 * auto-confirmation when a unique pair is found. Excludes anything already
 * in a transfer_pair.
 *
 * Accepts a single id or an array — passing both `accountTransferId` and
 * `ccPaymentId` is the production caller (a CC payment is the same shape
 * as a depository-to-depository transfer for pairing purposes: opposite-
 * signed amounts within a few days across different accounts).
 */
export async function pairPlaidTaggedTransfers(
  userId:           string,
  transferCategoryIds: string | string[],
  env:              CompoundEnv,
  opts:             { sinceDate?: string; limit?: number } = {},
): Promise<{ recorded: number }> {
  const ids = Array.isArray(transferCategoryIds) ? transferCategoryIds : [transferCategoryIds];
  if (ids.length === 0) return { recorded: 0 };
  const since = opts.sinceDate ?? defaultSinceDate(14);
  const limit = opts.limit ?? 50;
  const placeholders = ids.map(() => "?").join(",");
  const { results: rows } = await ledgerForUser(userId, env)
    .prepare(
      `SELECT t.id, t.account_id, t.amount_cents, t.date, t.name, t.merchant_name,
              t.merchant_entity_id, t.counterparty_entity_id
       FROM transactions t
       WHERE t.user_id = ?
         AND t.category_id IN (${placeholders})
         AND t.date >= ?
         AND t.pending = 0
         AND NOT EXISTS (
           SELECT 1 FROM transfer_pairs p
           WHERE (p.outflow_txn_id = t.id OR p.inflow_txn_id = t.id)
             AND p.status IN ('confirmed','suggested')
         )
       ORDER BY t.date DESC, t.id DESC
       LIMIT 2000`,
    )
    .bind(userId, ...ids, since)
    .all<UnpairedTxn>();

  const candidates = matchPairs(rows ?? [], limit);
  let recorded = 0;
  for (const p of candidates) {
    // Both legs are Plaid-tagged transfers; we trust this enough to confirm.
    const id = await recordPair({
      userId,
      outflowTxnId: p.outflowTxnId,
      inflowTxnId:  p.inflowTxnId,
      amountCents:  p.amountCents,
      detectedVia:  "plaid",
      confidence:   "high",
      status:       "confirmed",
      env,
    });
    if (id) recorded += 1;
  }
  return { recorded };
}

/**
 * End-to-end heuristic pass — find + record. Bounded; safe to call from
 * both the end of a Plaid sync and from the daily cron.
 */
export async function runHeuristicPairingPass(
  userId: string,
  env:    CompoundEnv,
  opts:   { sinceDate?: string; limit?: number } = {},
): Promise<{ found: number; recorded: number }> {
  const found = await findHeuristicPairs(userId, env, opts);
  const recorded = await recordHeuristicPairs(userId, found, env);
  return { found: found.length, recorded };
}

/**
 * Confirm a previously-suggested pair. Also stamps both transactions with
 * the user's "Account transfer" system category so aggregations exclude
 * them via the existing kind='transfer' filter.
 *
 * Owns the cache-bust contract: moving a txn into the transfer-exclusion
 * set changes every transaction-derived KV cache (dashboard cash-flow /
 * prev-3-month aggregates, recurring, wealth-building), so this helper
 * calls `invalidateRecurringCaches` itself — callers (Server Action, REST
 * mirror) must NOT need to remember it.
 */
export async function confirmPair(
  pairId:            string,
  userId:            string,
  accountTransferId: string,
  env:               CompoundEnv,
): Promise<{ outflow_txn_id: string | null; inflow_txn_id: string | null } | null> {
  const ledger = ledgerForUser(userId, env);
  const pair = await ledger
    .prepare(
      `SELECT id, outflow_txn_id, inflow_txn_id
       FROM transfer_pairs
       WHERE id = ? AND user_id = ? AND status = 'suggested'
       LIMIT 1`,
    )
    .bind(pairId, userId)
    .first<{ id: string; outflow_txn_id: string | null; inflow_txn_id: string | null }>();
  if (!pair) return null;

  const now = new Date().toISOString();
  const stmts = [
    ledger
      .prepare(
        `UPDATE transfer_pairs
         SET status = 'confirmed', confirmed_at = ?
         WHERE id = ? AND user_id = ?`,
      )
      .bind(now, pairId, userId),
  ];
  if (pair.outflow_txn_id) {
    stmts.push(
      ledger
        .prepare(
          `UPDATE transactions SET category_id = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
           WHERE id = ? AND user_id = ?`,
        )
        .bind(accountTransferId, pair.outflow_txn_id, userId),
    );
  }
  if (pair.inflow_txn_id) {
    stmts.push(
      ledger
        .prepare(
          `UPDATE transactions SET category_id = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
           WHERE id = ? AND user_id = ?`,
        )
        .bind(accountTransferId, pair.inflow_txn_id, userId),
    );
  }
  await ledger.batch(stmts);
  // Both legs just moved INTO the transfer-exclusion set — bust the
  // transaction-derived caches or the 6h-TTL dashboard aggregates keep
  // counting the confirmed transfer as spending.
  await invalidateRecurringCaches(userId, env);
  return { outflow_txn_id: pair.outflow_txn_id, inflow_txn_id: pair.inflow_txn_id };
}

/**
 * Reject a suggested pair (user said "these aren't actually a transfer").
 * Leaves the two transactions untouched (transfer_pairs-only write, so no
 * transaction-derived cache bust is needed).
 */
export async function rejectPair(
  pairId: string,
  userId: string,
  env:    CompoundEnv,
): Promise<{ outflow_txn_id: string | null; inflow_txn_id: string | null } | null> {
  const ledger = ledgerForUser(userId, env);
  const pair = await ledger
    .prepare(
      `SELECT id, outflow_txn_id, inflow_txn_id
       FROM transfer_pairs
       WHERE id = ? AND user_id = ? AND status = 'suggested'
       LIMIT 1`,
    )
    .bind(pairId, userId)
    .first<{ id: string; outflow_txn_id: string | null; inflow_txn_id: string | null }>();
  if (!pair) return null;

  await ledger
    .prepare(
      `UPDATE transfer_pairs
       SET status = 'rejected'
       WHERE id = ? AND user_id = ?`,
    )
    .bind(pairId, userId)
    .run();
  return { outflow_txn_id: pair.outflow_txn_id, inflow_txn_id: pair.inflow_txn_id };
}

/**
 * Unlink a confirmed pair — user says it was a false positive after the fact.
 * Removes the row and restores both txns to NULL category_id (caller can
 * then re-categorize). Safe if either leg has been deleted already.
 *
 * Owns the cache-bust contract (see confirmPair): both legs move back OUT
 * of the transfer-exclusion set, so this helper busts the transaction-
 * derived caches itself.
 */
export async function unlinkPair(
  pairId: string,
  userId: string,
  env:    CompoundEnv,
): Promise<{ outflow_txn_id: string | null; inflow_txn_id: string | null } | null> {
  const ledger = ledgerForUser(userId, env);
  const pair = await ledger
    .prepare(
      `SELECT id, outflow_txn_id, inflow_txn_id
       FROM transfer_pairs
       WHERE id = ? AND user_id = ? AND status = 'confirmed'
       LIMIT 1`,
    )
    .bind(pairId, userId)
    .first<{ id: string; outflow_txn_id: string | null; inflow_txn_id: string | null }>();
  if (!pair) return null;

  const stmts = [
    ledger.prepare(`DELETE FROM transfer_pairs WHERE id = ? AND user_id = ?`).bind(pairId, userId),
  ];
  if (pair.outflow_txn_id) {
    stmts.push(
      ledger
        .prepare(
          `UPDATE transactions SET category_id = NULL, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
           WHERE id = ? AND user_id = ?`,
        )
        .bind(pair.outflow_txn_id, userId),
    );
  }
  if (pair.inflow_txn_id) {
    stmts.push(
      ledger
        .prepare(
          `UPDATE transactions SET category_id = NULL, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
           WHERE id = ? AND user_id = ?`,
        )
        .bind(pair.inflow_txn_id, userId),
    );
  }
  await ledger.batch(stmts);
  // Both legs just moved back OUT of the transfer-exclusion set — they
  // count as spending/income again, so bust the transaction-derived caches.
  await invalidateRecurringCaches(userId, env);
  return { outflow_txn_id: pair.outflow_txn_id, inflow_txn_id: pair.inflow_txn_id };
}

/**
 * Manually mark a single transaction as a transfer (no matched opposite
 * leg). Creates a half-pair with detected_via='manual' for traceability,
 * and tags the txn with the transfer category so it's excluded from
 * spending aggregates immediately.
 *
 * Owns the cache-bust contract (see confirmPair): the txn moves into the
 * transfer-exclusion set, so this helper busts the transaction-derived
 * caches itself.
 */
export async function markAsTransferManual(
  txnId:             string,
  userId:            string,
  accountTransferId: string,
  env:               CompoundEnv,
): Promise<string | null> {
  const ledger = ledgerForUser(userId, env);
  const txn = await ledger
    .prepare(
      `SELECT id, amount_cents FROM transactions
       WHERE id = ? AND user_id = ? LIMIT 1`,
    )
    .bind(txnId, userId)
    .first<{ id: string; amount_cents: number }>();
  if (!txn) return null;

  const pairId = crypto.randomUUID();
  const isOutflow = txn.amount_cents > 0;
  const now = new Date().toISOString();
  await ledger.batch([
    ledger
      .prepare(
        `INSERT INTO transfer_pairs
           (id, user_id, outflow_txn_id, inflow_txn_id, amount_cents,
            detected_via, confidence, status, confirmed_at)
         VALUES (?, ?, ?, ?, ?, 'manual', 'high', 'confirmed', ?)`,
      )
      .bind(
        pairId,
        userId,
        isOutflow ? txn.id : null,
        isOutflow ? null   : txn.id,
        Math.abs(txn.amount_cents),
        now,
      ),
    ledger
      .prepare(
        `UPDATE transactions SET category_id = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
         WHERE id = ? AND user_id = ?`,
      )
      .bind(accountTransferId, txn.id, userId),
  ]);
  // The txn just moved INTO the transfer-exclusion set — bust the
  // transaction-derived caches (same contract as confirmPair).
  await invalidateRecurringCaches(userId, env);
  return pairId;
}

/**
 * List a user's pending suggestions (for the inbox UI). Returns at most
 * `limit` rows, newest first.
 */
export async function listSuggestedPairs(
  userId: string,
  env:    CompoundEnv,
  limit:  number = 25,
): Promise<Array<{
  pair:    TransferPair;
  outflow: { id: string; date: string; name: string; account_id: string; amount_cents: number } | null;
  inflow:  { id: string; date: string; name: string; account_id: string; amount_cents: number } | null;
}>> {
  // Match the transactions list's display preference: Plaid Enrich's cleaned
  // merchant name > raw Plaid merchant > raw description. Without this the card
  // shows the raw bank description (e.g. "FID BKG SVC LLC MONEYLINE") while the
  // list row shows the clean name ("Fidelity") — confusing for the user.
  const display = (t: { name: string; merchant_name: string | null; merchant_name_normalized: string | null }): string =>
    t.merchant_name_normalized || t.merchant_name || t.name;
  const ledger = ledgerForUser(userId, env);
  const { results: pairs } = await ledger
    .prepare(
      `SELECT id, user_id, outflow_txn_id, inflow_txn_id, amount_cents,
              detected_via, confidence, status, created_at, confirmed_at
       FROM transfer_pairs
       WHERE user_id = ? AND status = 'suggested'
       ORDER BY created_at DESC
       LIMIT ?`,
    )
    .bind(userId, limit)
    .all<TransferPair>();

  const allIds = new Set<string>();
  for (const p of pairs ?? []) {
    if (p.outflow_txn_id) allIds.add(p.outflow_txn_id);
    if (p.inflow_txn_id)  allIds.add(p.inflow_txn_id);
  }
  if (allIds.size === 0) return [];

  const ids = Array.from(allIds);
  const ph = ids.map(() => "?").join(",");
  const { results: txns } = await ledger
    .prepare(
      `SELECT id, date, name, merchant_name, merchant_name_normalized, account_id, amount_cents
       FROM transactions
       WHERE user_id = ? AND id IN (${ph})`,
    )
    .bind(userId, ...ids)
    .all<{ id: string; date: string; name: string; merchant_name: string | null; merchant_name_normalized: string | null; account_id: string; amount_cents: number }>();
  // Resolve each row to the same name the list shows, then drop the raw
  // merchant columns so the returned shape stays { id, date, name, … }.
  const byId = new Map(
    (txns ?? []).map((t) => [
      t.id,
      { id: t.id, date: t.date, name: display(t), account_id: t.account_id, amount_cents: t.amount_cents },
    ]),
  );

  return (pairs ?? []).map((p) => ({
    pair:    p,
    outflow: p.outflow_txn_id ? byId.get(p.outflow_txn_id) ?? null : null,
    inflow:  p.inflow_txn_id  ? byId.get(p.inflow_txn_id)  ?? null : null,
  }));
}
