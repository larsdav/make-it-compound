/**
 * Debt balance helpers — shared by the goals/debts page and the payment
 * endpoint so the "what does this debt currently owe?" math lives in one
 * place. Pure functions only. Mirrors lib/goals.resolveGoalCurrentCents.
 */

/**
 * Resolve a debt's current outstanding balance in cents.
 *
 * For account-linked debts (accountId set + the linked account's balance is
 * known), the live account balance IS the amount still owed — Plaid reports a
 * liability's balance as the outstanding amount. We take abs() defensively in
 * case a provider returns a signed value, and floor at 0 so an over-paid /
 * credit-balance card doesn't render a negative owed amount. This makes
 * payments made through the real account auto-update the debt card without a
 * manual debt_payments row, the same way account-linked goals auto-track.
 *
 * For debts without a linked account, fall back to the denormalized
 * `debts.balance_cents`, which is maintained by the /pay endpoint and the
 * edit form.
 */
export function resolveDebtBalanceCents(input: {
  accountId:           string | null;
  accountBalanceCents: number | null;
  balanceCents:        number;
}): number {
  if (input.accountId && input.accountBalanceCents !== null) {
    return Math.max(0, Math.abs(input.accountBalanceCents));
  }
  return input.balanceCents;
}
