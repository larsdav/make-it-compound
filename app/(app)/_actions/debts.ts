"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { getEnvAsync } from "@/lib/cf-context";
import { auditAction } from "@/lib/audit";
import { toUserMessage } from "@/lib/errors";
import { requireRequestUser } from "@/lib/auth/request-user";
import { getHouseholdKey, sharedResourceWhere, getHouseholdReadScope, householdScopeSql } from "@/lib/household";
import { uuid as uuidSchema } from "@/schemas/primitives";
import { flushBookmark } from "@/lib/db/server-session";
import { getDbs } from "./shared";

// ── Debts ────────────────────────────────────────────────────────────────────

/**
 * Snapshot the outstanding balance of a household-visible account, scoped so a
 * caller can never snapshot an account they don't own. Returns abs(cents) (a
 * liability's outstanding amount is positive) or null if the account isn't
 * found — in which case the caller should drop the link, matching /api/goals.
 */
async function accountBalanceSnapshot(
  env: Awaited<ReturnType<typeof getEnvAsync>>,
  userId: string,
  accountId: string,
): Promise<number | null> {
  const readScope = await getHouseholdReadScope(userId, env);
  const aSc = householdScopeSql(readScope, "user_id");
  const acct = await env.DB_CORE
    .prepare(
      `SELECT current_balance_cents FROM accounts
       WHERE id = ? AND ${aSc.whereClause} LIMIT 1`,
    )
    .bind(accountId, ...aSc.binds)
    .first<{ current_balance_cents: number | null }>();
  if (!acct) return null;
  return acct.current_balance_cents != null ? Math.abs(acct.current_balance_cents) : null;
}

export type DebtInput = {
  name: string;
  type: string;
  balance: string;
  original_balance: string;
  apr: string;
  min_payment: string;
  payoff_strategy: string;
  account_id: string;
  // Freedom-classification override (migration 0074). "" / "auto" = classify by
  // type + APR; "payoff" = force into the debt-free countdown; "strategic" =
  // carry it / exclude from the countdown. Stored as NULL for "" and "auto".
  treatment?: string;
};

const debtSchema = z.object({
  name: z.string().min(1).max(100),
  type: z.string().max(50),
  balance: z.string().regex(/^\d*\.?\d{0,2}$/),
  original_balance: z.string().regex(/^\d*\.?\d{0,2}$/),
  apr: z.string().regex(/^\d*\.?\d{0,4}$/),
  min_payment: z.string().regex(/^\d*\.?\d{0,2}$/),
  payoff_strategy: z.enum(["avalanche", "snowball", ""]),
  account_id: z.string(),
  treatment: z.enum(["auto", "payoff", "strategic", ""]).optional(),
});

// "" and "auto" both mean "no override" → store NULL so only an explicit
// payoff/strategic choice ever persists.
function debtTreatmentValue(treatment: string | undefined): string | null {
  return treatment === "payoff" || treatment === "strategic" ? treatment : null;
}

export async function createDebt(input: DebtInput) {
  if (!debtSchema.safeParse(input).success) return { error: "Invalid input" };
  const user = await requireRequestUser();
  const { core, env } = await getDbs();
  const { householdId } = await getHouseholdKey(user.id, env);

  const debtId = crypto.randomUUID();
  // When linking to a real account, snapshot its current balance so the debt
  // card can track the live balance (see lib/debts.resolveDebtBalanceCents),
  // matching the account-linked behavior goals use.
  const startingBalanceCents = input.account_id
    ? await accountBalanceSnapshot(env, user.id, input.account_id)
    : null;
  try {
    await core
      .prepare(
        `INSERT INTO debts (id, user_id, household_id, name, type, balance_cents,
                            original_balance_cents, apr_basis_points,
                            min_payment_cents, payoff_strategy, account_id,
                            starting_balance_cents, treatment)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(
        debtId,
        user.id,
        householdId,
        input.name,
        input.type,
        Math.round(parseFloat(input.balance || "0") * 100),
        Math.round(parseFloat(input.original_balance || "0") * 100),
        Math.round(parseFloat(input.apr || "0") * 100),
        Math.round(parseFloat(input.min_payment || "0") * 100),
        input.payoff_strategy || "avalanche",
        input.account_id || null,
        startingBalanceCents,
        debtTreatmentValue(input.treatment),
      )
      .run();
  } catch (err) {
    return { error: toUserMessage(err) };
  }
  void auditAction({
    userId:       user.id,
    action:       "debt.create",
    resourceType: "debt",
    resourceId:   debtId,
    success:      true,
    metadata:     {
      name:            input.name,
      type:            input.type,
      balance_cents:   Math.round(parseFloat(input.balance || "0") * 100),
      payoff_strategy: input.payoff_strategy || "avalanche",
    },
  });
  await flushBookmark(core);
  revalidatePath("/app/goals");
  return {};
}

export async function updateDebt(id: string, input: DebtInput) {
  if (!uuidSchema.safeParse(id).success) return { error: "Invalid id" };
  if (!debtSchema.safeParse(input).success) return { error: "Invalid input" };
  const user = await requireRequestUser();
  const { core, env } = await getDbs();
  const { householdId } = await getHouseholdKey(user.id, env);
  const scope = sharedResourceWhere(householdId, user.id);

  // Re-snapshot the linked account's balance whenever the debt is (re)linked
  // to an account, so live-balance tracking anchors to the current balance.
  // Unlinking clears the snapshot back to NULL.
  const startingBalanceCents = input.account_id
    ? await accountBalanceSnapshot(env, user.id, input.account_id)
    : null;

  try {
    const res = await core
      .prepare(
        `UPDATE debts SET
           name                    = ?,
           type                    = ?,
           balance_cents           = ?,
           original_balance_cents  = ?,
           apr_basis_points        = ?,
           min_payment_cents       = ?,
           payoff_strategy         = ?,
           account_id              = ?,
           starting_balance_cents  = ?,
           treatment               = ?,
           updated_at              = strftime('%Y-%m-%dT%H:%M:%fZ','now')
         WHERE id = ? AND ${scope.sql}`,
      )
      .bind(
        input.name,
        input.type,
        Math.round(parseFloat(input.balance || "0") * 100),
        Math.round(parseFloat(input.original_balance || "0") * 100),
        Math.round(parseFloat(input.apr || "0") * 100),
        Math.round(parseFloat(input.min_payment || "0") * 100),
        input.payoff_strategy || "avalanche",
        input.account_id || null,
        startingBalanceCents,
        debtTreatmentValue(input.treatment),
        id,
        ...scope.binds,
      )
      .run();
    if ((res.meta?.changes ?? 0) === 0) {
      return { error: "Debt not found" };
    }
  } catch (err) {
    return { error: toUserMessage(err) };
  }
  void auditAction({
    userId:       user.id,
    action:       "debt.update",
    resourceType: "debt",
    resourceId:   id,
    success:      true,
    metadata:     {
      name:            input.name,
      type:            input.type,
      balance_cents:   Math.round(parseFloat(input.balance || "0") * 100),
      payoff_strategy: input.payoff_strategy || "avalanche",
    },
  });
  await flushBookmark(core);
  revalidatePath("/app/goals");
  return {};
}

export async function deleteDebt(id: string) {
  if (!uuidSchema.safeParse(id).success) return { error: "Invalid id" };
  const user = await requireRequestUser();
  const { core, env } = await getDbs();
  const { householdId } = await getHouseholdKey(user.id, env);
  const scope = sharedResourceWhere(householdId, user.id);
  try {
    const res = await core
      .prepare(`DELETE FROM debts WHERE id = ? AND ${scope.sql}`)
      .bind(id, ...scope.binds)
      .run();
    if ((res.meta?.changes ?? 0) === 0) {
      return { error: "Debt not found" };
    }
  } catch (err) {
    return { error: toUserMessage(err) };
  }
  void auditAction({
    userId:       user.id,
    action:       "debt.delete",
    resourceType: "debt",
    resourceId:   id,
    success:      true,
  });
  await flushBookmark(core);
  revalidatePath("/app/goals");
  return {};
}
