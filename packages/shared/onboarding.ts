/**
 * Onboarding survey constants (mirrors schemas/domain/lifecycle.ts).
 *
 * Canonical source is the zod `onboardingAnswersSchema` in
 * schemas/domain/lifecycle.ts on the server. The web app doesn't import this
 * package (wire types flow the other direction), so these literals are kept in
 * sync by hand — they change rarely. Labels match the web wizard
 * (app/(app)/app/onboarding/OnboardingWizard.tsx) verbatim.
 *
 * Posted to POST /api/onboarding/answers alongside the profile PATCH.
 */

export const BIGGEST_STRESS_VALUES = [
  "not_enough_month",
  "credit_card_debt",
  "no_emergency_fund",
  "partner_conflict",
  "just_curious",
] as const;
export type BiggestStress = (typeof BIGGEST_STRESS_VALUES)[number];

export const EMERGENCY_FUND_VALUES = [
  "none",
  "some",
  "one_to_three",
  "three_plus",
] as const;
export type EmergencyFundStatus = (typeof EMERGENCY_FUND_VALUES)[number];

/** Ordered [value, label] pairs for the survey pickers. */
export const BIGGEST_STRESS_OPTIONS: readonly (readonly [BiggestStress, string])[] = [
  ["not_enough_month", "Running out of money before month-end"],
  ["credit_card_debt", "Credit card or loan debt"],
  ["no_emergency_fund", "No emergency fund"],
  ["partner_conflict", "Money disagreements with my partner"],
  ["just_curious", "Just here to explore"],
];

export const EMERGENCY_FUND_OPTIONS: readonly (readonly [EmergencyFundStatus, string])[] = [
  ["none", "No emergency fund yet"],
  ["some", "Less than 1 month of expenses"],
  ["one_to_three", "1–3 months covered"],
  ["three_plus", "3+ months (fully funded)"],
];

/** POST /api/onboarding/answers body — survey questions + income mirror. */
export interface OnboardingAnswersBody {
  monthlyTakeHome:     number;
  biggestStress:       BiggestStress;
  emergencyFundStatus: EmergencyFundStatus;
}
