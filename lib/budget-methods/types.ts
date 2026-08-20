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

/** Which income a savings target is a share of. Declared HERE, in the leaf
 *  vocabulary module, rather than alongside the resolver in
 *  [[lib/budget-methods/savings-basis]] — that module reads profiles and would
 *  otherwise close an import cycle back into this one. The behaviour lives
 *  there; only the vocabulary lives here. */
export const SAVINGS_BASES = ["take_home", "gross"] as const;
export type SavingsBasis = (typeof SAVINGS_BASES)[number];

export const BUDGET_METHODS =["plan_ahead", "zero_based", "fifty_thirty_twenty", "custom", "pay_yourself_first", "envelope"] as const;
export type BudgetMethod = (typeof BUDGET_METHODS)[number];

/** Methods a user can actually be onboarded onto today. All six are
 *  implemented as of Sprint 7 (envelope); custom additionally requires the
 *  client's coach to have an ACTIVE custom template (gated in availability +
 *  the /app/onboarding/custom page), not just the KV flag. */
export const IMPLEMENTED_METHODS = ["plan_ahead", "zero_based", "fifty_thirty_twenty", "custom", "pay_yourself_first", "envelope"] as const satisfies readonly BudgetMethod[];

/** Picker DISPLAY order — method complexity low → high so a new budgeter can
 *  self-select instead of defaulting to whichever card renders first.
 *  BUDGET_METHODS itself stays append-only (analytics enums + DB checks key
 *  off it); only the picker surfaces use this ordering. */
export const METHOD_PICKER_ORDER = [
  "pay_yourself_first",
  "fifty_thirty_twenty",
  "plan_ahead",
  "envelope",
  "zero_based",
  "custom",
] as const satisfies readonly BudgetMethod[];

/** Methodology-neutral display copy shared by the consumer picker and the
 *  coach settings cards. Plain language only — no trademarked method names. */
export const BUDGET_METHOD_INFO: Record<BudgetMethod, {
  name: string;
  description: string;
  goodFor: string;
}> = {
  plan_ahead: {
    name:        "Three Buckets",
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
  pay_yourself_first: {
    name:        "Pay Yourself First",
    description: "Save a set amount every payday, then spend the rest freely. No categories, no tracking — just one number.",
    goodFor:     "Good for people who find detailed budgeting overwhelming, or anyone starting their budgeting journey.",
  },
  envelope: {
    name:        "Envelopes",
    description: "Fund named envelopes each month and spend them down. Whatever is left — or overspent — carries into next month.",
    goodFor:     "Good for people who want strict spending limits with a running balance per envelope.",
  },
};

/** Onboarding-flow route per implemented method. */
export const METHOD_ONBOARDING_PATH: Record<(typeof IMPLEMENTED_METHODS)[number], string> = {
  plan_ahead:          "/app/onboarding/three-buckets",
  zero_based:          "/app/onboarding/zero-based",
  fifty_thirty_twenty: "/app/onboarding/fifty-thirty-twenty",
  custom:              "/app/onboarding/custom",
  pay_yourself_first:  "/app/onboarding/pay-yourself-first",
  envelope:            "/app/onboarding/envelope",
};

/**
 * URL slug (the `[method]` dynamic segment) → budget method, for the
 * /app/onboarding/[method]/restore-offer interstitial. The change route builds
 * that URL as `${METHOD_ONBOARDING_PATH[method]}/restore-offer`, so the slug is
 * the LAST path segment of the onboarding path (plan_ahead → "three-buckets",
 * envelope → "envelope"). DERIVED here so it can never drift from the URLs that
 * are actually generated — a hand-kept copy already shipped two 404s
 * (envelope missing, plan_ahead keyed as "plan-ahead"). Guarded by
 * __tests__/lib/budget-methods/onboarding-slug.test.ts.
 */
export const ONBOARDING_SLUG_TO_METHOD: Record<string, (typeof IMPLEMENTED_METHODS)[number]> =
  Object.fromEntries(
    IMPLEMENTED_METHODS.map((m) => [METHOD_ONBOARDING_PATH[m].split("/").pop()!, m]),
  );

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

export const FIFTY_THIRTY_TWENTY_BUCKETS = ["needs", "wants", "savings"] as const;
export type FiftyThirtyTwentyBucket = (typeof FIFTY_THIRTY_TWENTY_BUCKETS)[number];

/** 50/30/20 view of method_data: the three target percentages, stored as
 *  INTEGERS summing to exactly 100 (CLAUDE.md rule — no float arithmetic at
 *  the API boundary). Dollar targets are DERIVED from monthly_income_cents at
 *  read time, never cached in the database, so an income change recomputes
 *  them automatically. */
export interface FiftyThirtyTwentyMethodData {
  needs_target_pct: number;
  wants_target_pct: number;
  savings_target_pct: number;
}

export const fiftyThirtyTwentyMethodDataSchema = z.object({
  needs_target_pct:   z.number().int().min(0).max(100).default(50),
  wants_target_pct:   z.number().int().min(0).max(100).default(30),
  savings_target_pct: z.number().int().min(0).max(100).default(20),
});

/** Per-bucket dollar target derived from income × stored percentage.
 *  Null income → null targets (UI shows percentages only). */
export function fiftyThirtyTwentyTargetCents(
  monthlyIncomeCents: number | null,
  pct: number,
): number | null {
  if (monthlyIncomeCents === null) return null;
  return Math.round((monthlyIncomeCents * pct) / 100);
}

// ── Pay Yourself First (Sprint 6) ───────────────────────────────────────────

export const PYF_TARGET_TYPES = ["fixed_amount", "percentage"] as const;
export type PayYourselfFirstTargetType = (typeof PYF_TARGET_TYPES)[number];

/** PYF view of method_data. `savings_target_value` is cents when
 *  fixed_amount, an integer percentage (1–95) when percentage.
 *  `savings_target_cents` + `available_to_spend_cents` are DERIVED from
 *  monthly_income_cents and the target — stored for fast roster reads but
 *  RECOMPUTED on every save (never trust a stale derived value).
 *  Available-to-spend is always income − savings_target_cents — never
 *  subtract bills/fixed expenses from it; that would change the method's
 *  character. */
export interface PayYourselfFirstMethodData {
  savings_target_type: PayYourselfFirstTargetType;
  savings_target_value: number;
  savings_target_cents: number;
  available_to_spend_cents: number;
  /** Which income the percentage is a share of. `take_home` (the default, and
   *  what every pre-2026-08-20 setup means) keeps pre-tax 401(k)/HSA OUT of
   *  both the target and its progress — that money isn't in take-home, so
   *  counting it would mix bases. `gross` puts the target on declared gross pay
   *  and lets the employee's own deferrals count toward it; available-to-spend
   *  then subtracts only the remainder that must leave checking. Employer match
   *  is excluded from both sides. See [[lib/budget-methods/savings-basis]]. */
  savings_target_basis: SavingsBasis;
}

export const payYourselfFirstMethodDataSchema = z.object({
  savings_target_type:      z.enum(PYF_TARGET_TYPES).default("percentage"),
  savings_target_value:     z.number().int().nonnegative().default(0),
  savings_target_cents:     z.number().int().nonnegative().default(0),
  available_to_spend_cents: z.number().int().default(0),
  // Defaulting to take_home is load-bearing: an existing row has no basis key,
  // and any other default would silently restate every current user's target.
  savings_target_basis:     z.enum(SAVINGS_BASES).default("take_home"),
});

/** Savings target in cents from income + target. A percentage target on a
 *  very low income is floored at $1 (never rounds to $0); null income →
 *  null (percentage can't be resolved yet). Fixed targets pass through. */
export function payYourselfFirstTargetCents(
  monthlyIncomeCents: number | null,
  targetType: PayYourselfFirstTargetType,
  targetValue: number,
): number | null {
  if (targetType === "fixed_amount") return targetValue;
  if (monthlyIncomeCents === null) return null;
  return Math.max(100, Math.round((monthlyIncomeCents * targetValue) / 100));
}

// ── Envelope (Sprint 7) ─────────────────────────────────────────────────────

/** Summary stats for the envelope method — the envelopes themselves live in
 *  envelope_buckets and the monthly carry snapshots in envelope_ledger; this
 *  JSON is just fast-lookup rollup data, RECOMPUTED on every save (PYF rule —
 *  never trust a stale derived value). `unfunded_income_cents` =
 *  monthly_income_cents − funded_total_cents (may be negative when
 *  over-allocated). */
export interface EnvelopeMethodData {
  envelope_count: number;
  funded_total_cents: number;
  unfunded_income_cents: number;
}

export const envelopeMethodDataSchema = z.object({
  envelope_count:        z.number().int().nonnegative().default(0),
  funded_total_cents:    z.number().int().nonnegative().default(0),
  unfunded_income_cents: z.number().int().default(0),
});

// ── Custom method (Sprint 4) ────────────────────────────────────────────────

export const CUSTOM_TARGET_TYPES = ["fixed_amount", "percentage", "untargeted"] as const;
export type CustomTargetType = (typeof CUSTOM_TARGET_TYPES)[number];

/** Design-system color ramps a coach can pick for a custom bucket. Keys map
 *  to Tailwind families in the UI components (never hardcoded hex). */
export const CUSTOM_COLOR_RAMPS = ["teal", "amber", "coral", "purple", "pink", "blue", "green", "gray"] as const;
export type CustomColorRamp = (typeof CUSTOM_COLOR_RAMPS)[number];

/** Custom view of method_data: a pointer to the coach template the client's
 *  snapshot came from plus a fast-lookup bucket count. The bucket structure
 *  itself lives in custom_method_client_setup.template_snapshot. */
export interface CustomMethodData {
  template_id: string | null;
  bucket_count: number;
}

export const customMethodDataSchema = z.object({
  template_id:  z.string().nullable().default(null),
  bucket_count: z.number().int().nonnegative().default(0),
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
