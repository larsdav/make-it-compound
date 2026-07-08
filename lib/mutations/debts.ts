/**
 * Shared SQL helpers for debt mutations.
 *
 * Accepts any D1Queryable (D1Database or D1DatabaseSession). Audit,
 * revalidatePath, and analytics stay in the caller.
 */

import type { D1Queryable } from "@/lib/db/server-session";

/**
 * Normalize a freedom-classification input (migration 0074) for storage.
 * "" and "auto" both mean "no override" → NULL, so only an explicit
 * payoff/strategic choice ever persists. Single normalizer for the web
 * Server Action and both REST routes — keep them agreeing on what "auto"
 * means.
 */
export function normalizeDebtTreatment(
  treatment: string | null | undefined,
): "payoff" | "strategic" | null {
  return treatment === "payoff" || treatment === "strategic" ? treatment : null;
}

/**
 * Insert a new debt. Returns the generated UUID.
 *
 * Single writer for both the web Server Action and the REST mirror.
 * `startingBalanceCents` (the account-link snapshot, so account-backed debts
 * track live balance — see lib/debts.resolveDebtBalanceCents) and `treatment`
 * (migration 0074: NULL = no override, else 'payoff'|'strategic') are optional
 * and default to NULL, so a caller that doesn't collect them behaves exactly as
 * the old column-omitting INSERT did.
 */
export async function dbCreateDebt(
  db: D1Queryable,
  userId: string,
  householdId: string | null,
  data: {
    name: string;
    type: string;
    balanceCents: number;
    originalBalanceCents: number;
    aprBasisPoints: number;
    minPaymentCents: number;
    payoffStrategy: string;
    accountId: string | null;
    startingBalanceCents?: number | null;
    treatment?: string | null;
  },
): Promise<string> {
  const id = crypto.randomUUID();
  await db
    .prepare(
      `INSERT INTO debts (id, user_id, household_id, name, type, balance_cents,
                          original_balance_cents, apr_basis_points,
                          min_payment_cents, payoff_strategy, account_id,
                          starting_balance_cents, treatment)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(
      id,
      userId,
      householdId,
      data.name,
      data.type,
      data.balanceCents,
      data.originalBalanceCents,
      data.aprBasisPoints,
      data.minPaymentCents,
      data.payoffStrategy,
      data.accountId ?? null,
      data.startingBalanceCents ?? null,
      data.treatment ?? null,
    )
    .run();
  return id;
}
