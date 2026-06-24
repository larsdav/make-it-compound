/**
 * Mid-month nudge budget framing (src/workers/cron/nudge.ts).
 *
 * Regression: the nudge read the legacy `budgets` table for EVERY method, but
 * that table is only populated for the three-bucket / Plan-Ahead method. A
 * Pay-Yourself-First (and zero-based / envelope / 50-30-20) user therefore got
 * an email reading "$X spent out of your $0 budget" (the reported 2026-06-24
 * bug). The figure is now method-aware, sourced from the setup's method_data.
 */

import { bodyFor, type BudgetStatus } from "@/src/workers/cron/nudge";
import { methodBudget } from "@/lib/budget-methods/headline-budget";
import type { BudgetSetupRow } from "@/lib/budget-methods/setup";

function setupRow(overrides: Partial<BudgetSetupRow> = {}): BudgetSetupRow {
  return {
    id: "00000000-0000-0000-0000-000000000001",
    userId: "00000000-0000-0000-0000-000000000002",
    budgetMethod: "plan_ahead",
    setupVersion: 1,
    monthlyIncomeCents: 500_000,
    incomeSource: "setup",
    methodData: { daytoday_budget_cents: 100_000, fixed_total_cents: 200_000, sinking_total_cents: 50_000 },
    zeroBasedData: { category_count: 0, income_assigned_cents: 0 },
    fiftyThirtyTwentyData: { needs_target_pct: 50, wants_target_pct: 30, savings_target_pct: 20 },
    customData: { template_id: null, bucket_count: 0 },
    payYourselfFirstData: { savings_target_type: "percentage", savings_target_value: 0, savings_target_cents: 0, available_to_spend_cents: 0 },
    envelopeData: { envelope_count: 0, funded_total_cents: 0, unfunded_income_cents: 0 },
    completedAt: "2026-06-10T00:00:00.000Z",
    createdAt: "2026-06-08T00:00:00.000Z",
    updatedAt: "2026-06-10T00:00:00.000Z",
    ...overrides,
  };
}

function status(overrides: Partial<BudgetStatus> = {}): BudgetStatus {
  return {
    method: "pay_yourself_first",
    daysElapsed: 24,
    totalDays: 30,
    spentCents: 600_300,
    budgetedCents: 800_000,
    hasBudget: true,
    budgetNoun: "available to spend",
    remainingCents: 199_700,
    pace: "on",
    ...overrides,
  };
}

describe("methodBudget", () => {
  it("PYF uses available-to-spend, not the empty legacy budgets table", () => {
    const mb = methodBudget(setupRow({
      budgetMethod: "pay_yourself_first",
      payYourselfFirstData: {
        savings_target_type: "percentage",
        savings_target_value: 20,
        savings_target_cents: 100_000,
        available_to_spend_cents: 400_000,
      },
    }));
    expect(mb.known).toBe(true);
    expect(mb.budgetedCents).toBe(400_000);
    expect(mb.noun).toBe("available to spend");
  });

  it("envelope uses the funded total", () => {
    const mb = methodBudget(setupRow({
      budgetMethod: "envelope",
      envelopeData: { envelope_count: 3, funded_total_cents: 90_000, unfunded_income_cents: 410_000 },
    }));
    expect(mb).toMatchObject({ known: true, budgetedCents: 90_000 });
  });

  it("zero-based uses the income assigned to categories", () => {
    const mb = methodBudget(setupRow({
      budgetMethod: "zero_based",
      zeroBasedData: { category_count: 8, income_assigned_cents: 500_000 },
    }));
    expect(mb).toMatchObject({ known: true, budgetedCents: 500_000 });
  });

  it("50/30/20 budgets against the spendable (needs + wants) share of income", () => {
    const mb = methodBudget(setupRow({
      budgetMethod: "fifty_thirty_twenty",
      monthlyIncomeCents: 500_000,
      fiftyThirtyTwentyData: { needs_target_pct: 50, wants_target_pct: 30, savings_target_pct: 20 },
    }));
    expect(mb).toMatchObject({ known: true, budgetedCents: 400_000 });
  });

  it("plan ahead sums fixed + day-to-day + sinking", () => {
    const mb = methodBudget(setupRow({ budgetMethod: "plan_ahead" }));
    expect(mb.budgetedCents).toBe(350_000);
  });

  it("an incomplete setup has no headline figure", () => {
    expect(methodBudget(setupRow({ completedAt: null })).known).toBe(false);
    expect(methodBudget(null).known).toBe(false);
  });

  it("custom falls back to a spend-only check-in (no misleading figure)", () => {
    expect(methodBudget(setupRow({ budgetMethod: "custom" })).known).toBe(false);
  });
});

describe("bodyFor", () => {
  it("names the PYF figure as 'available to spend', never a $0 budget", () => {
    const body = bodyFor(status({ pace: "on", budgetedCents: 800_000, budgetNoun: "available to spend" }));
    expect(body).toContain("available to spend");
    expect(body).not.toContain("$0");
    expect(body).not.toMatch(/\$0 budget/);
  });

  it("uses the spend-only copy when there is no headline figure", () => {
    const body = bodyFor(status({ hasBudget: false, budgetedCents: 0 }));
    expect(body).toContain("spent so far");
    expect(body).not.toContain("$0");
  });
});
