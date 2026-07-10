/**
 * Transaction → manual debt/goal auto-linking (migration 0057).
 *
 * A recurring transaction (e.g. a mortgage payment out of linked checking)
 * can be linked to a MANUAL target. On each posted occurrence, sync applies it:
 *   • goal → a `savings_goal_contributions` row for the applied amount
 *   • debt → a `debt_payments` row that decrements the balance by the
 *            PRINCIPAL portion (interest split out via the debt's APR)
 *
 * Idempotency: each auto-applied ledger row carries the source transaction's
 * stable `plaid_transaction_id` in `source_transaction_id` with a UNIQUE index,
 * and we INSERT OR IGNORE — so a Plaid re-sync of the same posted transaction
 * is a no-op. We apply on POSTED transactions only (pending ids are unstable).
 *
 * Account-linked targets are skipped: their balance is already derived from
 * the live account ([[lib/debts]].resolveDebtBalanceCents / goals), so applying
 * a ledger row too would double-count. Auto-linking is for MANUAL targets.
 *
 * Matching mirrors [[lib/categories/match-rule]]: entity_id (Plaid Enrich,
 * preferred) then normalized merchant pattern, household-scoped.
 *
 * The amount/interest math (`resolveLinkAmount`) and matching (`matchLink`) are
 * pure + unit-tested; the DB apply path wraps them.
 */

import type { D1Database } from "@cloudflare/workers-types";
import { normalizeMerchant } from "@/lib/merchants/normalize";

export type LinkTargetKind = "debt" | "goal" | "account";
export type LinkApplyMode = "full" | "fixed" | "principal";

export interface TransactionLink {
  id:                string;
  patternNormalized: string;
  entityId:          string | null;
  targetKind:        LinkTargetKind;
  targetId:          string;
  applyMode:         LinkApplyMode;
  fixedAmountCents:  number | null;
}

export interface LinkMatchInput {
  rawMerchant: string;
  entityId:    string | null;
}

/**
 * Find the link a transaction should fire, most specific first: entity match
 * before pattern match. Returns null when nothing matches.
 */
export function matchLink(input: LinkMatchInput, links: TransactionLink[]): TransactionLink | null {
  if (input.entityId) {
    for (const l of links) {
      if (l.entityId && l.entityId === input.entityId) return l;
    }
  }
  const m = normalizeMerchant(input.rawMerchant);
  if (!m) return null;
  for (const l of links) {
    if (l.patternNormalized && m.includes(l.patternNormalized)) return l;
  }
  return null;
}

export interface ResolveAmountInput {
  applyMode:        LinkApplyMode;
  /** abs() of the source transaction in cents. */
  txnAbsCents:      number;
  /** Required for apply_mode='fixed'. */
  fixedAmountCents: number | null;
  /** Current debt balance — only used for principal split. */
  debtBalanceCents: number | null;
  /** Debt APR in basis points — only used for principal split. */
  aprBps:           number | null;
}

export interface ResolvedAmount {
  /** Amount to apply to the target (goal contribution OR debt principal). */
  appliedCents:  number;
  /** Interest portion separated out (principal mode only); 0 otherwise. */
  interestCents: number;
}

/**
 * How much of a matched transaction to apply to its target.
 *   full      → the whole transaction amount.
 *   fixed     → a user-pinned amount (e.g. P+I with escrow stripped out).
 *   principal → debt only: split the transaction by APR, apply principal only.
 *               interest = round(balance · aprBps/10000 / 12). Principal is
 *               floored at 0 (a payment below the month's interest applies
 *               nothing rather than growing the tracked balance) and capped at
 *               the outstanding balance (never drive it negative).
 */
export function resolveLinkAmount(input: ResolveAmountInput): ResolvedAmount {
  if (input.applyMode === "fixed") {
    return { appliedCents: Math.max(0, input.fixedAmountCents ?? 0), interestCents: 0 };
  }
  if (input.applyMode === "principal") {
    const balance = input.debtBalanceCents ?? 0;
    const bps = input.aprBps ?? 0;
    const interest = Math.round((balance * (bps / 10000)) / 12);
    const principal = Math.min(Math.max(0, input.txnAbsCents - interest), balance);
    return { appliedCents: principal, interestCents: Math.max(0, interest) };
  }
  // full
  return { appliedCents: Math.max(0, input.txnAbsCents), interestCents: 0 };
}

interface LinkRow {
  id:                  string;
  pattern_normalized:  string;
  entity_id:           string | null;
  target_kind:         LinkTargetKind;
  target_id:           string;
  apply_mode:          LinkApplyMode;
  fixed_amount_cents:  number | null;
}

/**
 * Load every active link visible to this user's household scope.
 *
 * Perf (2026-07-10): transaction_links' three indexes are all built on the
 * EXPRESSION `COALESCE(household_id, user_id)` (migration 0057 / schema/core.sql).
 * SQLite only matches an expression index when the query contains the
 * literal same expression, so the household branch used to write
 * `household_id = ? OR (household_id IS NULL AND user_id = ?)` — a shape
 * SQLite can't map onto the COALESCE index — full-scanning the table on
 * every Plaid sync. Reshaped to `COALESCE(household_id, user_id) IN (?, ?)`,
 * which SQLite serves as two index seeks and is PROVEN equivalent to the old
 * OR-form: COALESCE(...) = householdId matches exactly the household_id = H
 * rows, and COALESCE(...) = userId matches exactly the household_id IS NULL
 * AND user_id = userId rows (the caller's own pre-household "legacy" links —
 * see sharedResourceWhere's docstring in lib/household.ts, the same pattern
 * this table hand-rolls). Binding order matches that helper: (householdId, userId).
 *
 * The solo branch (no household) is deliberately LEFT AS a plain
 * `user_id = ?` — NOT reshaped to COALESCE(household_id, user_id) = userId.
 * removeHouseholdMember (lib/household.ts) clears profiles.household_id on
 * leave/removal but never touches resource tables' household_id column (by
 * design — every sharedResourceWhere-governed table works this way, so a
 * departed member keeps seeing their own historical data). A former member's
 * transaction_links rows can therefore carry a real, non-NULL, now-STALE
 * household_id. COALESCE always prefers a non-NULL household_id over
 * user_id, so it can never equal a bare userId when one of those stale rows
 * exists — a COALESCE rewrite here would silently stop applying that user's
 * own auto-link rule. The plain `user_id = ?` form is kept as-is and served
 * by the plain partial index idx_txn_links_user_active (migration 0130),
 * added precisely because no COALESCE rewrite can be correct here.
 */
export async function loadLinksForScope(
  core:        D1Database,
  userId:      string,
  householdId: string | null,
): Promise<TransactionLink[]> {
  const { results } = householdId
    ? await core
        .prepare(
          `SELECT id, pattern_normalized, entity_id, target_kind, target_id,
                  apply_mode, fixed_amount_cents
           FROM transaction_links
           WHERE active = 1 AND COALESCE(household_id, user_id) IN (?, ?)`,
        )
        .bind(householdId, userId)
        .all<LinkRow>()
    : await core
        .prepare(
          `SELECT id, pattern_normalized, entity_id, target_kind, target_id,
                  apply_mode, fixed_amount_cents
           FROM transaction_links
           WHERE active = 1 AND user_id = ?`,
        )
        .bind(userId)
        .all<LinkRow>();

  return (results ?? []).map((r) => ({
    id:                r.id,
    patternNormalized: r.pattern_normalized,
    entityId:          r.entity_id,
    targetKind:        r.target_kind,
    targetId:          r.target_id,
    applyMode:         r.apply_mode,
    fixedAmountCents:  r.fixed_amount_cents,
  }));
}

export interface PostedTxnForLink {
  /** Stable Plaid transaction id — the idempotency key. */
  sourceTransactionId: string;
  rawMerchant:         string;
  entityId:            string | null;
  /** abs() amount in cents. */
  absAmountCents:      number;
  pending:             boolean;
}

/**
 * Apply links to a batch of just-synced transactions. Idempotent: each ledger
 * row is keyed on the source plaid_transaction_id (UNIQUE), so re-runs no-op.
 * Posted transactions only — pending ids are unstable. Account-linked targets
 * are skipped (their balance is derived, applying would double-count).
 *
 * Returns the number of ledger rows actually inserted (for logging/tests).
 */
export async function applyTransactionLinks(
  core:        D1Database,
  userId:      string,
  householdId: string | null,
  txns:        PostedTxnForLink[],
): Promise<number> {
  const posted = txns.filter((t) => !t.pending && t.absAmountCents > 0);
  if (posted.length === 0) return 0;

  const links = await loadLinksForScope(core, userId, householdId);
  if (links.length === 0) return 0;

  let applied = 0;
  for (const t of posted) {
    const link = matchLink({ rawMerchant: t.rawMerchant, entityId: t.entityId }, links);
    if (!link) continue;

    if (link.targetKind === "debt") {
      const debt = await core
        .prepare(`SELECT balance_cents, apr_basis_points, account_id FROM debts WHERE id = ? AND user_id = ?`)
        .bind(link.targetId, userId)
        .first<{ balance_cents: number; apr_basis_points: number; account_id: string | null }>();
      if (!debt || debt.account_id) continue; // missing or account-linked → skip

      const { appliedCents, interestCents } = resolveLinkAmount({
        applyMode:        link.applyMode,
        txnAbsCents:      t.absAmountCents,
        fixedAmountCents: link.fixedAmountCents,
        debtBalanceCents: debt.balance_cents,
        aprBps:           debt.apr_basis_points,
      });
      if (appliedCents <= 0) continue;

      const note = interestCents > 0 ? `Auto-applied (interest ${interestCents}¢)` : "Auto-applied";
      const ins = await core
        .prepare(
          `INSERT OR IGNORE INTO debt_payments (id, debt_id, user_id, household_id, amount_cents, note, source_transaction_id)
           VALUES (?, ?, ?, ?, ?, ?, ?)`,
        )
        .bind(crypto.randomUUID(), link.targetId, userId, householdId, appliedCents, note, t.sourceTransactionId)
        .run();
      if ((ins.meta?.changes ?? 0) > 0) {
        await core
          .prepare(`UPDATE debts SET balance_cents = MAX(0, balance_cents - ?), updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = ? AND user_id = ?`)
          .bind(appliedCents, link.targetId, userId)
          .run();
        applied++;
      }
    } else if (link.targetKind === "goal") {
      const goal = await core
        .prepare(`SELECT account_id FROM goals WHERE id = ? AND user_id = ?`)
        .bind(link.targetId, userId)
        .first<{ account_id: string | null }>();
      if (!goal || goal.account_id) continue; // missing or account-linked → skip

      const { appliedCents } = resolveLinkAmount({
        applyMode:        link.applyMode,
        txnAbsCents:      t.absAmountCents,
        fixedAmountCents: link.fixedAmountCents,
        debtBalanceCents: null,
        aprBps:           null,
      });
      if (appliedCents <= 0) continue;

      const ins = await core
        .prepare(
          `INSERT OR IGNORE INTO savings_goal_contributions (id, goal_id, user_id, household_id, amount_cents, note, source_transaction_id)
           VALUES (?, ?, ?, ?, ?, ?, ?)`,
        )
        .bind(crypto.randomUUID(), link.targetId, userId, householdId, appliedCents, "Auto-applied", t.sourceTransactionId)
        .run();
      if ((ins.meta?.changes ?? 0) > 0) {
        await core
          .prepare(`UPDATE goals SET current_amount_cents = current_amount_cents + ?, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = ? AND user_id = ?`)
          .bind(appliedCents, link.targetId, userId)
          .run();
        applied++;
      }
    }
    // 'account' kind: reserved — no ledger yet, handled in a later pass.
  }

  return applied;
}
