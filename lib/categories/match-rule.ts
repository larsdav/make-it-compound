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
import { isKnownVariableSpend } from "@/lib/merchants/variable-spend";

export type MatchType = "exact" | "starts_with" | "contains";

export interface CategoryRule {
  /** Normalized merchant key (uppercase, prefix-stripped). */
  pattern:     string;
  matchType:   MatchType;
  /** Category id, NOT name. Callers map id→name when needed. */
  categoryId:  string;
  categoryName: string;
  /** null = matches any amount; non-null = exact-cents rule (migration 0019). */
  amountCents: number | null;
  /** ISO timestamp — used to sort few-shot examples by recency. */
  createdAt:   string | null;
}

interface RuleRow {
  pattern:             string;
  pattern_normalized:  string | null;
  match_type:          string;
  category_id:         string;
  category_name:       string;
  amount_cents:        number | null;
  created_at:          string | null;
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
                  cr.category_id, cr.amount_cents, cr.created_at,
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
                  cr.category_id, cr.amount_cents, cr.created_at,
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
    pattern:      r.pattern_normalized ?? normalizeMerchant(r.pattern),
    matchType:    normalizeMatchType(r.match_type),
    categoryId:   r.category_id,
    categoryName: r.category_name,
    amountCents:  r.amount_cents,
    createdAt:    r.created_at,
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
 * Two-pass rule lookup.
 *
 * Pass 1 — exact-amount match. Runs for every merchant. The most specific
 *           rule a user ever creates: "this exact dollar amount from this
 *           merchant means this category" ($325 Venmo → Daycare).
 *
 * Pass 2 — merchant-wide rule (amount=null). Skipped for pass-through
 *           merchants (Venmo, Zelle, Amazon, Walmart, etc.) so a stale
 *           legacy `(VENMO)` row cannot blanket-categorize unrelated
 *           charges. Non-pass-through merchants (Netflix, Spotify) keep
 *           the merchant-wide semantics — "a charge from Netflix means
 *           Streaming, period".
 *
 * Returns the matched rule (the caller decides whether to use id or name).
 */
export function matchRule(
  rawMerchant: string,
  amountCents: number,
  rules:       CategoryRule[],
): CategoryRule | null {
  const m = normalizeMerchant(rawMerchant);
  if (!m) return null;
  const passThrough = isKnownVariableSpend(m);

  for (const r of rules) {
    if (!r.pattern || r.amountCents !== amountCents) continue;
    if (matches(m, r)) return r;
  }
  if (passThrough) return null;
  for (const r of rules) {
    if (!r.pattern || r.amountCents !== null) continue;
    if (matches(m, r)) return r;
  }
  return null;
}

function matches(normalizedMerchant: string, rule: CategoryRule): boolean {
  if (rule.matchType === "exact")        return normalizedMerchant === rule.pattern;
  if (rule.matchType === "starts_with")  return normalizedMerchant.startsWith(rule.pattern);
  return normalizedMerchant.includes(rule.pattern);
}
