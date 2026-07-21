/**
 * HSA vault reads (hsa_reimbursables, migration 0144; accounts.tax_treatment,
 * migration 0143).
 *
 * The vault's headline number is the UNREIMBURSED total — how much the
 * household could withdraw from its HSA(s) tax-free today, receipt-evidenced.
 * All reads are household-scoped via sharedResourceWhere (goals/debts rule:
 * a row with household_id is visible to every member; a NULL-household row
 * belongs to its user alone). Writes stay per-caller in the mutation layer.
 *
 * Contract: specs/financial-planning.md §HSA vault. Plus-gated at the
 * route/page layer (PLUS_REQUIRED_CODE) — this lib never checks tier.
 */

import type { CompoundEnv } from "@/lib/db/env";
import { getHouseholdReadScope, householdScopeSql, sharedResourceWhere } from "@/lib/household";
import { ledgerForUser } from "@/lib/db/ledger";
import type { HsaReimbursableRow } from "@/lib/mutations/hsa";

export interface HsaVaultSummary {
  /** SUM of unreimbursed claims — the tax-free-withdrawal headline. */
  unreimbursedCents: number;
  unreimbursedCount: number;
  /** Lifetime reimbursed total (context line, not the headline). */
  reimbursedCents:   number;
  /** The household's tagged HSA accounts (tax_treatment='hsa'). */
  hsaAccounts: { id: string; name: string; balanceCents: number }[];
}

export async function getHsaVaultSummary(
  userId: string,
  env:    CompoundEnv,
): Promise<HsaVaultSummary> {
  const scope = await getHouseholdReadScope(userId, env);
  const where = sharedResourceWhere(scope.householdId, userId);
  const acct  = householdScopeSql(scope, "user_id");

  const [totals, accounts] = await Promise.all([
    env.DB_CORE
      .prepare(
        `SELECT status, COUNT(*) AS n, SUM(amount_cents) AS total
         FROM hsa_reimbursables
         WHERE ${where.sql}
         GROUP BY status`,
      )
      .bind(...where.binds)
      .all<{ status: string; n: number; total: number | null }>(),
    env.DB_CORE
      .prepare(
        `SELECT id, name, current_balance_cents
         FROM accounts
         WHERE ${acct.whereClause} AND tax_treatment = 'hsa'
         ORDER BY current_balance_cents DESC`,
      )
      .bind(...acct.binds)
      .all<{ id: string; name: string; current_balance_cents: number }>(),
  ]);

  let unreimbursedCents = 0;
  let unreimbursedCount = 0;
  let reimbursedCents   = 0;
  for (const row of totals.results ?? []) {
    if (row.status === "unreimbursed") {
      unreimbursedCents = row.total ?? 0;
      unreimbursedCount = row.n;
    } else if (row.status === "reimbursed") {
      reimbursedCents = row.total ?? 0;
    }
  }

  return {
    unreimbursedCents,
    unreimbursedCount,
    reimbursedCents,
    hsaAccounts: (accounts.results ?? []).map((a) => ({
      id: a.id, name: a.name, balanceCents: a.current_balance_cents,
    })),
  };
}

export async function listHsaReimbursables(
  userId: string,
  env:    CompoundEnv,
  opts:   { status?: "unreimbursed" | "reimbursed"; limit?: number; offset?: number } = {},
): Promise<HsaReimbursableRow[]> {
  const scope = await getHouseholdReadScope(userId, env);
  const where = sharedResourceWhere(scope.householdId, userId);
  const limit  = Math.min(Math.max(opts.limit ?? 100, 1), 200);
  const offset = Math.max(opts.offset ?? 0, 0);

  const statusSql = opts.status ? " AND status = ?" : "";
  const binds: (string | number)[] = [...where.binds];
  if (opts.status) binds.push(opts.status);
  binds.push(limit, offset);

  const { results } = await env.DB_CORE
    .prepare(
      `SELECT * FROM hsa_reimbursables
       WHERE ${where.sql}${statusSql}
       ORDER BY service_date DESC, created_at DESC
       LIMIT ? OFFSET ?`,
    )
    .bind(...binds)
    .all<HsaReimbursableRow>();
  return results ?? [];
}

/** Row fetch + household authorization in one step — null when the row
 *  doesn't exist OR the caller's household can't see it (indistinguishable
 *  by design; routes 404 either way, the attachments-route rule). */
export async function getHsaReimbursableForCaller(
  userId: string,
  env:    CompoundEnv,
  id:     string,
): Promise<HsaReimbursableRow | null> {
  const row = await env.DB_CORE
    .prepare(`SELECT * FROM hsa_reimbursables WHERE id = ?`)
    .bind(id)
    .first<HsaReimbursableRow>();
  if (!row) return null;

  const scope = await getHouseholdReadScope(userId, env);
  const visible =
    (row.household_id != null && row.household_id === scope.householdId) ||
    (row.household_id == null && scope.userIds.includes(row.user_id));
  return visible ? row : null;
}

/** Existing claim on a transaction (pre-check for 409 `already_tagged` and
 *  the transaction-detail badge). Household-visible rows only. */
export async function findHsaReimbursableByTransaction(
  userId: string,
  env:    CompoundEnv,
  transactionId: string,
): Promise<HsaReimbursableRow | null> {
  const scope = await getHouseholdReadScope(userId, env);
  const where = sharedResourceWhere(scope.householdId, userId);
  return await env.DB_CORE
    .prepare(
      `SELECT * FROM hsa_reimbursables
       WHERE transaction_id = ? AND ${where.sql}`,
    )
    .bind(transactionId, ...where.binds)
    .first<HsaReimbursableRow>();
}

export interface TaggableTransaction {
  id:           string;
  user_id:      string;
  date:         string;
  amount_cents: number;
  display_name: string;
}

/**
 * Validate a transaction id against the caller's household before tagging.
 * Cross-DB (transactions live in compound-ledger) so this is the app-code
 * validation the 0144 header requires — same rule as transaction_attachments.
 * Checks each member's ledger shard (shard-safe; one DB today). Only settled
 * EXPENSES qualify (amount_cents > 0 = outflow, pending = 0): you can't hold
 * a reimbursement claim against money that hasn't left yet.
 */
export async function getTaggableTransaction(
  userId: string,
  env:    CompoundEnv,
  transactionId: string,
): Promise<TaggableTransaction | null> {
  const scope = await getHouseholdReadScope(userId, env);
  const seen = new Set<D1Database>(); // dedup by physical shard (one DB today)
  for (const memberId of scope.userIds) {
    const ledger = ledgerForUser(memberId, env);
    if (seen.has(ledger)) continue;
    seen.add(ledger);
    const row = await ledger
      .prepare(
        `SELECT id, user_id, date, amount_cents,
                COALESCE(merchant_name_normalized, merchant_name, name) AS display_name
         FROM transactions
         WHERE id = ? AND user_id IN (${scope.userIds.map(() => "?").join(",")})
           AND amount_cents > 0 AND pending = 0`,
      )
      .bind(transactionId, ...scope.userIds)
      .first<TaggableTransaction>();
    if (row) return row;
  }
  return null;
}
