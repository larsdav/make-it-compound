/**
 * Profile take-home income resolution for budget methods.
 *
 * Every budget method budgets against ONE monthly income number. When the
 * user has a declared take-home income on their profile
 * (`profiles.monthly_income_cents`, Settings → "Monthly Take-Home Income"),
 * that is the source of truth — resolved at READ time so a profile edit (or
 * a household member joining/leaving/updating theirs) flows into every
 * method surface immediately, with no sync hook to forget. For households
 * the effective income is the SUM of every member's declared take-home.
 *
 * Precedence: household-summed profile take-home (when any member has one
 * set > 0) → the setup's own `budget_setup.monthly_income_cents` (entered
 * during onboarding / the targets editor). `BudgetSetupRow.incomeSource`
 * tells the UI which one won, so income editors can route the user to the
 * profile instead of writing a shadowed setup value.
 *
 * Behavioral contract: specs/budget-methods.md §Income resolution.
 */

import type { D1Queryable } from "@/lib/db/server-session";
import { payYourselfFirstTargetCents } from "@/lib/budget-methods/types";
import { availableToSpendCents, type SavingsBasisContext } from "@/lib/budget-methods/savings-basis";
import type { BudgetSetupRow } from "@/lib/budget-methods/setup";

interface ProfileIncomeRow {
  own: number | null;
  household_id: string | null;
  hh_total: number | null;
}

function effectiveCents(r: ProfileIncomeRow | null | undefined): number | null {
  if (!r) return null;
  const cents = r.household_id !== null ? (r.hh_total ?? 0) : (r.own ?? 0);
  return cents > 0 ? cents : null;
}

/**
 * The budget owner's declared take-home in cents — household-summed when the
 * owner belongs to a household (negative/zero member values are ignored).
 * Null when nobody has one set. `db` must reach compound-core (profiles).
 */
export async function resolveProfileTakeHomeCents(
  db: D1Queryable,
  ownerUserId: string,
): Promise<number | null> {
  const row = await db
    .prepare(
      `SELECT p.monthly_income_cents AS own, p.household_id,
              (SELECT COALESCE(SUM(m.monthly_income_cents), 0) FROM profiles m
                WHERE m.household_id = p.household_id AND m.monthly_income_cents > 0) AS hh_total
       FROM profiles p WHERE p.id = ? LIMIT 1`,
    )
    .bind(ownerUserId)
    .first<ProfileIncomeRow>();
  return effectiveCents(row);
}

/** Batched form for roster reads (coach summaries). Keep ids ≤ 90 per call
 *  (D1 100-bound-param limit); callers already chunk at 10. */
export async function resolveProfileTakeHomeForUsers(
  db: D1Queryable,
  userIds: string[],
): Promise<Map<string, number>> {
  const out = new Map<string, number>();
  if (userIds.length === 0) return out;
  const ph = userIds.map(() => "?").join(",");
  const { results } = await db
    .prepare(
      `SELECT p.id, p.monthly_income_cents AS own, p.household_id,
              (SELECT COALESCE(SUM(m.monthly_income_cents), 0) FROM profiles m
                WHERE m.household_id = p.household_id AND m.monthly_income_cents > 0) AS hh_total
       FROM profiles p WHERE p.id IN (${ph})`,
    )
    .bind(...userIds)
    .all<ProfileIncomeRow & { id: string }>();
  for (const r of results ?? []) {
    const cents = effectiveCents(r);
    if (cents !== null) out.set(r.id, cents);
  }
  return out;
}

/**
 * Overlay the resolved profile take-home onto a setup row, recomputing the
 * derived method_data VIEWS that depend on income. Pure — never writes; the
 * stored row keeps whatever income the user entered at setup time.
 *
 * All income-derived fields are recomputed unconditionally — every setup row
 * carries all method fields, and each method surface only reads its own fields.
 */
export function applyProfileTakeHome(
  setup: BudgetSetupRow,
  profileTakeHomeCents: number | null,
  /** Gross + pre-tax context, required only when the PYF target sits on the
   *  GROSS basis (`savings_target_basis === 'gross'`). Omitted → the target
   *  resolves on take-home exactly as it always has. Callers that can't cheaply
   *  resolve it (onboarding steps before a basis is chosen) may skip it. */
  basisCtx?: Pick<SavingsBasisContext, "basisIncomeCents" | "pretaxOwnCents"> | null,
): BudgetSetupRow {
  if (profileTakeHomeCents === null) {
    return { ...setup, incomeSource: setup.monthlyIncomeCents !== null ? "setup" : null };
  }
  const income = profileTakeHomeCents;
  const pyf = setup.payYourselfFirstData;

  // A percentage target is a share of the BASIS income (gross when the user
  // chose it), but available-to-spend is always measured against TAKE-HOME —
  // gross money can't be spent. On the gross basis the deferrals already cover
  // part of the target, so only the remainder leaves checking.
  const onGross = pyf.savings_target_basis === "gross" && !!basisCtx;
  const targetIncome = onGross ? basisCtx.basisIncomeCents : income;
  const pretaxOwn = onGross ? basisCtx.pretaxOwnCents : 0;
  const pyfTarget =
    payYourselfFirstTargetCents(targetIncome, pyf.savings_target_type, pyf.savings_target_value)
      ?? pyf.savings_target_cents;
  return {
    ...setup,
    monthlyIncomeCents: income,
    incomeSource: "profile",
    payYourselfFirstData: {
      ...pyf,
      savings_target_cents:     pyfTarget,
      available_to_spend_cents: availableToSpendCents(income, pyfTarget, pretaxOwn),
    },
    envelopeData: {
      ...setup.envelopeData,
      unfunded_income_cents: income - setup.envelopeData.funded_total_cents,
    },
  };
}
