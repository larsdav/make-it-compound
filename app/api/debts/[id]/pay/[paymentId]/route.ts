/**
 * PATCH  /api/debts/[id]/pay/[paymentId]  — edit one payment entry
 * DELETE /api/debts/[id]/pay/[paymentId]  — remove one payment entry
 *
 * Mirrors POST /api/debts/[id]/pay, which adjusts the cached
 * `debts.balance_cents` by a DELTA rather than recomputing from a ledger sum
 * (a debt's balance and original balance are independent user-editable
 * inputs, so balance != original - sum(payments) in general). We keep the
 * same delta model here:
 *
 *   - A payment of `amount` reduced the balance by `amount` when logged.
 *   - Editing old→new adjusts the balance by (old - new): increasing the
 *     payment lowers the balance further, decreasing it raises the balance.
 *   - Deleting a payment of `old` raises the balance by `old`.
 *
 * The resulting balance is clamped to [0, …) exactly as POST does.
 *
 * Account-linked debts derive their balance live from the linked account and
 * have no manual ledger, so these refuse to touch a linked debt.
 *
 * 404 on non-owner / wrong debt — never disclose existence.
 */

import { NextResponse, type NextRequest } from "next/server";
import { getApiUser } from "@/lib/auth/api-user";
import { getEnvAsync } from "@/lib/cf-context";
import { unauthorized, notFound, badRequest } from "@/lib/api-error";
import { auditAction } from "@/lib/audit";
import { debtPaymentSchema } from "@/schemas/domain/debt";
import { getHouseholdKey, sharedResourceWhere } from "@/lib/household";
import { celebrateDebtPaidOff } from "@/lib/celebrations";

type DebtRow = {
  id:            string;
  household_id:  string | null;
  balance_cents: number;
  account_id:    string | null;
};

async function loadDebtAndEntry(
  debtId:    string,
  paymentId: string,
  userId:    string,
  env:       Awaited<ReturnType<typeof getEnvAsync>>,
) {
  const { householdId } = await getHouseholdKey(userId, env);
  const scope = sharedResourceWhere(householdId, userId);

  const debt = await env.DB_CORE
    .prepare(
      `SELECT id, household_id, balance_cents, account_id
       FROM debts WHERE id = ? AND ${scope.sql} LIMIT 1`,
    )
    .bind(debtId, ...scope.binds)
    .first<DebtRow>();

  if (!debt) return { debt: null, entry: null };

  // The payment must belong to this (already ownership-checked) debt, so a
  // paymentId from another debt is a no-op.
  const entry = await env.DB_CORE
    .prepare(
      `SELECT id, amount_cents FROM debt_payments
       WHERE id = ? AND debt_id = ? LIMIT 1`,
    )
    .bind(paymentId, debtId)
    .first<{ id: string; amount_cents: number }>();

  return { debt, entry };
}

export async function PATCH(
  req: NextRequest,
  ctx: { params: Promise<{ id: string; paymentId: string }> },
) {
  const { id: debtId, paymentId } = await ctx.params;
  const user = await getApiUser();
  if (!user) return unauthorized();

  const body = debtPaymentSchema.safeParse(await req.json().catch(() => ({})));
  if (!body.success) return badRequest("Invalid request", body.error.issues);

  const env = await getEnvAsync();
  const { debt, entry } = await loadDebtAndEntry(debtId, paymentId, user.id, env);
  if (!debt || !entry) return notFound();
  if (debt.account_id) {
    return badRequest("This debt is linked to an account; its balance updates automatically.");
  }

  const { amount, note } = body.data;
  // Reverse the old payment, then apply the new one: balance += old - new.
  const newBalance = Math.max(debt.balance_cents + entry.amount_cents - amount, 0);
  const paidOff    = newBalance === 0;

  await env.DB_CORE.batch([
    env.DB_CORE
      .prepare(
        `UPDATE debt_payments SET amount_cents = ?, note = ?
         WHERE id = ? AND debt_id = ?`,
      )
      .bind(amount, note ?? null, paymentId, debtId),
    env.DB_CORE
      .prepare(
        `UPDATE debts SET balance_cents = ?,
           updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
         WHERE id = ?`,
      )
      .bind(newBalance, debtId),
  ]);

  void auditAction({
    userId:       user.id,
    action:       "debt.update",
    resourceType: "debt",
    resourceId:   debtId,
    success:      true,
    metadata:     { payment_id: paymentId, edited_amount: amount, paid_off: paidOff },
  });

  // Server-side celebration (WS-4) — an edit can also bring a debt to zero.
  // (DELETE only raises the balance, so no hook there.)
  void celebrateDebtPaidOff(env, {
    debtId,
    userId:           user.id,
    prevBalanceCents: debt.balance_cents,
    newBalanceCents:  newBalance,
  });

  return NextResponse.json({ paymentId, newBalance, paidOff });
}

export async function DELETE(
  _req: NextRequest,
  ctx:  { params: Promise<{ id: string; paymentId: string }> },
) {
  const { id: debtId, paymentId } = await ctx.params;
  const user = await getApiUser();
  if (!user) return unauthorized();

  const env = await getEnvAsync();
  const { debt, entry } = await loadDebtAndEntry(debtId, paymentId, user.id, env);
  if (!debt || !entry) return notFound();
  if (debt.account_id) {
    return badRequest("This debt is linked to an account; its balance updates automatically.");
  }

  // Removing a payment of `old` returns that amount to the balance.
  const newBalance = Math.max(debt.balance_cents + entry.amount_cents, 0);

  await env.DB_CORE.batch([
    env.DB_CORE
      .prepare(`DELETE FROM debt_payments WHERE id = ? AND debt_id = ?`)
      .bind(paymentId, debtId),
    env.DB_CORE
      .prepare(
        `UPDATE debts SET balance_cents = ?,
           updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
         WHERE id = ?`,
      )
      .bind(newBalance, debtId),
  ]);

  void auditAction({
    userId:       user.id,
    action:       "debt.update",
    resourceType: "debt",
    resourceId:   debtId,
    success:      true,
    metadata:     { deleted_payment_id: paymentId },
  });

  return NextResponse.json({ newBalance });
}
