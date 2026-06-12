/**
 * Shared rule-match logic for the categorization paths.
 *
 * Two callers need identical semantics:
 *   1. lib/plaid/sync.ts — runs on every webhook sync
 *   2. app/(app)/actions.applyCategorizationRules — the manual "Apply rules"
 *      button on /app/transactions
 *
 * Before this module existed they were two divergent implementations: sync
 * used pattern_normalized + amount_cents + pass-through gating; "Apply
 * rules" used raw lowercase string + ignored amount + ignored pass-through.
 * A stale `(VENMO → Daycare)` rule could blanket every Venmo charge when
 * the user clicked "Apply rules". This module is the single source of truth.
 */

import type { D1Database } from "@cloudflare/workers-types";
import { normalizeMerchant } from "@/lib/merchants/normalize";
import { isPaymentNetwork } from "@/lib/merchants/variable-spend";

export type MatchType = "exact" | "starts_with" | "contains";

/**
 * The merchant-key fields the 4-pass matcher reads. Any rule shape carrying
 * these participates — category_rules here, method_mapping_rules in
 * lib/budget-methods/mapping-rules.ts (same pass order, one implementation).
 */
export interface MerchantRuleKey {
  /** Normalized merchant key (uppercase, prefix-stripped). */
  pattern:     string;
  matchType:   MatchType;
  /** null = matches any amount; non-null = exact-cents rule (migration 0019). */
  amountCents: number | null;
  /** Plaid Enrich entity id, migration 0024. When set, this is the preferred
   *  match key — entity-keyed rules always run before pattern-keyed rules. */
  entityId:    string | null;
  /** Counterparty entity id for pass-throughs (Venmo + recipient). When set,
   *  the rule matches only that specific (merchant, counterparty) pair. */
  counterpartyEntityId: string | null;
}

export interface CategoryRule extends MerchantRuleKey {
  /** Category id, NOT name. Callers map id→name when needed. */
  categoryId:  string;
  categoryName: string;
  /** ISO timestamp — used to sort few-shot examples by recency. */
  createdAt:   string | null;
}

interface RuleRow {
  pattern:                 string;
  pattern_normalized:      string | null;
  match_type:              string;
  category_id:             string;
  category_name:           string;
  amount_cents:            number | null;
  entity_id:               string | null;
  counterparty_entity_id:  string | null;
  created_at:              string | null;
}

/**
 * Load every rule visible to this user's scope.
 * Household rules + the user's solo (household_id IS NULL) rows.
 */
export async function loadRulesForScope(
  core:        D1Database,
  userId:      string,
  householdId: string | null,
): Promise<CategoryRule[]> {
  const { results } = householdId
    ? await core
        .prepare(
          `SELECT cr.pattern, cr.pattern_normalized, cr.match_type,
                  cr.category_id, cr.amount_cents, cr.entity_id,
                  cr.counterparty_entity_id, cr.created_at,
                  c.name AS category_name
           FROM category_rules cr
           JOIN categories c ON c.id = cr.category_id
           WHERE cr.household_id = ? OR (cr.household_id IS NULL AND cr.user_id = ?)`,
        )
        .bind(householdId, userId)
        .all<RuleRow>()
    : await core
        .prepare(
          `SELECT cr.pattern, cr.pattern_normalized, cr.match_type,
                  cr.category_id, cr.amount_cents, cr.entity_id,
                  cr.counterparty_entity_id, cr.created_at,
                  c.name AS category_name
           FROM category_rules cr
           JOIN categories c ON c.id = cr.category_id
           WHERE cr.user_id = ?`,
        )
        .bind(userId)
        .all<RuleRow>();

  return (results ?? []).map((r) => ({
    // Prefer the persisted normalized key; fall back to live normalization
    // for any row that pre-dates migration 0013's backfill.
    pattern:              r.pattern_normalized ?? normalizeMerchant(r.pattern),
    matchType:            normalizeMatchType(r.match_type),
    categoryId:           r.category_id,
    categoryName:         r.category_name,
    amountCents:          r.amount_cents,
    entityId:             r.entity_id,
    counterpartyEntityId: r.counterparty_entity_id,
    createdAt:            r.created_at,
  }));
}

/**
 * Coerce historical match_type values to the canonical snake_case set.
 * Pre-existing rows may have `'startsWith'` from an older code path;
 * treat them as `'starts_with'` so they still match.
 */
function normalizeMatchType(raw: string): MatchType {
  const s = raw.toLowerCase();
  if (s === "exact") return "exact";
  if (s === "starts_with" || s === "startswith") return "starts_with";
  return "contains";
}

/**
 * Inputs to the rule matcher. `entityId` / `counterpartyEntityId` come
 * from `merchant_intelligence` when Plaid Enrich has classified this
 * description; both are optional so the matcher works pre-Enrich.
 */
export interface MatchInput {
  rawMerchant:          string;
  amountCents:          number;
  entityId:             string | null;
  counterpartyEntityId: string | null;
}

/**
 * Four-pass rule lookup, most specific first.
 *
 * Pass 1 — entity + counterparty match. Migration 0024. The most precise
 *           rule a pass-through user can create: "$X from Venmo to Daycare
 *           = Childcare", independent of amount drift.
 * Pass 2 — entity-only match. The everyday durable case: "Anything from
 *           the Netflix entity = Streaming."
 * Pass 3 — pattern + exact-amount match. Migration 0019 legacy path. Still
 *           needed because (a) rules written before 0024 don't have
 *           entity_id, and (b) Enrich hasn't yet run for some merchants.
 * Pass 4 — pattern-wide rule (amount=null). Skipped for payment-network
 *           merchants (Venmo / Zelle / Cash App / PayPal / Apple Cash)
 *           so a stale `(VENMO)` row can't blanket-tag unrelated
 *           charges. Retailers (Amazon, Walmart…) and everything else
 *           keep merchant-wide semantics — "all Walmart = Groceries"
 *           is what the user means by "Apply to all".
 *
 * Pre-Enrich rules keep working unchanged. Once Enrich populates
 * entity_id on incoming transactions, NEW rules write entity_id and the
 * entity-keyed passes (1-2) take precedence over the legacy passes (3-4).
 */
export function matchMerchantRule<T extends MerchantRuleKey>(input: MatchInput, rules: T[]): T | null {
  // Pass 1 — entity + counterparty. Specifically (entity_id matches AND
  // counterparty_entity_id either matches exactly or is null on the rule
  // when the input has none). Strict pairing.
  if (input.entityId) {
    for (const r of rules) {
      if (r.entityId !== input.entityId) continue;
      if (r.counterpartyEntityId === null) continue;
      if (r.counterpartyEntityId === input.counterpartyEntityId) return r;
    }
    // Pass 2 — entity-only (rule has no counterparty constraint).
    for (const r of rules) {
      if (r.entityId !== input.entityId) continue;
      if (r.counterpartyEntityId !== null) continue;
      return r;
    }
  }

  // Pass 3 + 4 — legacy pattern-based matching for rows the user wrote
  // before Enrich landed (or for merchants Enrich hasn't seen yet).
  const m = normalizeMerchant(input.rawMerchant);
  if (!m) return null;
  const isWire = isPaymentNetwork(m);

  // Pass 3 — pattern + exact-amount.
  for (const r of rules) {
    if (!r.pattern || r.amountCents !== input.amountCents) continue;
    if (matches(m, r)) return r;
  }
  // Pass 4 — pattern wide (amount=null). Skip for payment networks.
  if (isWire) return null;
  for (const r of rules) {
    if (!r.pattern || r.amountCents !== null) continue;
    if (matches(m, r)) return r;
  }
  return null;
}

/** Category-typed entry point — the original public name, kept for the
 *  sync + "Apply rules" callers. Same implementation, narrowed type. */
export function matchRule(input: MatchInput, rules: CategoryRule[]): CategoryRule | null {
  return matchMerchantRule(input, rules);
}

function matches(normalizedMerchant: string, rule: MerchantRuleKey): boolean {
  if (rule.matchType === "exact")        return normalizedMerchant === rule.pattern;
  if (rule.matchType === "starts_with")  return normalizedMerchant.startsWith(rule.pattern);
  return normalizedMerchant.includes(rule.pattern);
}
