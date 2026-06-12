/**
 * Domain schemas for user-lifecycle features.
 *
 *   • Onboarding step persistence
 *   • Soft-delete with 7-day grace period
 *   • Data export requests
 */

import { z } from "zod";
import { uuid, isoTimestamp, email } from "@/schemas/primitives";

// ── Onboarding ────────────────────────────────────────────────────────────────

/** Max step index — must match the wizard's step count. The wizard's last
 *  step (Accounts) hands off directly into budget-method setup; the old
 *  standalone "Done" celebration step was removed 2026-06-12 (the method
 *  flows' summary screens are now the completion moment). Stored steps from
 *  the 4-step era are clamped on resume by the onboarding page. */
export const ONBOARDING_TOTAL_STEPS = 3; // Welcome, Profile, Accounts

export const onboardingStepSchema = z
  .number()
  .int()
  .min(0)
  .max(ONBOARDING_TOTAL_STEPS - 1);

export const setOnboardingStepSchema = z.object({
  step: onboardingStepSchema,
});

export const completeOnboardingSchema = z.object({});

// ── Onboarding survey (3 questions) ──────────────────────────────────────────

export const STRESS_VALUES = [
  "not_enough_month",
  "credit_card_debt",
  "no_emergency_fund",
  "partner_conflict",
  "just_curious",
] as const;

export const EMERGENCY_FUND_VALUES = [
  "none",
  "some",
  "one_to_three",
  "three_plus",
] as const;

export const onboardingAnswersSchema = z.object({
  monthlyTakeHome:     z.number().int().min(0).max(1_000_000_00),
  biggestStress:       z.enum(STRESS_VALUES),
  emergencyFundStatus: z.enum(EMERGENCY_FUND_VALUES),
});

export type OnboardingAnswers = z.infer<typeof onboardingAnswersSchema>;
export type BiggestStress     = z.infer<typeof onboardingAnswersSchema>["biggestStress"];
export type EmergencyFund     = z.infer<typeof onboardingAnswersSchema>["emergencyFundStatus"];

// ── Soft delete ───────────────────────────────────────────────────────────────

/** How long after the user requests deletion before the row is hard-deleted. */
export const DELETION_GRACE_PERIOD_DAYS = 7;
export const DELETION_GRACE_PERIOD_MS   = DELETION_GRACE_PERIOD_DAYS * 24 * 60 * 60 * 1000;

export const scheduleDeletionSchema = z.object({
  confirm: z.literal("delete my account"),
});

export const cancelDeletionSchema = z.object({});

// ── Data exports ──────────────────────────────────────────────────────────────

export const dataExportFormatSchema = z.enum(["json", "csv"]);
export const dataExportStatusSchema = z.enum([
  "pending", "processing", "completed", "failed", "dead_letter",
]);

export const requestDataExportSchema = z.object({
  format: dataExportFormatSchema,
});

export type RequestDataExportInput = z.infer<typeof requestDataExportSchema>;

export const dataExportSchema = z.object({
  id:              uuid,
  user_id:         uuid,
  format:          dataExportFormatSchema,
  status:          dataExportStatusSchema,
  requested_at:    isoTimestamp,
  started_at:      isoTimestamp.nullable(),
  completed_at:    isoTimestamp.nullable(),
  attempts:        z.number().int().min(0),
  last_error:      z.string().nullable(),
  row_counts:      z.unknown().nullable(),
  recipient_email: email.nullable(),
  file_url:        z.string().nullable(),
  file_size_bytes: z.number().int().nullable(),
});

export type DataExportRecord = z.infer<typeof dataExportSchema>;
