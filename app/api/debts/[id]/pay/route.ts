/**
 * POST /api/debts/[id]/pay
 *
 * Log a manual payment (positive) or charge/correction (negative) against a
 * debt that is NOT linked to a real account. Writes a row to `debt_payments`
 * AND updates the cached `debts.balance_cents`. Atomic via D1 batch.
 *
 * Account-linked debts derive their balance live from the linked account
 * (see lib/debts.resolveDebtBalanceCents), so this endpoint refuses to log a
 * manual payment against a linked debt — the balance would be overwritten by
 * the next sync. Mirrors POST /api/goals/[goalId]/contribute.
 */

import { NextResponse, type NextRequest } from "next/server";
import { getApiUser } from "@/lib/auth/api-user";
import { getEnvAsync } from "@/lib/cf-context";
import { unauthorized, notFound, badRequest } from "@/lib/api-error";
import { auditAction } from "@/lib/audit";
import { debtPaymentSchema } from "@/schemas/domain/debt";
import { getHouseholdKey, sharedResourceWhere } from "@/lib/household";

export async function POST(
  req:  NextRequest,
  ctx:  { params: Promise<{ id: string }> },
) {
  const { id: debtId } = await ctx.params;
  const user = await getApiUser();
  if (!user) return unauthorized();

  const body = debtPaymentSchema.safeParse(await req.json().catch(() => ({})));
  if (!body.success) return badRequest("Invalid request", body.error.issues);

  const env = await getEnvAsync();
  const { householdId } = await getHouseholdKey(user.id, env);
  const scope = sharedResourceWhere(householdId, user.id);

  const debt = await env.DB_CORE
    .prepare(
      `SELECT id, user_id, household_id, balance_cents, account_id
       FROM debts WHERE id = ? AND ${scope.sql} LIMIT 1`,
    )
    .bind(debtId, ...scope.binds)
    .first<{ id: string; user_id: string; household_id: string | null; balance_cents: number; account_id: string | null }>();

  if (!debt) return notFound();

  // Linked debts track the live account balance — a manual payment here would
  // be clobbered on the next sync, so reject it.
  if (debt.account_id) {
    return badRequest("This debt is linked to an account; its balance updates automatically.");
  }

  const { amount, note } = body.data;
  // A positive `amount` is a payment, so it REDUCES the balance. Clamp the
  // resulting balance to [0, …) — paying past zero just zeroes the debt; the
  // ledger row preserves the user's intended payment amount for history.
  const rawBalance = debt.balance_cents - amount;
  const newBalance = Math.max(rawBalance, 0);
  const paidOff    = newBalance === 0;

  const paymentId = crypto.randomUUID();
  const now = new Date().toISOString();

  await env.DB_CORE.batch([
    env.DB_CORE
      .prepare(
        `INSERT INTO debt_payments
           (id, debt_id, user_id, household_id, amount_cents, note, paid_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(paymentId, debtId, user.id, debt.household_id, amount, note ?? null, now),
    env.DB_CORE
      .prepare(
        `UPDATE debts SET
           balance_cents = ?,
           updated_at    = strftime('%Y-%m-%dT%H:%M:%fZ','now')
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
    metadata:     { payment_id: paymentId, amount, paid_off: paidOff },
  });

  return NextResponse.json({
    paymentId,
    newBalance,
    paidOff,
  });
}
