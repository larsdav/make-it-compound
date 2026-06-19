/**
 * Shared SQL helper for the onboarding survey (3 questions).
 *
 * Backs BOTH the web Server Action (saveOnboardingAnswers) and the mobile REST
 * mirror (POST /api/onboarding/answers), so the two clients write identical
 * rows. Validation stays in the caller (onboardingAnswersSchema).
 *
 * Stored in `onboarding_answers` (UPSERT on user_id) so the First-Insight
 * engine and weekly Budget Health Score can read the user's stated goals. The
 * income figure is also mirrored onto `profiles.monthly_income_cents` so
 * existing income-aware code (analytics, debt payoff, budget-method income
 * resolution) keeps working without a join.
 */

import type { D1Queryable } from "@/lib/db/server-session";
import type { OnboardingAnswers } from "@/schemas/domain/lifecycle";

/** Upsert the survey answers and mirror the income onto profiles. */
export async function dbSaveOnboardingAnswers(
  db: D1Queryable,
  userId: string,
  answers: OnboardingAnswers,
): Promise<void> {
  const { monthlyTakeHome, biggestStress, emergencyFundStatus } = answers;

  await db
    .prepare(
      `INSERT INTO onboarding_answers
         (id, user_id, monthly_take_home, biggest_stress, emergency_fund_status)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(user_id) DO UPDATE SET
         monthly_take_home     = excluded.monthly_take_home,
         biggest_stress        = excluded.biggest_stress,
         emergency_fund_status = excluded.emergency_fund_status`,
    )
    .bind(crypto.randomUUID(), userId, monthlyTakeHome, biggestStress, emergencyFundStatus)
    .run();

  // Mirror the income figure onto profiles so existing income-aware code
  // (analytics, debt payoff, etc.) keeps working without a join.
  await db
    .prepare(
      `UPDATE profiles SET monthly_income_cents = ?,
         updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = ?`,
    )
    .bind(monthlyTakeHome, userId)
    .run();
}
