/**
 * Merchant→bucket mapping rules for the four mapping-based budget methods
 * (envelope, zero_based, fifty_thirty_twenty, custom) — migration 0097.
 *
 * Two halves:
 *
 *   • dbLearnMappingRuleAndBackApply — called (best-effort, in try/catch)
 *     from each method's mappings POST route after a MANUAL assignment.
 *     Learns implicitly on EVERY manual assign (no checkbox — corrections
 *     overwrite, last-write-wins per merchant key) and back-applies to the
 *     owner's other CURRENT-MONTH unmapped transactions only. Historical
 *     months are never touched: rewriting them would silently shift closed
 *     envelope carry math ("surfaced, never auto-healed").
 *
 *   • applyMappingRules — called by each method's mapUnmapped* entry point
 *     BEFORE the Workers-AI batch. Deterministic replay of explicit user
 *     decisions: rule hits are written as source='rule' (INSERT OR IGNORE —
 *     manual/AI rows are never clobbered) and only the remainder goes to the
 *     model. Runs even for AI-opted-out users (no model involved).
 *
 * Matching reuses the category system wholesale: the 4-pass matcher
 * (lib/categories/match-rule.matchMerchantRule — entity+counterparty →
 * entity → pattern+amount → pattern-wide with payment-network gating), the
 * normalizeMerchant key, and the payment-network exact-amount binding from
 * lib/mutations/category-rule-learn.ts.
 *
 * Scope is the BUDGET OWNER's user_id (Gap 2): mapping rows and the spend
 * aggregations are owner-scoped, so rules and back-apply are too.
 *
 * Dead targets (soft-deleted envelope/category, archived custom bucket) are
 * NON-matches at apply time — the caller passes its live target-id set and
 * non-live matches fall through to AI. The rule row is never auto-deleted.
 */

import type { CompoundEnv } from "@/lib/db/env";
import type { D1Queryable } from "@/lib/db/server-session";
import { ledgerForUser } from "@/lib/db/ledger";
import { normalizeMerchant, isUsableRuleKey } from "@/lib/merchants/normalize";
import { isPaymentNetwork } from "@/lib/merchants/variable-spend";
import { isNormalizedMerchantAbstained } from "@/lib/budget-methods/merchant-automap";
import { matchMerchantRule, type MerchantRuleKey } from "@/lib/categories/match-rule";
import { logger } from "@/lib/log";

const log = logger.child({ module: "budget-methods.mapping-rules" });

/** The four methods with per-transaction mapping tables. plan_ahead infers
 *  deterministically from fixed_bills; PYF has no mappings by design. */
export type MappingRuleMethod = "envelope" | "zero_based" | "fifty_thirty_twenty" | "custom";

export interface MethodMappingRule extends MerchantRuleKey {
  id: string;
  /** envelope id | zero_based category id | custom snapshot bucket id |
   *  'needs'|'wants'|'savings'. */
  targetId: string;
}

// D1 binds at most 100 parameters per statement — chunk IN(...) lists with
// headroom for leading binds (see d1-bound-param memory).
const IN_CHUNK = 90;

function chunk<T>(items: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

interface RuleRow {
  id:                     string;
  pattern:                string;
  pattern_normalized:     string | null;
  amount_cents:           number | null;
  entity_id:              string | null;
  counterparty_entity_id: string | null;
  target_id:              string;
}

async function dbLoadMappingRules(
  core: D1Queryable,
  ownerId: string,
  method: MappingRuleMethod,
): Promise<MethodMappingRule[]> {
  const { results } = await core
    .prepare(
      `SELECT id, pattern, pattern_normalized, amount_cents, entity_id,
              counterparty_entity_id, target_id
       FROM method_mapping_rules WHERE user_id = ? AND method = ?`,
    )
    .bind(ownerId, method)
    .all<RuleRow>();
  return (results ?? []).map((r) => ({
    id:                   r.id,
    pattern:              r.pattern_normalized ?? normalizeMerchant(r.pattern),
    matchType:            "contains" as const,
    amountCents:          r.amount_cents,
    entityId:             r.entity_id,
    counterpartyEntityId: r.counterparty_entity_id,
    targetId:             r.target_id,
  }));
}

interface TxnKeyRow {
  id:                     string;
  merchant:               string | null;
  amount_cents:           number;
  merchant_entity_id:     string | null;
  counterparty_entity_id: string | null;
}

/** Entity ids for a set of transactions — the *TxnLite shapes the mapUnmapped*
 *  callers hold only carry merchant/amount. `txnOwnerId` is the user the
 *  transactions belong to (a household partner when their own-account spend is
 *  being mapped into the owner's buckets), NOT the rule owner. */
async function fetchTxnKeyFields(
  env: CompoundEnv,
  txnOwnerId: string,
  txnIds: string[],
): Promise<Map<string, TxnKeyRow>> {
  const out = new Map<string, TxnKeyRow>();
  if (txnIds.length === 0) return out;
  const ledger = ledgerForUser(txnOwnerId, env);
  for (const ids of chunk(txnIds, IN_CHUNK)) {
    const ph = ids.map(() => "?").join(",");
    const { results } = await ledger
      .prepare(
        `SELECT id, COALESCE(merchant_name, name) AS merchant, amount_cents,
                merchant_entity_id, counterparty_entity_id
         FROM transactions WHERE user_id = ? AND id IN (${ph})`,
      )
      .bind(txnOwnerId, ...ids)
      .all<TxnKeyRow>();
    for (const r of results ?? []) out.set(r.id, r);
  }
  return out;
}

export interface MappingRuleMatch {
  transactionId: string;
  targetId:      string;
}

/**
 * Match the owner's rules against a set of unmapped transactions. Pure lookup
 * — persistence stays with the caller (each method's insert helper + event).
 * Matches whose target is not in `validTargetIds` are dropped (dead target →
 * AI fallthrough). Returns [] on any failure: rules are an optimization, the
 * AI pass is the safety net.
 */
export async function applyMappingRules(
  env: CompoundEnv,
  ownerId: string,
  method: MappingRuleMethod,
  unmapped: Array<{ id: string; merchant: string; amountCents: number }>,
  validTargetIds: ReadonlySet<string>,
  /** The user the transactions belong to — defaults to the rule owner, but is
   *  the partner's id when their own-account spend is mapped into the owner's
   *  buckets. Rules stay owner-keyed; only the ledger read uses this. */
  txnOwnerId: string = ownerId,
): Promise<MappingRuleMatch[]> {
  if (unmapped.length === 0 || validTargetIds.size === 0) return [];
  try {
    const rules = await dbLoadMappingRules(env.DB_CORE, ownerId, method);
    if (rules.length === 0) return [];
    const keyFields = await fetchTxnKeyFields(env, txnOwnerId, unmapped.map((t) => t.id));

    const matches: MappingRuleMatch[] = [];
    for (const t of unmapped) {
      const key = keyFields.get(t.id);
      const hit = matchMerchantRule(
        {
          rawMerchant:          key?.merchant ?? t.merchant,
          amountCents:          t.amountCents,
          entityId:             key?.merchant_entity_id ?? null,
          counterpartyEntityId: key?.counterparty_entity_id ?? null,
        },
        rules,
      );
      if (hit && validTargetIds.has(hit.targetId)) {
        matches.push({ transactionId: t.id, targetId: hit.targetId });
      }
    }
    return matches;
  } catch (err) {
    log.error("apply_failed", { userId: ownerId, method, err });
    return [];
  }
}

export interface MappingRuleLearnSource {
  /** The transaction the user just assigned (excluded from back-apply). */
  transactionId: string;
  targetId:      string;
}

/**
 * Learn (upsert) a rule from one manual assignment and back-apply it to the
 * owner's other CURRENT-MONTH transactions matching the same merchant key.
 * Returns the back-applied matches so the caller can persist them through its
 * method's INSERT OR IGNORE helper (manual/AI rows never clobbered) and fire
 * its analytics event.
 *
 * Best-effort by contract: callers must never fail the user's assignment over
 * a rule hiccup — wrap in try/catch (mirrors lib/mutations/category-rule-learn).
 */
export async function dbLearnMappingRuleAndBackApply(
  core: D1Queryable,
  env: CompoundEnv,
  ownerId: string,
  method: MappingRuleMethod,
  src: MappingRuleLearnSource,
  /** The user the assigned transaction belongs to — the partner when they
   *  categorize their own-account spend. The learned rule stays owner-keyed
   *  (shared household learning); the source-txn read + back-apply scan use
   *  this so the back-apply hits the assigner's OWN current-month charges, and
   *  the caller writes those rows under this same id. Defaults to the owner. */
  txnOwnerId: string = ownerId,
): Promise<MappingRuleMatch[]> {
  const ledger = ledgerForUser(txnOwnerId, env);
  const txn = await ledger
    .prepare(
      `SELECT id, COALESCE(merchant_name, name) AS merchant, amount_cents,
              merchant_entity_id, counterparty_entity_id
       FROM transactions WHERE user_id = ? AND id = ? LIMIT 1`,
    )
    .bind(txnOwnerId, src.transactionId)
    .first<TxnKeyRow>();
  if (!txn) return [];

  const rawMerchant   = txn.merchant ?? "";
  const normalizedKey = normalizeMerchant(rawMerchant);
  const entityId      = txn.merchant_entity_id;
  const useEntityKey  = entityId != null;
  if (!useEntityKey && !isUsableRuleKey(normalizedKey)) return [];

  // Everything-stores + user "never auto-categorize" merchants (migration
  // 0105): refuse to learn a blanket rule and skip back-apply — each order is
  // its own category, so the charge the user just assigned stays assigned and
  // its siblings stay in the review queue. (2026-06-18.)
  if (await isNormalizedMerchantAbstained(core, ownerId, normalizedKey)) return [];

  // Payment-network wires bind to the exact amount — one merchant string
  // covers rent, daycare, gifts (same stance as category_rules).
  const isWire     = isPaymentNetwork(normalizedKey);
  const ruleAmount = isWire && txn.amount_cents !== 0 ? txn.amount_cents : null;

  // ── Upsert the rule (two-step: the unique indexes COALESCE, which SQLite's
  // ON CONFLICT can't target) ────────────────────────────────────────────────
  const existing = useEntityKey
    ? await core
        .prepare(
          `SELECT id FROM method_mapping_rules
           WHERE user_id = ? AND method = ? AND entity_id = ?
             AND COALESCE(counterparty_entity_id, '') = ?
           LIMIT 1`,
        )
        .bind(ownerId, method, entityId, txn.counterparty_entity_id ?? "")
        .first<{ id: string }>()
    : await core
        .prepare(
          `SELECT id FROM method_mapping_rules
           WHERE user_id = ? AND method = ? AND entity_id IS NULL
             AND pattern_normalized = ?
             AND ((? IS NULL AND amount_cents IS NULL) OR amount_cents = ?)
           LIMIT 1`,
        )
        .bind(ownerId, method, normalizedKey, ruleAmount, ruleAmount)
        .first<{ id: string }>();

  if (existing) {
    await core
      .prepare(
        `UPDATE method_mapping_rules
         SET target_id = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
         WHERE id = ?`,
      )
      .bind(src.targetId, existing.id)
      .run();
  } else {
    await core
      .prepare(
        `INSERT INTO method_mapping_rules
           (id, user_id, method, pattern, pattern_normalized, amount_cents,
            entity_id, counterparty_entity_id, target_id)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(
        crypto.randomUUID(), ownerId, method,
        rawMerchant.trim() || normalizedKey,
        normalizedKey || rawMerchant.trim().toUpperCase(),
        useEntityKey ? null : ruleAmount,
        entityId, useEntityKey ? txn.counterparty_entity_id : null,
        src.targetId,
      )
      .run();
  }

  // ── Back-apply: same-merchant CURRENT-MONTH charges only ──────────────────
  const now = new Date();
  const monthStart = `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, "0")}-01`;

  let rows: Array<{ id: string }>;
  if (useEntityKey) {
    const cpClause = txn.counterparty_entity_id ? "AND counterparty_entity_id = ?" : "";
    const binds = txn.counterparty_entity_id
      ? [txnOwnerId, src.transactionId, monthStart, entityId, txn.counterparty_entity_id]
      : [txnOwnerId, src.transactionId, monthStart, entityId];
    const { results } = await ledger
      .prepare(
        `SELECT id FROM transactions
         WHERE user_id = ? AND id != ? AND date >= ? AND amount_cents > 0
           AND merchant_entity_id = ? ${cpClause}`,
      )
      .bind(...binds)
      .all<{ id: string }>();
    rows = results ?? [];
  } else {
    const likePattern = `%${normalizedKey}%`;
    const amountClause = ruleAmount !== null ? "AND amount_cents = ?" : "";
    const binds = ruleAmount !== null
      ? [txnOwnerId, src.transactionId, monthStart, ruleAmount, likePattern, likePattern]
      : [txnOwnerId, src.transactionId, monthStart, likePattern, likePattern];
    const { results } = await ledger
      .prepare(
        `SELECT id FROM transactions
         WHERE user_id = ? AND id != ? AND date >= ? AND amount_cents > 0
           ${amountClause}
           AND (UPPER(merchant_name) LIKE ? OR UPPER(name) LIKE ?)`,
      )
      .bind(...binds)
      .all<{ id: string }>();
    rows = results ?? [];
  }

  return rows.map((r) => ({ transactionId: r.id, targetId: src.targetId }));
}
