/**
 * Pure multi-debt payoff simulation for the public debt-payoff calculator
 * (/resources/debt-payoff-calculator, also reachable via the
 * /tools/debt-payoff-calculator redirect). No imports, no side effects —
 * extracted from components/calculators/DebtPayoffCalculator.tsx so the math
 * is unit-testable independent of the UI.
 *
 * Model: monthly compounding (APR / 12) accrued on each open balance at the
 * start of the month, then payments applied. Total monthly budget =
 * sum(all minimums) + extra. Non-target debts receive their minimum; the
 * strategy's target debt gets everything left, so minimums freed by paid-off
 * debts cascade naturally to the target.
 *
 * Non-convergence guard: when the budget can't outpace interest accrual the
 * loop stops at MAX_PAYOFF_MONTHS and `months` comes back null — the UI shows
 * "Never" / a payment-too-low message instead of spinning forever.
 */

export type DebtPayoffStrategy = "minimum" | "snowball" | "avalanche";

export interface DebtInput {
  /** Current balance, dollars. */
  balance: number;
  /** Annual percentage rate, percent (22.99 = 22.99%). */
  apr: number;
  /** Required minimum payment per month, dollars. */
  minPayment: number;
}

export interface DebtPayoffPlanResult {
  /** Months until every balance hits zero; null = never converges (600-month cap). */
  months: number | null;
  /** Total interest accrued over the plan, rounded to whole dollars. */
  totalInterest: number;
  /** Month the FIRST individual debt is eliminated (snowball's "quick win"); null if none. */
  firstDebtPaidOffMonth: number | null;
}

export const MAX_PAYOFF_MONTHS = 600;

export function simulateDebtPayoff(
  debts: DebtInput[],
  extraMonthly: number,
  strategy: DebtPayoffStrategy,
): DebtPayoffPlanResult {
  if (debts.length === 0 || debts.every((d) => d.balance === 0)) {
    return { months: 0, totalInterest: 0, firstDebtPaidOffMonth: null };
  }

  const balances = debts.map((d) => d.balance);
  const hadBalance = debts.map((d) => d.balance > 0.01);
  let totalInterest = 0;
  let month = 0;
  let firstDebtPaidOffMonth: number | null = null;

  while (balances.some((b) => b > 0.01) && month < MAX_PAYOFF_MONTHS) {
    month++;

    // Accrue interest
    for (let i = 0; i < debts.length; i++) {
      const bal = balances[i]!;
      const debt = debts[i]!;
      if (bal > 0.01) {
        const interest = bal * (debt.apr / 100 / 12);
        totalInterest += interest;
        balances[i] = bal + interest;
      }
    }

    if (strategy === "minimum") {
      for (let i = 0; i < debts.length; i++) {
        const bal = balances[i]!;
        if (bal > 0.01) {
          const pay = Math.min(debts[i]!.minPayment, bal);
          balances[i] = bal - pay < 0.01 ? 0 : bal - pay;
        }
      }
    } else {
      const activeIdx = debts.map((_, i) => i).filter((i) => balances[i]! > 0.01);
      if (activeIdx.length === 0) break;

      let targetIdx = activeIdx[0]!;
      if (strategy === "avalanche") {
        targetIdx = activeIdx.reduce(
          (best, i) => (debts[i]!.apr > debts[best]!.apr ? i : best),
          activeIdx[0]!,
        );
      } else {
        targetIdx = activeIdx.reduce(
          (best, i) => (balances[i]! < balances[best]! ? i : best),
          activeIdx[0]!,
        );
      }

      const totalBudget = debts.reduce((sum, d) => sum + d.minPayment, 0) + extraMonthly;
      let used = 0;

      for (let i = 0; i < debts.length; i++) {
        if (i === targetIdx) continue;
        const bal = balances[i]!;
        if (bal > 0.01) {
          const pay = Math.min(debts[i]!.minPayment, bal);
          balances[i] = bal - pay < 0.01 ? 0 : bal - pay;
          used += pay;
        }
      }

      const targetBal = balances[targetIdx]!;
      const targetPay = Math.min(totalBudget - used, targetBal);
      balances[targetIdx] = targetBal - targetPay < 0.01 ? 0 : targetBal - targetPay;
    }

    // Record the first month any debt is eliminated
    if (firstDebtPaidOffMonth === null) {
      for (let i = 0; i < debts.length; i++) {
        if (hadBalance[i]! && balances[i] === 0) {
          firstDebtPaidOffMonth = month;
          break;
        }
      }
    }
  }

  return {
    months: month >= MAX_PAYOFF_MONTHS ? null : month,
    totalInterest: Math.round(totalInterest),
    firstDebtPaidOffMonth,
  };
}
