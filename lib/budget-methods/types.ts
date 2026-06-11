/**
 * Budget methods — shared type vocabulary (Sprint 1: Plan Ahead).
 *
 * Budget methods are first-class: every budget-related feature reads
 * `budget_setup.budget_method` and branches. Never assume Plan Ahead.
 * Method-specific fields live in the `method_data` JSON column on
 * budget_setup; queryable shared concepts (sinking funds, fixed bills)
 * have their own tables.
 */

import { z } from "zod";

export const BUDGET_METHODS = ["plan_ahead", "zero_based", "fifty_thirty_twenty", "custom"] as const;
export type BudgetMethod = (typeof BUDGET_METHODS)[number];

/** Methods a user can actually be onboarded onto today. 50/30/20 and custom
 *  exist in the vocabulary (CHECK constraints, picker "coming soon" cards)
 *  but have no setup flow yet. */
export const IMPLEMENTED_METHODS = ["plan_ahead", "zero_based"] as const satisfies readonly BudgetMethod[];

/** Methodology-neutral display copy shared by the consumer picker and the
 *  coach settings cards. Plain language only — no trademarked method names. */
export const BUDGET_METHOD_INFO: Record<BudgetMethod, {
  name: string;
  description: string;
  goodFor: string;
}> = {
  plan_ahead: {
    name:        "Three buckets",
    description: "Split your income into fixed bills, day-to-day spending, and savings set aside for big expenses.",
    goodFor:     "Good for people who want structure without tracking every dollar.",
  },
  zero_based: {
    name:        "Zero-based",
    description: "Give every dollar of income a job — assign it all to categories until nothing is left over.",
    goodFor:     "Good for hands-on budgeters who want full control of every dollar.",
  },
  fifty_thirty_twenty: {
    name:        "50/30/20",
    description: "Split income into needs, wants, and savings at a fixed ratio.",
    goodFor:     "Good for a simple rule of thumb with minimal upkeep.",
  },
  custom: {
    name:        "Custom",
    description: "Your own framework, built with your coach.",
    goodFor:     "Good for coaches with their own methodology.",
  },
};

/** Onboarding-flow route per implemented method. */
export const METHOD_ONBOARDING_PATH: Record<(typeof IMPLEMENTED_METHODS)[number], string> = {
  plan_ahead: "/app/onboarding/plan-ahead",
  zero_based: "/app/onboarding/zero-based",
};

export interface PlanAheadMethodData {
  daytoday_budget_cents: number;
  fixed_total_cents: number;
  sinking_total_cents: number;
}

/** Summary stats for the zero-based method — the categories themselves live
 *  in zero_based_categories; this JSON is just fast-lookup rollup data. */
export interface ZeroBasedMethodData {
  category_count: number;
  income_assigned_cents: number;
}

export const zeroBasedMethodDataSchema = z.object({
  category_count:        z.number().int().nonnegative().default(0),
  income_assigned_cents: z.number().int().nonnegative().default(0),
});

/** Tolerant parser for the stored method_data JSON — missing fields default
 *  to 0 so a partially-completed setup (e.g. bills saved, day-to-day not yet)
 *  reads cleanly. */
export const planAheadMethodDataSchema = z.object({
  daytoday_budget_cents: z.number().int().nonnegative().default(0),
  fixed_total_cents:     z.number().int().nonnegative().default(0),
  sinking_total_cents:   z.number().int().nonnegative().default(0),
});

export type BudgetSetupStatus =
  | "not_started"
  | "in_progress"
  | "on_track"
  | "over_budget"
  | "needs_attention";

export const BUDGET_SETUP_STATUSES = [
  "not_started",
  "in_progress",
  "on_track",
  "over_budget",
  "needs_attention",
] as const satisfies readonly BudgetSetupStatus[];
