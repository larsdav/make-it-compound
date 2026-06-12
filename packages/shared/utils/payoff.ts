/**
 * Standard amortization helper — months-to-payoff + total interest for a
 * flat monthly payment against a starting balance + APR.
 *
 * MIRROR of the web's `lib/interest/payoff.ts` (the web app can't import
 * this package — same constraint as brand.ts). A jest guard
 * (`packages/shared/__tests__/payoff-sync.test.ts`, runs in the root suite)
 * compares the two implementations' outputs so they can never drift.
 *
 * Formula: months = -ln(1 - balance·r / pmt) / ln(1 + r), r = APR / 12.
 *
 * Returns null in three cases:
 *   - balance ≤ 0          → nothing to pay off
 *   - payment ≤ 0          → no progress possible
 *   - payment ≤ balance·r  → payment doesn't cover monthly interest,
 *                            so the balance grows forever
 *
 * All amounts in integer cents; APR is basis points (1 bps = 0.01%).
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
