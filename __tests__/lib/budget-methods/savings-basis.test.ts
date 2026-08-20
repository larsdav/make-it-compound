/**
 * Savings basis — take-home vs gross for a savings target.
 *
 * The bug this prevents: a target that is "25% of take-home" cannot count
 * 401(k)/HSA money, because that money is not in take-home. Crediting it anyway
 * is the numerator/denominator mismatch `savingsRateBasis` exists to stop, and
 * it would silently RAISE the user's spending allowance (the mixed-basis option
 * was considered and rejected 2026-08-20). Moving the BASIS to gross is the
 * coherent fix — both sides move together.
 *
 * Note the deliberate asymmetry with the Real Savings Rate card: employer match
 * is excluded from BOTH sides here (own saving ÷ own pay), while that card
 * counts it against a matching "gross pay + match" denominator.
 */

import {
  employeePretaxCents,
  availableToSpendCents,
  mustMoveFromCheckingCents,
} from "@/lib/budget-methods/savings-basis";

/** The real household: $258.22 deferral + $114.58 HSA + $150 match. */
const PRETAX = { four01kCents: 25_822, hsaCents: 11_458, matchCents: 15_000 };

const TAKE_HOME = 612_498;   // $6,124.98
const GROSS     = 1_032_898; // $10,328.98

test("employer match is excluded from the employee's own pre-tax", () => {
  // The match is real money toward the future, but this ratio measures the
  // user's own saving against their own pay — the gross figure is declared PAY,
  // which doesn't include the match either. Counting one side without the other
  // is the same mismatch in miniature.
  expect(employeePretaxCents(PRETAX)).toBe(37_280);
  expect(employeePretaxCents(PRETAX)).not.toBe(52_280);
});

test("gross basis: only the remainder leaves checking", () => {
  const target = Math.round((GROSS * 25) / 100); // $2,582.25
  const pretax = employeePretaxCents(PRETAX);

  expect(target).toBe(258_225);
  expect(mustMoveFromCheckingCents(target, pretax)).toBe(220_945);       // $2,209.45
  expect(availableToSpendCents(TAKE_HOME, target, pretax)).toBe(391_553); // $3,915.53
});

test("take-home basis subtracts the whole target (pre-tax never counts)", () => {
  const target = Math.round((TAKE_HOME * 25) / 100); // $1,531.25 — today's value

  expect(target).toBe(153_125);
  // pretaxOwn=0 on this basis by construction.
  expect(availableToSpendCents(TAKE_HOME, target, 0)).toBe(459_373); // $4,593.73
});

test("the gross basis is stricter than take-home, not a loophole", () => {
  // Guards against the rejected mixed basis, which would have RAISED the
  // allowance by the pre-tax amount while leaving the target untouched.
  const grossTarget    = Math.round((GROSS * 25) / 100);
  const takeHomeTarget = Math.round((TAKE_HOME * 25) / 100);
  const pretax         = employeePretaxCents(PRETAX);

  const grossAvailable    = availableToSpendCents(TAKE_HOME, grossTarget, pretax);
  const takeHomeAvailable = availableToSpendCents(TAKE_HOME, takeHomeTarget, 0);
  const mixedAvailable    = availableToSpendCents(TAKE_HOME, takeHomeTarget, pretax);

  expect(grossAvailable).toBeLessThan(takeHomeAvailable);
  expect(mixedAvailable).toBeGreaterThan(takeHomeAvailable);
});

test("a target fully covered by deferrals subtracts nothing from take-home", () => {
  expect(mustMoveFromCheckingCents(30_000, 37_280)).toBe(0);
  expect(availableToSpendCents(TAKE_HOME, 30_000, 37_280)).toBe(TAKE_HOME);
});

test("a target above take-home clamps the allowance at zero, never negative", () => {
  // A planning error to surface in the UI — not a negative number to hand a
  // caller that will render it as money.
  expect(availableToSpendCents(TAKE_HOME, 900_000, 0)).toBe(0);
});
