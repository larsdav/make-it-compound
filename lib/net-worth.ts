/**
 * Authoritative server-side household net worth.
 *
 * The ONE place the server computes net worth from live balances: household-
 * scoped accounts ([[lib/household]]), excluding accounts whose Plaid item is
 * disconnected (manual accounts always count), classified via the canonical
 * `computeNetWorthFromAccounts` (CLAUDE.md "asset/liability classification has
 * one home"). The account set matches what the web dashboard
 * (app/(app)/app/page.tsx) and the mobile dashboard (/api/mobile/dashboard)
 * display, so a snapshot recorded from this equals the live net-worth tile on
 * both clients.
 *
 * Used by POST /api/net-worth/snapshot to recompute server-side rather than
 * trust the (untrusted, possibly stale) mobile client's posted value — the
 * 2026-06-29 fix for the mobile build that counted every non-credit/loan
 * account as an asset and persisted a divergent household snapshot.
 */

import type { CompoundEnv } from "@/lib/db/env";
import { getHouseholdReadScope, householdScopeSql } from "@/lib/household";
import { computeNetWorthFromAccounts } from "@/schemas/domain/account";

export interface HouseholdNetWorth {
  netWorthCents: number;
  assetsCents:   number;
  debtsCents:    number;
}

export async function loadHouseholdNetWorth(
  userId: string,
  env:    CompoundEnv,
): Promise<HouseholdNetWorth> {
  const scope  = await getHouseholdReadScope(userId, env);
  const acctSc = householdScopeSql(scope, "user_id");
  const piSc   = householdScopeSql(scope, "user_id");

  const { results } = await env.DB_CORE
    .prepare(
      `SELECT type, subtype, current_balance_cents FROM accounts
       WHERE ${acctSc.whereClause}
         AND (plaid_item_id IS NULL
              OR plaid_item_id NOT IN (
                SELECT id FROM plaid_items WHERE ${piSc.whereClause} AND status = 'disconnected'
              ))`,
    )
    .bind(...acctSc.binds, ...piSc.binds)
    .all<{ type: string; subtype: string | null; current_balance_cents: number }>();

  return computeNetWorthFromAccounts(
    (results ?? []).map((a) => ({
      type:         a.type,
      subtype:      a.subtype,
      balanceCents: a.current_balance_cents,
    })),
  );
}
