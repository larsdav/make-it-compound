/**
 * Profile take-home overlay tests — lib/budget-methods/income.ts. The
 * declared (household-summed) profile take-home wins over the setup's stored
 * income at READ time, and the income-derived method_data views (PYF target/
 * available-to-spend, envelope unfunded) recompute against it. Contract:
 * specs/budget-methods.md §Invariants → Income resolution.
 */

import { applyProfileTakeHome } from "@/lib/budget-methods/income";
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
    payYourselfFirstData: { savings_target_type: "percentage", savings_target_value: 10, savings_target_cents: 50_000, available_to_spend_cents: 450_000 , savings_target_basis: "take_home" as const},
    envelopeData: { envelope_count: 3, funded_total_cents: 300_000, unfunded_income_cents: 200_000 },
    completedAt: "2026-06-01T00:00:00Z",
    createdAt: "2026-05-01T00:00:00Z",
    updatedAt: "2026-06-01T00:00:00Z",
    ...overrides,
  };
}

describe("applyProfileTakeHome", () => {
  it("keeps the stored income and marks incomeSource 'setup' when no profile take-home", () => {
    const out = applyProfileTakeHome(setupRow(), null);
    expect(out.monthlyIncomeCents).toBe(500_000);
    expect(out.incomeSource).toBe("setup");
  });

  it("marks incomeSource null when neither income is set", () => {
    const out = applyProfileTakeHome(setupRow({ monthlyIncomeCents: null }), null);
    expect(out.monthlyIncomeCents).toBeNull();
    expect(out.incomeSource).toBeNull();
  });

  it("overrides the stored income with the profile take-home", () => {
    const out = applyProfileTakeHome(setupRow(), 800_000);
    expect(out.monthlyIncomeCents).toBe(800_000);
    expect(out.incomeSource).toBe("profile");
  });

  it("fills a null stored income from the profile take-home", () => {
    const out = applyProfileTakeHome(setupRow({ monthlyIncomeCents: null }), 800_000);
    expect(out.monthlyIncomeCents).toBe(800_000);
    expect(out.incomeSource).toBe("profile");
  });

  it("recomputes percentage-based PYF derived values against the effective income", () => {
    const out = applyProfileTakeHome(setupRow(), 800_000);
    expect(out.payYourselfFirstData.savings_target_cents).toBe(80_000); // 10% of $8,000
    expect(out.payYourselfFirstData.available_to_spend_cents).toBe(720_000);
  });

  it("keeps a fixed PYF target but recomputes available-to-spend", () => {
    const out = applyProfileTakeHome(
      setupRow({
        payYourselfFirstData: { savings_target_type: "fixed_amount", savings_target_value: 75_000, savings_target_cents: 75_000, available_to_spend_cents: 425_000 , savings_target_basis: "take_home" as const},
      }),
      800_000,
    );
    expect(out.payYourselfFirstData.savings_target_cents).toBe(75_000);
    expect(out.payYourselfFirstData.available_to_spend_cents).toBe(725_000);
  });

  it("recomputes the envelope unfunded rollup (may go negative when over-allocated)", () => {
    expect(applyProfileTakeHome(setupRow(), 800_000).envelopeData.unfunded_income_cents).toBe(500_000);
    expect(applyProfileTakeHome(setupRow(), 250_000).envelopeData.unfunded_income_cents).toBe(-50_000);
  });

  it("never mutates the input row", () => {
    const row = setupRow();
    applyProfileTakeHome(row, 800_000);
    expect(row.monthlyIncomeCents).toBe(500_000);
    expect(row.payYourselfFirstData.savings_target_cents).toBe(50_000);
    expect(row.envelopeData.unfunded_income_cents).toBe(200_000);
  });
});
