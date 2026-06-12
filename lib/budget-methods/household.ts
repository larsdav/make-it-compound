/**
 * Household-aware budget-view resolution (Gap 2 — household / spouse access).
 *
 * A household shares ONE budget: the owner's `budget_setup` row and its
 * method-specific tables (fixed_bills, sinking_funds, zero_based_categories,
 * 50/30/20 percentages, custom snapshots, transaction mappings). A household
 * member ("partner") who has no active setup of their own FOLLOWS the
 * owner's budget — every method surface reads/aggregates under the owner's
 * user_id, and method-defining writes (method change, onboarding, target
 * edits) are owner-only (stable error code `owner_only`).
 *
 * Resolution rules (in order):
 *   1. Solo user, or the household owner themselves → own budget.
 *   2. Household member WITH their own active budget_setup → own budget.
 *      (Pre-existing peer setups keep working — joining a household never
 *      silently swaps a member's dashboard out from under them.)
 *   3. Household member with NO active setup, owner HAS one → partner view
 *      of the owner's budget.
 *   4. Neither has a setup → own (the member can onboard; if the owner later
 *      completes a setup first, rule 3 takes over on the member's next load
 *      as long as the member still has none).
 *
 * Every budget-method read path resolves through getBudgetView /
 * getBudgetOwnerId FIRST — the companion to resolveClientBudgetMethod
 * (which itself resolves the view internally). Behavioral contract:
 * specs/budget-methods.md §Households.
 */

import { cache } from "react";
import type { NextResponse } from "next/server";
import type { CompoundEnv } from "@/lib/db/env";
import { getHouseholdReadScope } from "@/lib/household";
import { apiError } from "@/lib/api-error";
import { HOUSEHOLD_ERRORS } from "@/lib/errors/messages";

export interface BudgetView {
  /** Whose budget_setup + method tables this viewer reads (and, for
   *  transaction mappings, writes). The viewer's own id unless rule 3. */
  budgetOwnerId: string;
  /** True when the viewer is a household member following the owner's
   *  budget (rule 3) — method-defining writes must be rejected. */
  isPartnerView: boolean;
  /** The budget owner's display name, for "Viewing X's budget" labels.
   *  Null unless isPartnerView (or the owner has no name set). */
  ownerName: string | null;
}

/**
 * Resolve whose budget this user views. Wrapped in React.cache so the
 * several helpers that re-resolve within one server render share a result;
 * outside a request scope cache() is a transparent pass-through.
 *
 * Cost: one KV-cached household-scope read + (household members only) one
 * indexed budget_setup existence read; the owner-name read happens only on
 * the partner-view path.
 */
export const getBudgetView = cache(async function getBudgetView(
  env: CompoundEnv,
  userId: string,
): Promise<BudgetView> {
  const self: BudgetView = { budgetOwnerId: userId, isPartnerView: false, ownerName: null };

  const scope = await getHouseholdReadScope(userId, env);
  if (!scope.householdId || !scope.ownerId || scope.ownerId === userId) return self;

  // One read covers both existence checks (member's own row wins).
  const { results } = await env.DB_CORE
    .prepare(
      `SELECT user_id FROM budget_setup
       WHERE user_id IN (?, ?) AND archived_at IS NULL AND cancelled_at IS NULL`,
    )
    .bind(userId, scope.ownerId)
    .all<{ user_id: string }>();
  const setupOwners = new Set((results ?? []).map((r) => r.user_id));

  if (setupOwners.has(userId) || !setupOwners.has(scope.ownerId)) return self;

  const owner = await env.DB_CORE
    .prepare("SELECT full_name FROM profiles WHERE id = ? LIMIT 1")
    .bind(scope.ownerId)
    .first<{ full_name: string | null }>();

  return {
    budgetOwnerId: scope.ownerId,
    isPartnerView: true,
    ownerName:     owner?.full_name ?? null,
  };
});

/** Convenience wrapper when only the id matters. */
export async function getBudgetOwnerId(env: CompoundEnv, userId: string): Promise<string> {
  return (await getBudgetView(env, userId)).budgetOwnerId;
}

/**
 * Owner-only gate for method-DEFINING writes (method change/restore/
 * initialize, every onboarding write, target edits). Returns a 403 with the
 * stable code `owner_only` when the caller is a household partner following
 * the owner's budget, null when the write may proceed.
 *
 * Deliberately NOT applied to transaction-mapping writes — partners may
 * categorize transactions (the mapping routes write under budgetOwnerId).
 */
export async function ownerOnlyGuard(
  env: CompoundEnv,
  userId: string,
): Promise<NextResponse | null> {
  const view = await getBudgetView(env, userId);
  if (!view.isPartnerView) return null;
  return apiError(403, HOUSEHOLD_ERRORS.ownerOnly, { code: "owner_only" });
}

/** Route-handler convenience form — resolves env itself so the guard is a
 *  two-line insertion right after the auth check. */
export async function requireBudgetOwner(userId: string): Promise<NextResponse | null> {
  const { getEnvAsync } = await import("@/lib/cf-context");
  return ownerOnlyGuard(await getEnvAsync(), userId);
}
