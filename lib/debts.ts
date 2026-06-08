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

export interface DebtPayoffProjection {
  /** Whole months until the balance reaches zero. */
  months:             number;
  /** Total interest paid over the life of the payoff, in cents. */
  totalInterestCents: number;
}

/**
 * Single-debt fixed-payment amortization. Given a starting balance, an APR in
 * basis points, and a fixed monthly payment, simulate month-by-month until the
 * balance clears and report the number of months + total interest paid.
 *
 * This is the math behind the debts page's payoff projection AND its
 * "extra payment simulator" (call with `minPaymentCents + extraCents` to model
 * paying extra). Extracted from GoalsDebtsManager so the projection shown
 * on-screen and any what-if recompute share ONE implementation — and so it's
 * unit-testable. The multi-debt avalanche/snowball simulator in
 * lib/freedom.ts is a separate, whole-portfolio model; this is the per-debt one.
 *
 * Returns null when the payment can't make progress (balance ≤ 0, payment ≤ 0,
 * or the payment never exceeds the monthly interest so the balance never falls)
 * — the caller renders nothing rather than a fictional payoff date. The
 * 600-month (50-year) cap is the non-convergence guard.
 */
export function calcDebtPayoff(
  balanceCents:    number,
  aprBasisPoints:  number,
  monthlyPaymentCents: number,
): DebtPayoffProjection | null {
  if (balanceCents <= 0 || monthlyPaymentCents <= 0) return null;
  // basis points → annual decimal → monthly. 1500 bps = 15% APR = 0.0125/mo.
  const monthlyRate = aprBasisPoints > 0 ? aprBasisPoints / 10_000 / 12 : 0;
  let balance = balanceCents;
  let months = 0;
  let totalInterest = 0;
  while (balance > 0 && months < 600) {
    const interest = Math.round(balance * monthlyRate);
    const payment  = Math.min(monthlyPaymentCents, balance + interest);
    totalInterest += interest;
    balance = balance + interest - payment;
    months++;
  }
  if (months >= 600) return null;
  return { months, totalInterestCents: totalInterest };
}
