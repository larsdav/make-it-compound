/**
 * Standard amortization helper, used by the interest-paid page's payoff
 * slider. Computes months-to-payoff + total interest paid for a flat
 * monthly payment against a starting balance + APR.
 *
 * Formula: months = -ln(1 - balance·r / pmt) / ln(1 + r)
 *   where r = APR / 12.
 *
 * Returns null in three cases:
 *   - balance ≤ 0          → nothing to pay off
 *   - payment ≤ 0          → no progress possible
 *   - payment ≤ balance·r  → payment doesn't cover monthly interest,
 *                            so the balance grows forever
 *
 * All amounts in integer cents to avoid float-drift on long horizons.
 * APR is basis points (1 bps = 0.01%) — same unit the debts table uses.
 */
export interface AmortizeResult {
  months:        number;
  interestCents: number;
}

export function amortize(
  balanceCents:        number,
  aprBps:              number,
  monthlyPaymentCents: number,
): AmortizeResult | null {
  if (!Number.isFinite(balanceCents) || !Number.isFinite(aprBps) || !Number.isFinite(monthlyPaymentCents)) {
    return null;
  }
  if (balanceCents <= 0 || monthlyPaymentCents <= 0 || aprBps < 0) return null;

  const r = (aprBps / 10000) / 12;
  if (r === 0) {
    const months = Math.ceil(balanceCents / monthlyPaymentCents);
    return { months, interestCents: 0 };
  }

  const monthlyInterest = balanceCents * r;
  if (monthlyPaymentCents <= monthlyInterest) return null;

  const monthsRaw = -Math.log(1 - (balanceCents * r) / monthlyPaymentCents) / Math.log(1 + r);
  const months = Math.ceil(monthsRaw);

  // The final month is a partial payment, not a full `monthlyPaymentCents`.
  // Using `payment × months − balance` overcounts interest by the difference.
  // Compute the remaining balance after the (months − 1) full payments via the
  // closed-form amortization trajectory, then the final payment is whatever is
  // left plus that month's interest.
  const fullPayments = months - 1;
  const growth = Math.pow(1 + r, fullPayments);
  const balanceBeforeFinal = balanceCents * growth - monthlyPaymentCents * ((growth - 1) / r);
  const finalPayment = Math.max(0, balanceBeforeFinal * (1 + r));
  const totalPaid = monthlyPaymentCents * fullPayments + finalPayment;
  const interestCents = Math.max(0, Math.round(totalPaid - balanceCents));
  return { months, interestCents };
}
