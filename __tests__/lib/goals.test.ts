/**
 * Tests for goal progress math — focus is on the balance-delta logic used
 * for account-linked goals, which is what makes transfers into a savings
 * account auto-update the goal without writing a manual contribution.
 */

import { resolveGoalCurrentCents, projectGoal } from "@/lib/goals";

describe("resolveGoalCurrentCents", () => {
  it("returns the manual current_amount_cents when no account is linked", () => {
    const result = resolveGoalCurrentCents({
      accountId:            null,
      startingBalanceCents: null,
      accountBalanceCents:  null,
      currentAmountCents:   12_345,
    });
    expect(result).toBe(12_345);
  });

  it("returns balance delta when account is linked and balance is known", () => {
    // User had $2,000 when the goal was created, now has $3,500 — they've
    // saved $1,500 toward the goal regardless of how the money got there.
    const result = resolveGoalCurrentCents({
      accountId:            "acct-1",
      startingBalanceCents: 200_000,
      accountBalanceCents:  350_000,
      currentAmountCents:   0,
    });
    expect(result).toBe(150_000);
  });

  it("floors progress at 0 when the account dropped below the starting balance", () => {
    // If the user spent out of the linked account, progress should NOT go
    // negative on the card — clamp at zero so the UI stays sensible.
    const result = resolveGoalCurrentCents({
      accountId:            "acct-1",
      startingBalanceCents: 200_000,
      accountBalanceCents:  100_000,
      currentAmountCents:   0,
    });
    expect(result).toBe(0);
  });

  it("falls back to current_amount_cents when account_id is set but balance is unknown", () => {
    // Account row missing or balance not yet cached — don't crash, fall back
    // to the denormalized contribution sum so the card still shows progress.
    const result = resolveGoalCurrentCents({
      accountId:            "acct-1",
      startingBalanceCents: 200_000,
      accountBalanceCents:  null,
      currentAmountCents:   42_000,
    });
    expect(result).toBe(42_000);
  });

  it("treats null starting_balance as 0 (legacy goals pre-migration)", () => {
    // Goals created before migration 0024 don't have a snapshot; treating
    // the start as 0 means the entire balance counts as progress, which is
    // intentional — old goals retain whatever progress they had.
    const result = resolveGoalCurrentCents({
      accountId:            "acct-1",
      startingBalanceCents: null,
      accountBalanceCents:  50_000,
      currentAmountCents:   99_999,
    });
    expect(result).toBe(50_000);
  });
});

describe("projectGoal with balance-delta inputs", () => {
  it("marks a goal on track when recent pace meets the schedule", () => {
    // Goal: $10,000 by 12 months out, currently at $4,000, putting away $500/mo.
    // 12 months × $500 = $6,000, plus the $4,000 already there = $10,000. On track.
    const projection = projectGoal({
      targetCents:        1_000_000,
      currentCents:         400_000,
      targetDate:         new Date(Date.now() + 365 * 86_400_000).toISOString().slice(0, 10),
      recentMonthlyCents:    50_000,
    });
    expect(projection.onTrack).toBe(true);
    expect(projection.requiredMonthly).toBeGreaterThan(0);
  });

  it("marks a completed goal on track with zero required", () => {
    const projection = projectGoal({
      targetCents:        100_000,
      currentCents:       100_000,
      targetDate:         null,
      recentMonthlyCents:      0,
    });
    expect(projection.onTrack).toBe(true);
    expect(projection.requiredMonthly).toBe(0);
  });
});
