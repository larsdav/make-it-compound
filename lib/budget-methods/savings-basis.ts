/**
 * Savings BASIS — which income figure a savings target is a share of, and how
 * much of that target is already met before the paycheck lands.
 *
 * Method-agnostic on purpose, but note where it can and cannot be applied:
 *
 *   - A method whose target is a SAVINGS target alone (Pay Yourself First, a
 *     custom bucket tagged as saving) can sit on either basis.
 *   - A method that PARTITIONS SPENDING (50/30/20, zero-based, envelope,
 *     plan-ahead) can NOT. Its allocations must sum to money that actually
 *     arrives: 50/30/20's percentages must total exactly 100 of ONE income
 *     figure (`percentages_invalid`), and on a gross basis needs+wants alone
 *     can exceed take-home — an unbalanceable budget. Zero-based and envelope
 *     have the same problem: you cannot allocate the taxes and deferrals that
 *     never reach the account. Those methods stay on take-home and credit
 *     pre-tax to their savings PROGRESS instead of their targets.
 *
 * ── Why 'gross' exists ───────────────────────────────────────────────────────
 * A target that is a % of TAKE-HOME cannot count 401(k)/HSA money, because that
 * money is not in take-home — crediting it anyway is the numerator/denominator
 * basis mismatch [[lib/savings-rate]].savingsRateBasis exists to prevent (it
 * would make "25% of take-home" describe nothing real, and would silently RAISE
 * the user's spending allowance). Moving the BASIS to gross is the coherent fix:
 * both sides move together.
 *
 * ── Employer match is excluded from BOTH sides ───────────────────────────────
 * `pretaxOwnCents` is the employee's own deferral (401k + HSA) and never the
 * employer match, and the gross figure is the user's declared gross PAY, which
 * likewise does not include the match. Keeping the match out of both keeps the
 * ratio meaningful — it measures the user's own saving against their own pay.
 * (The Real Savings Rate card on /app/analytics is a different question and DOES
 * count the match, on a matching "gross pay + match" denominator.)
 */

import type { CompoundEnv } from "@/lib/db/env";
import { loadHouseholdPretax, type PretaxComponents } from "@/lib/savings/pretax";
import { SAVINGS_BASES, type SavingsBasis } from "@/lib/budget-methods/types";

export { SAVINGS_BASES, type SavingsBasis };

/**
 * The employee's OWN pre-tax saving — 401(k)/403(b) deferral + HSA. Never
 * includes the employer match; see the module note. This is the single
 * definition of "pre-tax that counts toward a savings target".
 */
export function employeePretaxCents(c: PretaxComponents): number {
  return c.four01kCents + c.hsaCents;
}

export interface SavingsBasisContext {
  basis: SavingsBasis;
  /** The income a percentage target is applied to: gross when basis='gross'
   *  and a gross figure is declared, take-home otherwise. */
  basisIncomeCents: number | null;
  /** Monthly take-home — what can actually be spent, whatever the basis. */
  takeHomeCents: number | null;
  /** Employee 401k + HSA per month. Counts toward a gross-basis target; always
   *  0 on the take-home basis, where crediting it would mix bases. */
  pretaxOwnCents: number;
  /** True when basis='gross' was requested but no gross is declared, so the
   *  context silently fell back to take-home. Surfaces as a prompt to complete
   *  the paycheck rather than a wrong number. */
  grossMissing: boolean;
}

/**
 * Resolve the basis context for a household. `takeHomeCents` is passed in by
 * the caller (every call site has already resolved it via
 * [[lib/budget-methods/income]].resolveProfileTakeHomeCents) so this only adds
 * the one profile read for the pre-tax buckets.
 *
 * FALLS BACK to take-home when basis='gross' but no gross is declared: a target
 * of "25% of nothing" would resolve to $0 and hand the user their whole income
 * to spend. The fallback is reported via `grossMissing`, never swallowed.
 */
export async function resolveSavingsBasisContext(
  userId:        string,
  env:           CompoundEnv,
  basis:         SavingsBasis,
  takeHomeCents: number | null,
): Promise<SavingsBasisContext> {
  if (basis !== "gross") {
    return { basis: "take_home", basisIncomeCents: takeHomeCents, takeHomeCents, pretaxOwnCents: 0, grossMissing: false };
  }

  const pretax = await loadHouseholdPretax(userId, env);
  const grossMissing = pretax.grossIncomeCents <= 0;
  return {
    basis: "gross",
    basisIncomeCents: grossMissing ? takeHomeCents : pretax.grossIncomeCents,
    takeHomeCents,
    // On the fallback the target is a share of take-home, so pre-tax must NOT
    // count — that would be the exact mixed basis this module avoids.
    pretaxOwnCents: grossMissing ? 0 : employeePretaxCents(pretax),
    grossMissing,
  };
}

/**
 * Available-to-spend for a savings target on either basis.
 *
 * Take-home basis: take-home − target (the long-standing PYF rule — never
 * subtract bills or fixed expenses; that would change the method's character).
 *
 * Gross basis: the target counts money that never lands in the account, so only
 * the REMAINDER has to be moved out of checking:
 *     take-home − max(0, target − pretaxOwn)
 * A target already covered by deferrals alone subtracts nothing. Clamped at 0 —
 * a target above take-home is a planning error to surface in the UI, not a
 * negative allowance to hand the caller.
 */
export function availableToSpendCents(
  takeHomeCents:  number,
  targetCents:    number,
  pretaxOwnCents: number,
): number {
  const mustMove = Math.max(0, targetCents - pretaxOwnCents);
  return Math.max(0, takeHomeCents - mustMove);
}

/** The part of the target the user still has to move from checking. */
export function mustMoveFromCheckingCents(targetCents: number, pretaxOwnCents: number): number {
  return Math.max(0, targetCents - pretaxOwnCents);
}
