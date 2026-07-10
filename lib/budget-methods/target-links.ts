/**
 * Bucket → goal/debt links (migration 0099).
 *
 * A user links an envelope or zero-based category to a MANUAL goal or debt.
 * Mapping a posted transaction into the linked bucket auto-applies it to the
 * target — a `debt_payments` / `savings_goal_contributions` row (stamped
 * `applied_via='bucket_link'`) plus the balance update — reusing the
 * merchant-link amount math ([[lib/transaction-links]].resolveLinkAmount:
 * full / fixed / APR-principal split). Unlike merchant links, bucket applies
 * are REVERSED when the transaction is remapped away from the bucket.
 *
 * Invariants:
 *   • Posted, positive-amount (outflow) transactions only. Refunds and
 *     pending rows are skipped at mapping time; a mapped txn that later
 *     posts is caught by the post-sync pass (`applyBucketLinksAfterSync`,
 *     called from lib/plaid/sync.ts after the transaction batch).
 *   • Account-linked targets are skipped — their balance is derived live
 *     from the connected account; a ledger row would double-count (same
 *     guard as transaction_links).
 *   • Idempotency key = the txn's stable plaid_transaction_id, falling back
 *     to the ledger transactions.id for manual rows (NULL plaid id). Shared
 *     UNIQUE indexes with the merchant-link system mean a row already
 *     applied by a merchant link is never double-applied — and the
 *     `applied_via='bucket_link'` filter means reversal never deletes a
 *     merchant-link's row.
 *   • Apply/reverse are best-effort relative to the mapping write: the
 *     orchestrator (`handleBucketMappingChange`) never throws — a mapping
 *     save must never fail because the link apply failed.
 *   • Reversal does NOT consult the link table — it reverses whatever this
 *     feature applied, so it still works after the link was edited /
 *     deactivated or the bucket archived.
 *
 * Behavioral contract: specs/budget-methods.md §Bucket → goal/debt links.
 */

import type { D1PreparedStatement } from "@cloudflare/workers-types";
import type { CompoundEnv } from "@/lib/db/env";
import type { D1Queryable } from "@/lib/db";
import { ledgerForUser } from "@/lib/db/ledger";
import { getHouseholdKey } from "@/lib/household";
import { resolveLinkAmount, type LinkApplyMode } from "@/lib/transaction-links";
import { trackEvent } from "@/lib/analytics/events";
import { logger } from "@/lib/log";

const log = logger.child({ module: "budget-methods.target-links" });

export type BucketLinkMethod = "envelope" | "zero_based";
export type BucketLinkTargetKind = "debt" | "goal";

/** Discriminator value stamped on ledger rows this feature writes. */
export const BUCKET_LINK_APPLIED_VIA = "bucket_link";

export interface BucketTargetLink {
  id:               string;
  method:           BucketLinkMethod;
  bucketId:         string;
  targetKind:       BucketLinkTargetKind;
  targetId:         string;
  applyMode:        LinkApplyMode;
  fixedAmountCents: number | null;
}

interface LinkRow {
  id:                 string;
  method:             BucketLinkMethod;
  bucket_id:          string;
  target_kind:        BucketLinkTargetKind;
  target_id:          string;
  apply_mode:         LinkApplyMode;
  fixed_amount_cents: number | null;
}

function rowToLink(r: LinkRow): BucketTargetLink {
  return {
    id:               r.id,
    method:           r.method,
    bucketId:         r.bucket_id,
    targetKind:       r.target_kind,
    targetId:         r.target_id,
    applyMode:        r.apply_mode,
    fixedAmountCents: r.fixed_amount_cents,
  };
}

// ── Link CRUD (rows are keyed by the BUDGET OWNER's user_id — Gap 2) ────────

/** Active links for a set of buckets, keyed by bucket id. */
export async function dbGetActiveLinksForBuckets(
  core:      D1Queryable,
  ownerId:   string,
  method:    BucketLinkMethod,
  bucketIds: string[],
): Promise<Map<string, BucketTargetLink>> {
  const out = new Map<string, BucketTargetLink>();
  if (bucketIds.length === 0) return out;
  // D1 binds ≤100 params — callers pass at most a screenful of buckets, but
  // chunk defensively (d1-bound-param memory).
  for (let i = 0; i < bucketIds.length; i += 90) {
    const chunk = bucketIds.slice(i, i + 90);
    const { results } = await core
      .prepare(
        `SELECT id, method, bucket_id, target_kind, target_id, apply_mode, fixed_amount_cents
         FROM method_bucket_target_links
         WHERE user_id = ? AND method = ? AND active = 1
           AND bucket_id IN (${chunk.map(() => "?").join(",")})`,
      )
      .bind(ownerId, method, ...chunk)
      .all<LinkRow>();
    for (const r of results ?? []) out.set(r.bucket_id, rowToLink(r));
  }
  return out;
}

/** Every active link for one owner+method (the summary-read join). */
export async function dbListActiveLinks(
  core:    D1Queryable,
  ownerId: string,
  method:  BucketLinkMethod,
): Promise<BucketTargetLink[]> {
  const { results } = await core
    .prepare(
      `SELECT id, method, bucket_id, target_kind, target_id, apply_mode, fixed_amount_cents
       FROM method_bucket_target_links
       WHERE user_id = ? AND method = ? AND active = 1`,
    )
    .bind(ownerId, method)
    .all<LinkRow>();
  return (results ?? []).map(rowToLink);
}

export interface BucketLinkedTarget {
  kind:      BucketLinkTargetKind;
  id:        string;
  name:      string;
  applyMode: LinkApplyMode;
}

/** Active links with their target's display name, keyed by bucket id — the
 *  summary-read enrichment. A link whose target row is gone is omitted
 *  (renders as "no link"); it is lazily deactivated on the next apply. */
export async function dbListActiveLinksWithTargetNames(
  core:    D1Queryable,
  ownerId: string,
  method:  BucketLinkMethod,
): Promise<Map<string, BucketLinkedTarget>> {
  const { results } = await core
    .prepare(
      `SELECT l.bucket_id, l.target_kind, l.target_id, l.apply_mode,
              COALESCE(d.name, g.name) AS target_name
       FROM method_bucket_target_links l
       LEFT JOIN debts d ON l.target_kind = 'debt' AND d.id = l.target_id
       LEFT JOIN goals g ON l.target_kind = 'goal' AND g.id = l.target_id
       WHERE l.user_id = ? AND l.method = ? AND l.active = 1`,
    )
    .bind(ownerId, method)
    .all<{ bucket_id: string; target_kind: BucketLinkTargetKind; target_id: string;
           apply_mode: LinkApplyMode; target_name: string | null }>();
  const out = new Map<string, BucketLinkedTarget>();
  for (const r of results ?? []) {
    if (r.target_name === null) continue; // target deleted — no link to show
    out.set(r.bucket_id, {
      kind: r.target_kind, id: r.target_id, name: r.target_name, applyMode: r.apply_mode,
    });
  }
  return out;
}

/** True when the owner has ANY active link for the method — the cheap
 *  early-out the mapping hot paths check before doing real work. */
export async function dbHasActiveLinks(
  core:    D1Queryable,
  ownerId: string,
  method:  BucketLinkMethod,
): Promise<boolean> {
  const row = await core
    .prepare(`SELECT 1 AS one FROM method_bucket_target_links WHERE user_id = ? AND method = ? AND active = 1 LIMIT 1`)
    .bind(ownerId, method)
    .first<{ one: number }>();
  return !!row;
}

/** Create/replace the bucket's link (one active link per bucket: any existing
 *  active row is deactivated first). Returns the new link id. */
export async function dbUpsertBucketLink(
  core:    D1Queryable,
  ownerId: string,
  input: {
    method:           BucketLinkMethod;
    bucketId:         string;
    targetKind:       BucketLinkTargetKind;
    targetId:         string;
    applyMode:        LinkApplyMode;
    fixedAmountCents: number | null;
  },
): Promise<string> {
  await core
    .prepare(
      `UPDATE method_bucket_target_links
       SET active = 0, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
       WHERE user_id = ? AND method = ? AND bucket_id = ? AND active = 1`,
    )
    .bind(ownerId, input.method, input.bucketId)
    .run();
  const id = crypto.randomUUID();
  await core
    .prepare(
      `INSERT INTO method_bucket_target_links
         (id, user_id, method, bucket_id, target_kind, target_id, apply_mode, fixed_amount_cents)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(id, ownerId, input.method, input.bucketId, input.targetKind, input.targetId,
          input.applyMode, input.fixedAmountCents)
    .run();
  return id;
}

/** Deactivate the bucket's active link (no-op when none). Returns whether a
 *  row was deactivated. Already-applied ledger rows are NOT reversed. */
export async function dbDeactivateBucketLink(
  core:     D1Queryable,
  ownerId:  string,
  method:   BucketLinkMethod,
  bucketId: string,
): Promise<boolean> {
  const res = await core
    .prepare(
      `UPDATE method_bucket_target_links
       SET active = 0, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
       WHERE user_id = ? AND method = ? AND bucket_id = ? AND active = 1`,
    )
    .bind(ownerId, method, bucketId)
    .run();
  return (res.meta?.changes ?? 0) > 0;
}

// ── Apply / reverse ──────────────────────────────────────────────────────────

interface LedgerTxnLite {
  id:                   string;
  plaid_transaction_id: string | null;
  amount_cents:         number;
  pending:              number;
}

/** The idempotency key for a ledger apply: the stable Plaid id, or the
 *  ledger row id for manual transactions (also stable). */
function sourceKeyFor(txn: LedgerTxnLite): string {
  return txn.plaid_transaction_id ?? txn.id;
}

async function fetchLedgerTxn(
  env:           CompoundEnv,
  ownerId:       string,
  transactionId: string,
): Promise<LedgerTxnLite | null> {
  return await ledgerForUser(ownerId, env)
    .prepare(
      `SELECT id, plaid_transaction_id, amount_cents, pending
       FROM transactions WHERE user_id = ? AND id = ?`,
    )
    .bind(ownerId, transactionId)
    .first<LedgerTxnLite>();
}

export interface BucketLinkApplyResult {
  applied:      boolean;
  appliedCents: number;
}

/**
 * Apply one transaction to the bucket's linked target. Mirrors the merchant
 * apply path (lib/transaction-links.ts) with applied_via='bucket_link'.
 * Throws only on DB errors — the orchestrator catches.
 */
export async function applyBucketLink(
  env:           CompoundEnv,
  core:          D1Queryable,
  ownerId:       string,
  householdId:   string | null,
  link:          BucketTargetLink,
  transactionId: string,
): Promise<BucketLinkApplyResult> {
  const txn = await fetchLedgerTxn(env, ownerId, transactionId);
  // Posted outflows only — refunds (negative) skipped in v1.
  if (!txn || txn.pending === 1 || txn.amount_cents <= 0) {
    return { applied: false, appliedCents: 0 };
  }
  const sourceKey = sourceKeyFor(txn);

  if (link.targetKind === "debt") {
    const debt = await core
      .prepare(`SELECT balance_cents, apr_basis_points, account_id FROM debts WHERE id = ? AND user_id = ?`)
      .bind(link.targetId, ownerId)
      .first<{ balance_cents: number; apr_basis_points: number; account_id: string | null }>();
    if (!debt) {
      // Target deleted — deactivate the link so future maps stop trying.
      await dbDeactivateBucketLink(core, ownerId, link.method, link.bucketId);
      log.warn("target_missing_link_deactivated", { ownerId, linkId: link.id, targetKind: "debt" });
      return { applied: false, appliedCents: 0 };
    }
    if (debt.account_id) return { applied: false, appliedCents: 0 }; // derived balance — double-count guard

    const { appliedCents, interestCents } = resolveLinkAmount({
      applyMode:        link.applyMode,
      txnAbsCents:      txn.amount_cents,
      fixedAmountCents: link.fixedAmountCents,
      debtBalanceCents: debt.balance_cents,
      aprBps:           debt.apr_basis_points,
    });
    if (appliedCents <= 0) return { applied: false, appliedCents: 0 };

    const note = interestCents > 0
      ? `Auto-applied from envelope link (interest ${interestCents}¢)`
      : "Auto-applied from envelope link";
    const ins = await core
      .prepare(
        `INSERT OR IGNORE INTO debt_payments
           (id, debt_id, user_id, household_id, amount_cents, note, source_transaction_id, applied_via)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(crypto.randomUUID(), link.targetId, ownerId, householdId, appliedCents, note,
            sourceKey, BUCKET_LINK_APPLIED_VIA)
      .run();
    if ((ins.meta?.changes ?? 0) === 0) return { applied: false, appliedCents: 0 }; // already applied (this feature or a merchant link)

    await core
      .prepare(`UPDATE debts SET balance_cents = MAX(0, balance_cents - ?), updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = ? AND user_id = ?`)
      .bind(appliedCents, link.targetId, ownerId)
      .run();
    trackEvent(env, "bucket_link.applied", {
      user_id: ownerId, method: link.method, target_kind: "debt", amount_cents: appliedCents,
    });
    return { applied: true, appliedCents };
  }

  // goal
  const goal = await core
    .prepare(`SELECT account_id FROM goals WHERE id = ? AND user_id = ?`)
    .bind(link.targetId, ownerId)
    .first<{ account_id: string | null }>();
  if (!goal) {
    await dbDeactivateBucketLink(core, ownerId, link.method, link.bucketId);
    log.warn("target_missing_link_deactivated", { ownerId, linkId: link.id, targetKind: "goal" });
    return { applied: false, appliedCents: 0 };
  }
  if (goal.account_id) return { applied: false, appliedCents: 0 };

  const { appliedCents } = resolveLinkAmount({
    applyMode:        link.applyMode,
    txnAbsCents:      txn.amount_cents,
    fixedAmountCents: link.fixedAmountCents,
    debtBalanceCents: null,
    aprBps:           null,
  });
  if (appliedCents <= 0) return { applied: false, appliedCents: 0 };

  const ins = await core
    .prepare(
      `INSERT OR IGNORE INTO savings_goal_contributions
         (id, goal_id, user_id, household_id, amount_cents, note, source_transaction_id, applied_via)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(crypto.randomUUID(), link.targetId, ownerId, householdId, appliedCents,
          "Auto-applied from envelope link", sourceKey, BUCKET_LINK_APPLIED_VIA)
    .run();
  if ((ins.meta?.changes ?? 0) === 0) return { applied: false, appliedCents: 0 };

  await core
    .prepare(`UPDATE goals SET current_amount_cents = current_amount_cents + ?, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = ? AND user_id = ?`)
    .bind(appliedCents, link.targetId, ownerId)
    .run();
  trackEvent(env, "bucket_link.applied", {
    user_id: ownerId, method: link.method, target_kind: "goal", amount_cents: appliedCents,
  });
  return { applied: true, appliedCents };
}

export interface BucketLinkReverseResult {
  reversed:      boolean;
  reversedCents: number;
}

/**
 * Reverse a previous bucket-link apply for this source transaction: delete
 * the ledger row and restore the target's balance. ONLY rows stamped
 * applied_via='bucket_link' are touched — a merchant-link or manual row is
 * never reversed. Tolerates the target being gone (the ledger row cascaded
 * away with it → no-op).
 */
export async function reverseBucketLinkApplication(
  env:       CompoundEnv,
  core:      D1Queryable,
  ownerId:   string,
  method:    BucketLinkMethod,
  sourceKey: string,
): Promise<BucketLinkReverseResult> {
  const payment = await core
    .prepare(
      `SELECT id, debt_id, amount_cents FROM debt_payments
       WHERE source_transaction_id = ? AND user_id = ? AND applied_via = ?`,
    )
    .bind(sourceKey, ownerId, BUCKET_LINK_APPLIED_VIA)
    .first<{ id: string; debt_id: string; amount_cents: number }>();
  if (payment) {
    await core.prepare(`DELETE FROM debt_payments WHERE id = ?`).bind(payment.id).run();
    await core
      .prepare(`UPDATE debts SET balance_cents = balance_cents + ?, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = ? AND user_id = ?`)
      .bind(payment.amount_cents, payment.debt_id, ownerId)
      .run();
    trackEvent(env, "bucket_link.reversed", {
      user_id: ownerId, method, target_kind: "debt", amount_cents: payment.amount_cents,
    });
    return { reversed: true, reversedCents: payment.amount_cents };
  }

  const contrib = await core
    .prepare(
      `SELECT id, goal_id, amount_cents FROM savings_goal_contributions
       WHERE source_transaction_id = ? AND user_id = ? AND applied_via = ?`,
    )
    .bind(sourceKey, ownerId, BUCKET_LINK_APPLIED_VIA)
    .first<{ id: string; goal_id: string; amount_cents: number }>();
  if (contrib) {
    await core.prepare(`DELETE FROM savings_goal_contributions WHERE id = ?`).bind(contrib.id).run();
    await core
      .prepare(`UPDATE goals SET current_amount_cents = MAX(0, current_amount_cents - ?), updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = ? AND user_id = ?`)
      .bind(contrib.amount_cents, contrib.goal_id, ownerId)
      .run();
    trackEvent(env, "bucket_link.reversed", {
      user_id: ownerId, method, target_kind: "goal", amount_cents: contrib.amount_cents,
    });
    return { reversed: true, reversedCents: contrib.amount_cents };
  }

  return { reversed: false, reversedCents: 0 };
}

/** True when ANY ledger row this feature applied exists for the owner — the
 *  cheap prior-applies probe for batch remaps. Reversal reads the ledger rows
 *  (not the link table), so "no bucket_link rows at all" is the only condition
 *  under which reversal is provably a no-op for every transaction. */
async function dbHasBucketLinkApplications(
  core:    D1Queryable,
  ownerId: string,
): Promise<boolean> {
  const [payment, contrib] = await Promise.all([
    core
      .prepare(`SELECT 1 AS one FROM debt_payments WHERE user_id = ? AND applied_via = ? LIMIT 1`)
      .bind(ownerId, BUCKET_LINK_APPLIED_VIA)
      .first<{ one: number }>(),
    core
      .prepare(`SELECT 1 AS one FROM savings_goal_contributions WHERE user_id = ? AND applied_via = ? LIMIT 1`)
      .bind(ownerId, BUCKET_LINK_APPLIED_VIA)
      .first<{ one: number }>(),
  ]);
  return !!payment || !!contrib;
}

// ── Batched apply engine (2026-07-10 perf fix) ──────────────────────────────
//
// applyBucketLinksForNewMappings / handleBucketRemap / backApplyBucketLinkOnCreate
// each used to loop `await applyBucketLink(...)` (and sometimes
// `await reverseBucketLinkApplication(...)` first) PER TRANSACTION — up to
// ~3-4 sequential D1 round trips per row, so a 100-mapping AI/rule batch
// could issue ~400 sequential round trips. applyBucketLinksBatch replaces
// that with: one batched ledger-txn pre-fetch, one batched reversal lookup,
// one batched target (debt/goal) pre-fetch, an IN-MEMORY simulation that
// threads each target's running balance through — 'principal' apply mode
// computes interest/principal off the CURRENT balance, so two transactions
// landing on the SAME debt in one batch must see each other's effect in the
// same order the sequential code would have processed them — and finally
// one db.batch() write pass per table (ledger vs core: reads stay split by
// binding; writes land in core only, since debt/goal balances and their
// bucket-link ledger rows all live there).

interface BucketLinkApplyOp {
  transactionId: string;
  link:          BucketTargetLink;
}

/**
 * Batched core shared by the three orchestrators below. `reverseTxnIds`
 * reverses whatever THIS feature previously applied for each of those
 * transactions (by ledger row, exactly like `reverseBucketLinkApplication` —
 * works even if the link was since edited/deactivated); `applies` then
 * applies each (transactionId, link) pair, skipping non-posted/non-outflow
 * rows and already-applied source keys (mirrors `applyBucketLink`'s guards).
 *
 * Ordering note: every reversal in the batch is resolved (including its
 * balance-restoring effect) BEFORE any apply's balance is read. For the
 * overwhelmingly common case — a reversed transaction's PRIOR target differs
 * from the NEW link's target, or the apply mode is 'full'/'fixed' (balance-
 * independent) — this is bit-identical to the original per-transaction
 * reverse-then-apply loop. It can only diverge from strict interleaving when
 * ALL of: the prior and new targets are the SAME debt, apply mode is
 * 'principal', and the batch has multiple transactions — even then the
 * batch's TOTAL principal/interest split is unchanged; only its per-
 * transaction attribution could shift by a few cents versus strict
 * interleaving. Never throws — callers wrap in their own best-effort catch.
 */
async function applyBucketLinksBatch(
  env:          CompoundEnv,
  core:         D1Queryable,
  ownerId:      string,
  householdId:  string | null,
  method:       BucketLinkMethod,
  reverseTxnIds: string[],
  applies:      BucketLinkApplyOp[],
): Promise<Map<string, BucketLinkApplyResult>> {
  const appliedByTxn = new Map<string, BucketLinkApplyResult>();
  for (const a of applies) appliedByTxn.set(a.transactionId, { applied: false, appliedCents: 0 });
  if (reverseTxnIds.length === 0 && applies.length === 0) return appliedByTxn;

  // 1) Batch-fetch every ledger transaction this call touches.
  const allTxnIds = [...new Set([...reverseTxnIds, ...applies.map((a) => a.transactionId)])];
  const ledger = ledgerForUser(ownerId, env);
  const txnById = new Map<string, LedgerTxnLite>();
  for (let i = 0; i < allTxnIds.length; i += 89) { // 89 + 1 fixed (ownerId) bind ≤ 90
    const idsSlice = allTxnIds.slice(i, i + 89);
    const ph = idsSlice.map(() => "?").join(",");
    const { results } = await ledger
      .prepare(`SELECT id, plaid_transaction_id, amount_cents, pending FROM transactions WHERE user_id = ? AND id IN (${ph})`)
      .bind(ownerId, ...idsSlice)
      .all<LedgerTxnLite>();
    for (const t of results ?? []) txnById.set(t.id, t);
  }

  // 2) Reversals — batch-fetch existing debt_payment / goal_contribution rows
  //    keyed by source_transaction_id, across BOTH tables (a source key could
  //    be applied to either kind, or to neither — nothing to reverse then).
  const reverseSourceKeys = reverseTxnIds
    .map((id) => txnById.get(id))
    .filter((t): t is LedgerTxnLite => !!t)
    .map(sourceKeyFor);
  const reversalDeltaByDebt = new Map<string, number>();
  const reversalDeltaByGoal = new Map<string, number>();
  const reversedDebtPaymentIds: string[] = [];
  const reversedGoalContribIds: string[] = [];
  let reversedTotalCents = 0;
  for (let i = 0; i < reverseSourceKeys.length; i += 45) {
    const idsSlice = reverseSourceKeys.slice(i, i + 45); // ×2 tables per pass, keep combined binds ≤90
    const ph = idsSlice.map(() => "?").join(",");
    const [payments, contribs] = await Promise.all([
      core
        .prepare(`SELECT id, debt_id, amount_cents FROM debt_payments WHERE source_transaction_id IN (${ph}) AND applied_via = ?`)
        .bind(...idsSlice, BUCKET_LINK_APPLIED_VIA)
        .all<{ id: string; debt_id: string; amount_cents: number }>(),
      core
        .prepare(`SELECT id, goal_id, amount_cents FROM savings_goal_contributions WHERE source_transaction_id IN (${ph}) AND applied_via = ?`)
        .bind(...idsSlice, BUCKET_LINK_APPLIED_VIA)
        .all<{ id: string; goal_id: string; amount_cents: number }>(),
    ]);
    for (const p of payments.results ?? []) {
      reversalDeltaByDebt.set(p.debt_id, (reversalDeltaByDebt.get(p.debt_id) ?? 0) + p.amount_cents);
      reversedDebtPaymentIds.push(p.id);
      reversedTotalCents += p.amount_cents;
    }
    for (const c of contribs.results ?? []) {
      reversalDeltaByGoal.set(c.goal_id, (reversalDeltaByGoal.get(c.goal_id) ?? 0) + c.amount_cents);
      reversedGoalContribIds.push(c.id);
      reversedTotalCents += c.amount_cents;
    }
  }

  // 3) Applies — resolve one apply-op per transaction (last wins on a
  //    duplicate transactionId, matching what re-running applyBucketLink
  //    twice for the same id would settle on), split by target kind, and
  //    idempotency-check each kind's table (mirrors INSERT OR IGNORE on the
  //    shared source_transaction_id UNIQUE — checked regardless of
  //    applied_via, so a merchant-link row also blocks a bucket-link insert).
  const applyBySourceKey = new Map<string, { transactionId: string; link: BucketTargetLink; sourceKey: string; txn: LedgerTxnLite }>();
  for (const a of applies) {
    const txn = txnById.get(a.transactionId);
    if (!txn || txn.pending === 1 || txn.amount_cents <= 0) continue; // posted outflows only
    applyBySourceKey.set(sourceKeyFor(txn), { transactionId: a.transactionId, link: a.link, sourceKey: sourceKeyFor(txn), txn });
  }
  const debtApplyReqs = [...applyBySourceKey.values()].filter((r) => r.link.targetKind === "debt");
  const goalApplyReqs = [...applyBySourceKey.values()].filter((r) => r.link.targetKind === "goal");

  const alreadyAppliedSourceKeys = new Set<string>();
  async function markAlreadyApplied(table: "debt_payments" | "savings_goal_contributions", sourceKeys: string[]): Promise<void> {
    for (let i = 0; i < sourceKeys.length; i += 90) {
      const idsSlice = sourceKeys.slice(i, i + 90);
      const ph = idsSlice.map(() => "?").join(",");
      const { results } = await core
        .prepare(`SELECT source_transaction_id FROM ${table} WHERE source_transaction_id IN (${ph})`)
        .bind(...idsSlice)
        .all<{ source_transaction_id: string }>();
      for (const r of results ?? []) alreadyAppliedSourceKeys.add(r.source_transaction_id);
    }
  }
  await Promise.all([
    markAlreadyApplied("debt_payments", debtApplyReqs.map((r) => r.sourceKey)),
    markAlreadyApplied("savings_goal_contributions", goalApplyReqs.map((r) => r.sourceKey)),
  ]);

  // 4) Starting balances for every DISTINCT target touched by either a
  //    reversal or an apply (a target can be reversal-only when the remap's
  //    new bucket has no link, or apply-only on a fresh link with nothing
  //    prior to reverse).
  const debtTargetIds = [...new Set([...debtApplyReqs.map((r) => r.link.targetId), ...reversalDeltaByDebt.keys()])];
  const goalTargetIds = [...new Set([...goalApplyReqs.map((r) => r.link.targetId), ...reversalDeltaByGoal.keys()])];
  const debtByTarget = new Map<string, { balance_cents: number; apr_basis_points: number; account_id: string | null }>();
  const goalByTarget = new Map<string, { account_id: string | null }>();
  const goalStartingAmount = new Map<string, number>();
  // Chunked defensively (89 + 1 fixed ownerId bind ≤ 90) — realistically an
  // owner links a handful of buckets, but nothing here caps debtTargetIds/
  // goalTargetIds at the type level.
  for (let i = 0; i < debtTargetIds.length; i += 89) {
    const idsSlice = debtTargetIds.slice(i, i + 89);
    const ph = idsSlice.map(() => "?").join(",");
    const { results } = await core
      .prepare(`SELECT id, balance_cents, apr_basis_points, account_id FROM debts WHERE id IN (${ph}) AND user_id = ?`)
      .bind(...idsSlice, ownerId)
      .all<{ id: string; balance_cents: number; apr_basis_points: number; account_id: string | null }>();
    for (const d of results ?? []) debtByTarget.set(d.id, { balance_cents: d.balance_cents, apr_basis_points: d.apr_basis_points, account_id: d.account_id });
  }
  for (let i = 0; i < goalTargetIds.length; i += 89) {
    const idsSlice = goalTargetIds.slice(i, i + 89);
    const ph = idsSlice.map(() => "?").join(",");
    const { results } = await core
      .prepare(`SELECT id, account_id, current_amount_cents FROM goals WHERE id IN (${ph}) AND user_id = ?`)
      .bind(...idsSlice, ownerId)
      .all<{ id: string; account_id: string | null; current_amount_cents: number }>();
    for (const g of results ?? []) {
      goalByTarget.set(g.id, { account_id: g.account_id });
      // Stash starting amounts alongside for the running-total seed below.
      goalStartingAmount.set(g.id, g.current_amount_cents);
    }
  }

  // 5) Simulate: reversal restores/reduces each target's balance FIRST (see
  //    the ordering note above), then applies run in the CALLER's original
  //    order so 'principal' mode's balance-dependent split threads
  //    correctly. Missing targets deactivate their link (best-effort, rare).
  const debtRunningBalance = new Map<string, number>();
  for (const id of debtTargetIds) {
    const starting = debtByTarget.get(id)?.balance_cents ?? 0;
    // Debt reversal is UNFLOORED (mirrors reverseBucketLinkApplication).
    debtRunningBalance.set(id, starting + (reversalDeltaByDebt.get(id) ?? 0));
  }
  const goalRunningTotal = new Map<string, number>();
  for (const id of goalTargetIds) {
    const starting = goalStartingAmount.get(id) ?? 0;
    // Goal reversal IS floored at 0 (mirrors reverseBucketLinkApplication).
    goalRunningTotal.set(id, Math.max(0, starting - (reversalDeltaByGoal.get(id) ?? 0)));
  }

  const debtWrites: Array<{ id: string; debtId: string; amountCents: number; sourceKey: string; interestCents: number }> = [];
  const goalWrites: Array<{ id: string; goalId: string; amountCents: number; sourceKey: string }> = [];
  const deactivateTargets = new Set<string>(); // `${method}:${bucketId}` — missing-target links to deactivate

  for (const req of debtApplyReqs) {
    if (alreadyAppliedSourceKeys.has(req.sourceKey)) continue; // idempotent no-op
    const debt = debtByTarget.get(req.link.targetId);
    if (!debt) { deactivateTargets.add(req.link.bucketId); continue; }
    if (debt.account_id) continue; // derived balance — double-count guard
    const runningBalance = debtRunningBalance.get(req.link.targetId) ?? 0;
    const { appliedCents, interestCents } = resolveLinkAmount({
      applyMode: req.link.applyMode, txnAbsCents: req.txn.amount_cents,
      fixedAmountCents: req.link.fixedAmountCents, debtBalanceCents: runningBalance, aprBps: debt.apr_basis_points,
    });
    if (appliedCents <= 0) continue;
    debtRunningBalance.set(req.link.targetId, Math.max(0, runningBalance - appliedCents));
    debtWrites.push({ id: crypto.randomUUID(), debtId: req.link.targetId, amountCents: appliedCents, sourceKey: req.sourceKey, interestCents });
    appliedByTxn.set(req.transactionId, { applied: true, appliedCents });
  }
  for (const req of goalApplyReqs) {
    if (alreadyAppliedSourceKeys.has(req.sourceKey)) continue;
    const goal = goalByTarget.get(req.link.targetId);
    if (!goal) { deactivateTargets.add(req.link.bucketId); continue; }
    if (goal.account_id) continue;
    // Goal amounts are NEVER balance-dependent (resolveLinkAmount's
    // 'principal' branch is debt-only) — order doesn't matter here.
    const { appliedCents } = resolveLinkAmount({
      applyMode: req.link.applyMode, txnAbsCents: req.txn.amount_cents,
      fixedAmountCents: req.link.fixedAmountCents, debtBalanceCents: null, aprBps: null,
    });
    if (appliedCents <= 0) continue;
    goalRunningTotal.set(req.link.targetId, (goalRunningTotal.get(req.link.targetId) ?? 0) + appliedCents);
    goalWrites.push({ id: crypto.randomUUID(), goalId: req.link.targetId, amountCents: appliedCents, sourceKey: req.sourceKey });
    appliedByTxn.set(req.transactionId, { applied: true, appliedCents });
  }

  // 6) Execute — one db.batch() covering every write this call produces.
  const stmts: D1PreparedStatement[] = [];
  for (const id of reversedDebtPaymentIds) stmts.push(core.prepare(`DELETE FROM debt_payments WHERE id = ?`).bind(id));
  for (const id of reversedGoalContribIds) stmts.push(core.prepare(`DELETE FROM savings_goal_contributions WHERE id = ?`).bind(id));
  for (const w of debtWrites) {
    const note = w.interestCents > 0
      ? `Auto-applied from envelope link (interest ${w.interestCents}¢)`
      : "Auto-applied from envelope link";
    stmts.push(
      core.prepare(
        `INSERT OR IGNORE INTO debt_payments
           (id, debt_id, user_id, household_id, amount_cents, note, source_transaction_id, applied_via)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      ).bind(w.id, w.debtId, ownerId, householdId, w.amountCents, note, w.sourceKey, BUCKET_LINK_APPLIED_VIA),
    );
  }
  for (const w of goalWrites) {
    stmts.push(
      core.prepare(
        `INSERT OR IGNORE INTO savings_goal_contributions
           (id, goal_id, user_id, household_id, amount_cents, note, source_transaction_id, applied_via)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      ).bind(w.id, w.goalId, ownerId, householdId, w.amountCents, "Auto-applied from envelope link", w.sourceKey, BUCKET_LINK_APPLIED_VIA),
    );
  }
  for (const [debtId, finalBalance] of debtRunningBalance) {
    if (finalBalance === (debtByTarget.get(debtId)?.balance_cents ?? 0)) continue; // no net change — skip the write
    stmts.push(
      core.prepare(`UPDATE debts SET balance_cents = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = ? AND user_id = ?`)
        .bind(finalBalance, debtId, ownerId),
    );
  }
  for (const [goalId, finalTotal] of goalRunningTotal) {
    if (finalTotal === (goalStartingAmount.get(goalId) ?? 0)) continue;
    stmts.push(
      core.prepare(`UPDATE goals SET current_amount_cents = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = ? AND user_id = ?`)
        .bind(finalTotal, goalId, ownerId),
    );
  }
  if (stmts.length > 0) await core.batch(stmts);
  for (const key of deactivateTargets) {
    await dbDeactivateBucketLink(core, ownerId, method, key).catch(() => {});
    log.warn("target_missing_link_deactivated_batch", { ownerId, method, bucketId: key });
  }

  // 7) Analytics — one event per actual write (unchanged granularity from
  //    the sequential code; these are fire-and-forget, not D1 calls).
  if (reversedTotalCents > 0 || reversedDebtPaymentIds.length + reversedGoalContribIds.length > 0) {
    for (const [debtId, amount] of reversalDeltaByDebt) {
      if (amount > 0) trackEvent(env, "bucket_link.reversed", { user_id: ownerId, method, target_kind: "debt", amount_cents: amount });
    }
    for (const [goalId, amount] of reversalDeltaByGoal) {
      if (amount > 0) trackEvent(env, "bucket_link.reversed", { user_id: ownerId, method, target_kind: "goal", amount_cents: amount });
    }
  }
  for (const w of debtWrites) trackEvent(env, "bucket_link.applied", { user_id: ownerId, method, target_kind: "debt", amount_cents: w.amountCents });
  for (const w of goalWrites) trackEvent(env, "bucket_link.applied", { user_id: ownerId, method, target_kind: "goal", amount_cents: w.amountCents });

  return appliedByTxn;
}

// ── Orchestrators (the ONLY entry points hook sites call) ───────────────────

/**
 * React to one transaction's bucket assignment changing. Reverse-then-apply:
 *   unlinked→linked   apply only
 *   linked→unlinked   reverse only
 *   linked→linked     reverse old target, apply new
 * Best-effort: never throws — a mapping save must never fail because the
 * link apply failed (errors are logged).
 */
export async function handleBucketMappingChange(
  env:     CompoundEnv,
  core:    D1Queryable,
  ownerId: string,
  opts: {
    method:        BucketLinkMethod;
    transactionId: string;
    priorBucketId: string | null;
    newBucketId:   string | null;
  },
): Promise<void> {
  try {
    if (opts.priorBucketId === opts.newBucketId) return;
    // Cheap early-out for the common no-links case — but only when there is
    // no prior bucket: a prior apply can outlive its link (link edited or
    // deactivated since), and reversal reads the ledger rows, not the link
    // table, so it must still run.
    if (!opts.priorBucketId && !(await dbHasActiveLinks(core, ownerId, opts.method))) return;

    // Reverse whatever a previous mapping applied (works even if the link
    // has since been edited/deactivated — reversal reads the ledger rows,
    // not the link table).
    if (opts.priorBucketId) {
      const txn = await fetchLedgerTxn(env, ownerId, opts.transactionId);
      if (txn) {
        await reverseBucketLinkApplication(env, core, ownerId, opts.method, sourceKeyFor(txn));
      }
    }

    if (opts.newBucketId) {
      const links = await dbGetActiveLinksForBuckets(core, ownerId, opts.method, [opts.newBucketId]);
      const link = links.get(opts.newBucketId);
      if (link) {
        await applyBucketLink(env, core, ownerId,
          (await getHouseholdKey(ownerId, env)).householdId, link, opts.transactionId);
      }
    }
  } catch (err) {
    log.error("bucket_link_apply_failed", {
      ownerId, method: opts.method, transactionId: opts.transactionId, err: String(err),
    });
  }
}

/**
 * Batch form of handleBucketMappingChange for a bucket delete-with-remap:
 * every transaction moves the SAME priorBucketId → newBucketId. One up-front
 * probe pair — the target bucket's active link + "does any bucket_link apply
 * exist at all" — replaces the per-transaction reads entirely in the common
 * no-links case; before this, deleting a category with a month of mapped
 * spend issued several sequential D1 round-trips PER transaction even for
 * owners who never linked a bucket.
 *
 * When a link or prior applies exist, end state is IDENTICAL to calling
 * handleBucketMappingChange in a loop (reverse whatever a previous mapping
 * applied — by ledger row, so it works after the link was edited or
 * deactivated — then apply the new bucket's link), but the per-transaction
 * SELECT/INSERT/UPDATE round trips are hoisted into `applyBucketLinksBatch`
 * (2026-07-10 perf fix — see its doc comment for the ordering note on
 * 'principal' apply mode). Best-effort: never throws — the remap/delete must
 * not fail over a link apply.
 */
export async function handleBucketRemap(
  env:     CompoundEnv,
  core:    D1Queryable,
  ownerId: string,
  opts: {
    method:         BucketLinkMethod;
    transactionIds: string[];
    priorBucketId:  string;
    newBucketId:    string;
  },
): Promise<void> {
  try {
    if (opts.transactionIds.length === 0 || opts.priorBucketId === opts.newBucketId) return;
    const [links, hasPriorApplies] = await Promise.all([
      dbGetActiveLinksForBuckets(core, ownerId, opts.method, [opts.newBucketId]),
      dbHasBucketLinkApplications(core, ownerId),
    ]);
    const newLink = links.get(opts.newBucketId) ?? null;
    if (!newLink && !hasPriorApplies) return; // nothing to reverse, nothing to apply

    const householdId = newLink ? (await getHouseholdKey(ownerId, env)).householdId : null;
    // Skipping reversal when NO bucket_link rows exist at all is safe:
    // reversal is keyed on those rows, so it would no-op anyway.
    await applyBucketLinksBatch(
      env, core, ownerId, householdId, opts.method,
      hasPriorApplies ? opts.transactionIds : [],
      newLink ? opts.transactionIds.map((transactionId) => ({ transactionId, link: newLink })) : [],
    );
  } catch (err) {
    log.error("bucket_link_remap_failed", {
      ownerId, method: opts.method, priorBucketId: opts.priorBucketId,
      newBucketId: opts.newBucketId, count: opts.transactionIds.length, err: String(err),
    });
  }
}

/**
 * Batch form for the lazy AI/rule pass: every mapping is for a previously
 * UNMAPPED transaction (priorBucketId null), so this is apply-only. Loads the
 * link map once; zero overhead when the owner has no links. Up to
 * MAX_PER_CALL mappings (per-method categorize.ts caps) go through
 * `applyBucketLinksBatch` — before the 2026-07-10 perf fix this looped
 * `await applyBucketLink(...)` per mapping (~3-4 sequential round trips
 * each), so a 100-mapping AI batch cost ~400 sequential D1 calls. Never
 * throws.
 */
export async function applyBucketLinksForNewMappings(
  env:     CompoundEnv,
  core:    D1Queryable,
  ownerId: string,
  method:  BucketLinkMethod,
  mappings: Array<{ transactionId: string; bucketId: string }>,
): Promise<void> {
  try {
    if (mappings.length === 0) return;
    const links = await dbGetActiveLinksForBuckets(
      core, ownerId, method, [...new Set(mappings.map((m) => m.bucketId))],
    );
    if (links.size === 0) return;
    const { householdId } = await getHouseholdKey(ownerId, env);
    const applies = mappings
      .map((m) => {
        const link = links.get(m.bucketId);
        return link ? { transactionId: m.transactionId, link } : null;
      })
      .filter((a): a is BucketLinkApplyOp => a !== null);
    await applyBucketLinksBatch(env, core, ownerId, householdId, method, [], applies);
  } catch (err) {
    log.error("bucket_link_batch_apply_failed", { ownerId, method, err: String(err) });
  }
}

export interface BucketLinkBackApplyResult {
  appliedCount: number;
  appliedCents: number;
}

/**
 * Link-creation back-apply: apply the new link to the CURRENT MONTH's posted
 * outflow transactions ALREADY mapped into the bucket — without this, linking
 * an envelope with this month's spending in it does nothing until the next
 * mapping write, which reads as "the debt didn't drop" (2026-06-12 report).
 * Current-month only, same window as merchant-rule / category-link back-apply;
 * historical months are never touched.
 *
 * Reads this month's posted outflow transactions FIRST, then bounds the
 * bucket's mapping read to just those ids (2026-07-10 perf fix) — reversed
 * from the original "fetch the bucket's ENTIRE lifetime mapping history,
 * then date-filter the ledger side", which read years of a heavily-used
 * bucket's mappings on every link create/replace even though only this
 * month's rows are ever applied. Bounded by the owner's month of
 * transactions instead, a small fixed-size set regardless of the bucket's
 * age (mirrors the fix in lib/budget-methods/zero-based/setup.ts's
 * listCurrentMonthMappedTxnIds).
 *
 * Reverse-then-apply so REPLACING a link moves this month's applies from the
 * old target to the new one (prior months keep their applies — same "the
 * spend happened under the stated intent" stance as DELETE); the actual
 * per-row round trips are hoisted into `applyBucketLinksBatch` (2026-07-10 —
 * see its doc comment for the ordering note on 'principal' apply mode).
 * Best-effort: never throws; the link save must not fail over an apply error.
 */
export async function backApplyBucketLinkOnCreate(
  env:     CompoundEnv,
  core:    D1Queryable,
  ownerId: string,
  link:    BucketTargetLink,
): Promise<BucketLinkBackApplyResult> {
  const out: BucketLinkBackApplyResult = { appliedCount: 0, appliedCents: 0 };
  try {
    const table = link.method === "envelope" ? "envelope_transaction_mappings" : "zero_based_transaction_mappings";
    const bucketCol = link.method === "envelope" ? "envelope_id" : "category_id";

    const now = new Date();
    const monthStart = `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, "0")}-01`;
    const { results: monthTxnRows } = await ledgerForUser(ownerId, env)
      .prepare(
        `SELECT id, plaid_transaction_id, amount_cents, pending FROM transactions
         WHERE user_id = ? AND date >= ? AND pending = 0 AND amount_cents > 0`,
      )
      .bind(ownerId, monthStart)
      .all<LedgerTxnLite>();
    const monthTxnById = new Map((monthTxnRows ?? []).map((r) => [r.id, r]));
    if (monthTxnById.size === 0) return out;

    const monthTxnIds = [...monthTxnById.keys()];
    const txns: LedgerTxnLite[] = [];
    for (let i = 0; i < monthTxnIds.length; i += 88) { // 88 + 2 fixed (ownerId, bucketId) binds ≤ 90
      const idsSlice = monthTxnIds.slice(i, i + 88);
      const idPh = idsSlice.map(() => "?").join(",");
      const { results } = await core
        .prepare(
          `SELECT transaction_id FROM ${table}
           WHERE user_id = ? AND ${bucketCol} = ? AND transaction_id IN (${idPh})`,
        )
        .bind(ownerId, link.bucketId, ...idsSlice)
        .all<{ transaction_id: string }>();
      for (const r of results ?? []) {
        const t = monthTxnById.get(r.transaction_id);
        if (t) txns.push(t);
      }
    }
    if (txns.length === 0) return out;

    const { householdId } = await getHouseholdKey(ownerId, env);
    const txnIds = txns.map((t) => t.id);
    // Reverse first: on a link REPLACE the txn may already be applied to the
    // old target; a fresh link has nothing to reverse (no-op inside the batch).
    const results = await applyBucketLinksBatch(
      env, core, ownerId, householdId, link.method,
      txnIds, txnIds.map((transactionId) => ({ transactionId, link })),
    );
    for (const r of results.values()) {
      if (r.applied) {
        out.appliedCount += 1;
        out.appliedCents += r.appliedCents;
      }
    }
  } catch (err) {
    log.error("bucket_link_back_apply_failed", {
      ownerId, method: link.method, bucketId: link.bucketId, err: String(err),
    });
  }
  return out;
}

/**
 * Post-sync apply for the pending→posted gap: a transaction mapped into a
 * linked bucket while PENDING is skipped at mapping time (posted-only rule),
 * and Plaid sync is the only place that observes it posting. Called from
 * lib/plaid/sync.ts after the transaction batch lands with the batch's
 * promoted ledger row ids + posted plaid ids; finds the ones that already
 * carry an envelope/zero-based mapping under the BUDGET OWNER and applies the
 * bucket's link. Apply-only (no prior-bucket reversal can be owed: a pending
 * txn was never applied) and idempotent on the source-key UNIQUE, so
 * re-syncing an already-applied posted txn is a no-op.
 *
 * Gated on the owner having ANY active link — the common no-links case costs
 * one budget-owner resolution + one D1 read per sync. Never throws.
 */
export async function applyBucketLinksAfterSync(
  env:        CompoundEnv,
  txnOwnerId: string,
  candidates: {
    /** Ledger row ids the sync just promoted pending→posted in place. */
    promotedRowIds: string[];
    /** Stable plaid ids of every POSTED transaction in this sync batch
     *  (covers the /sync `modified` path, where the upsert flips the
     *  existing row's pending flag without a new row id). */
    postedPlaidIds: string[];
  },
): Promise<void> {
  try {
    if (candidates.promotedRowIds.length === 0 && candidates.postedPlaidIds.length === 0) return;
    const core = env.DB_CORE;
    // Mappings + links live under the budget OWNER (Gap 2). Envelope and
    // zero-based spend read the owner's ledger only, so a partner's synced
    // transactions can't carry mappings — the lookups below just miss.
    const { getBudgetOwnerId } = await import("@/lib/budget-methods/household");
    const ownerId = await getBudgetOwnerId(env, txnOwnerId);

    const { results: methodRows } = await core
      .prepare(`SELECT DISTINCT method FROM method_bucket_target_links WHERE user_id = ? AND active = 1`)
      .bind(ownerId)
      .all<{ method: BucketLinkMethod }>();
    const linkedMethods = (methodRows ?? []).map((r) => r.method);
    if (linkedMethods.length === 0) return;

    // Resolve the batch's posted plaid ids to ledger row ids (the mapping
    // tables key on transactions.id). Promotions already carry the row id.
    const rowIds = new Set(candidates.promotedRowIds);
    const ledger = ledgerForUser(txnOwnerId, env);
    for (let i = 0; i < candidates.postedPlaidIds.length; i += 90) {
      const chunk = candidates.postedPlaidIds.slice(i, i + 90);
      const { results } = await ledger
        .prepare(
          `SELECT id FROM transactions
           WHERE user_id = ? AND pending = 0
             AND plaid_transaction_id IN (${chunk.map(() => "?").join(",")})`,
        )
        .bind(txnOwnerId, ...chunk)
        .all<{ id: string }>();
      for (const r of results ?? []) rowIds.add(r.id);
    }
    if (rowIds.size === 0) return;

    const ids = [...rowIds];
    for (const method of linkedMethods) {
      const table = method === "envelope" ? "envelope_transaction_mappings" : "zero_based_transaction_mappings";
      const bucketCol = method === "envelope" ? "envelope_id" : "category_id";
      const mapped: Array<{ transactionId: string; bucketId: string }> = [];
      for (let i = 0; i < ids.length; i += 90) {
        const chunk = ids.slice(i, i + 90);
        const { results } = await core
          .prepare(
            `SELECT transaction_id, ${bucketCol} AS bucket_id FROM ${table}
             WHERE user_id = ? AND transaction_id IN (${chunk.map(() => "?").join(",")})`,
          )
          .bind(ownerId, ...chunk)
          .all<{ transaction_id: string; bucket_id: string }>();
        for (const r of results ?? []) mapped.push({ transactionId: r.transaction_id, bucketId: r.bucket_id });
      }
      await applyBucketLinksForNewMappings(env, core, ownerId, method, mapped);
    }
  } catch (err) {
    log.error("bucket_link_post_sync_apply_failed", { txnOwnerId, err: String(err) });
  }
}
