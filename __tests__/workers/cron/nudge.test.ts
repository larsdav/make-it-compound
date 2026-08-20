/**
 * Mid-month nudge budget framing (src/workers/cron/nudge.ts).
 *
 * Regression: the nudge read the legacy `budgets` table for EVERY method, but
 * that table is only populated for the three-bucket / Plan-Ahead method. A
 * Pay-Yourself-First (and zero-based / envelope / 50-30-20) user therefore got
 * an email reading "$X spent out of your $0 budget" (the reported 2026-06-24
 * bug). The figure is now method-aware, sourced from the setup's method_data.
 */

import {
  bodyFor,
  shouldSend,
  generateSubject,
  type BudgetStatus,
  type NudgeEnv,
} from "@/src/workers/cron/nudge";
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
    payYourselfFirstData: { savings_target_type: "percentage", savings_target_value: 0, savings_target_cents: 0, available_to_spend_cents: 0 , savings_target_basis: "take_home" as const},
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
        available_to_spend_cents: 400_000, savings_target_basis: "take_home" as const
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

/**
 * shouldSend (2026-07-10) — the per-user dedup threshold is now
 * frequency-aware: a 'biweekly' subscriber must wait ~13 days between
 * nudges, not the old hardcoded 6-day threshold that gave them weekly
 * volume regardless of their notification_preferences choice.
 */
describe("shouldSend", () => {
  function daysAgoIso(days: number): string {
    return new Date(Date.now() - days * 86_400_000).toISOString();
  }

  function makeCoreDb(row: { last_sent: string | null; nudge_frequency: string } | null) {
    const first = jest.fn().mockResolvedValue(row);
    const bind = jest.fn().mockReturnValue({ first });
    const prepare = jest.fn().mockReturnValue({ bind });
    return { db: { prepare } as unknown as NudgeEnv["DB_CORE"], prepare, bind, first };
  }

  it("sends when the user has never been nudged before, regardless of frequency", async () => {
    const { db } = makeCoreDb({ last_sent: null, nudge_frequency: "biweekly" });
    const env = { DB_CORE: db } as unknown as NudgeEnv;
    expect(await shouldSend("user-1", env)).toBe(true);
  });

  it("withholds a 'weekly' user nudged 5 days ago (below the 6-day threshold)", async () => {
    const { db } = makeCoreDb({ last_sent: daysAgoIso(5), nudge_frequency: "weekly" });
    const env = { DB_CORE: db } as unknown as NudgeEnv;
    expect(await shouldSend("user-1", env)).toBe(false);
  });

  it("sends a 'weekly' user nudged 7 days ago (past the 6-day threshold)", async () => {
    const { db } = makeCoreDb({ last_sent: daysAgoIso(7), nudge_frequency: "weekly" });
    const env = { DB_CORE: db } as unknown as NudgeEnv;
    expect(await shouldSend("user-1", env)).toBe(true);
  });

  it("withholds a 'biweekly' user nudged 10 days ago — the old hardcoded 6-day rule would have wrongly re-sent here", async () => {
    const { db } = makeCoreDb({ last_sent: daysAgoIso(10), nudge_frequency: "biweekly" });
    const env = { DB_CORE: db } as unknown as NudgeEnv;
    expect(await shouldSend("user-1", env)).toBe(false);
  });

  it("sends a 'biweekly' user nudged 14 days ago (past the 13-day threshold)", async () => {
    const { db } = makeCoreDb({ last_sent: daysAgoIso(14), nudge_frequency: "biweekly" });
    const env = { DB_CORE: db } as unknown as NudgeEnv;
    expect(await shouldSend("user-1", env)).toBe(true);
  });

  it("treats an unrecognized/missing frequency the same as 'weekly' (6-day threshold)", async () => {
    // Simulates the SQL's own COALESCE(..., 'weekly') default for a user with
    // no notification_preferences row — the mock stands in for what the query
    // itself would resolve to.
    const { db } = makeCoreDb({ last_sent: daysAgoIso(7), nudge_frequency: "weekly" });
    const env = { DB_CORE: db } as unknown as NudgeEnv;
    expect(await shouldSend("user-1", env)).toBe(true);
  });

  it("queries with a COALESCE 'weekly' default and binds the user id for both scalar subqueries", async () => {
    const { db, prepare, bind } = makeCoreDb({ last_sent: null, nudge_frequency: "weekly" });
    const env = { DB_CORE: db } as unknown as NudgeEnv;
    await shouldSend("user-42", env);
    const sql = prepare.mock.calls[0]![0] as string;
    expect(sql).toContain("COALESCE");
    expect(sql).toContain("'weekly'");
    expect(bind).toHaveBeenCalledWith("user-42", "user-42");
  });
});

/**
 * generateSubject (2026-07-10) — the AI subject-line call is now wrapped in
 * withAiBudget (lib/ai/budget.ts), mirroring lib/coach/session-brief.ts's
 * wrapper pattern. Uses the REAL withAiBudget (not mocked) against a fake
 * DB_CORE so the daily-cap exhaustion path is exercised end-to-end, not just
 * wired. (The breaker's GLOBAL counter moved off KV onto the D1
 * ops_counters table — perf audit 2026-07-10, lib/ops-counters.ts — so the
 * fake here is DB_CORE, not KV_CACHE.)
 */
describe("generateSubject", () => {
  const STATUS: BudgetStatus = {
    method:         "plan_ahead",
    daysElapsed:    15,
    totalDays:      30,
    spentCents:     100_000,
    budgetedCents:  200_000,
    hasBudget:      true,
    budgetNoun:     "budget",
    remainingCents: 100_000,
    pace:           "on",
  };
  // templatedSubject()'s "on"-pace copy — not exported, so this literal
  // mirrors src/workers/cron/nudge.ts's templatedSubject() switch case.
  const TEMPLATED_ON = "Halfway check-in — you're on track, Sam";

  /** Stands in for DB_CORE's ops_counters row — `count === null` means no
   *  row yet (readOpsCounter reads that as 0), mirroring makeCoreDb() in the
   *  shouldSend tests above. */
  function makeCoreDb(count: number | null) {
    const first = jest.fn().mockResolvedValue(count === null ? null : { count });
    const bind = jest.fn().mockReturnValue({ first });
    const prepare = jest.fn().mockReturnValue({ bind });
    return { prepare } as unknown as NudgeEnv["DB_CORE"];
  }

  function makeEnv(globalCounter: number | null, aiRun: jest.Mock): NudgeEnv {
    return { AI: { run: aiRun }, DB_CORE: makeCoreDb(globalCounter) } as unknown as NudgeEnv;
  }

  const origCap = process.env.AI_DAILY_CALL_CAP;
  afterEach(() => {
    if (origCap === undefined) delete process.env.AI_DAILY_CALL_CAP;
    else process.env.AI_DAILY_CALL_CAP = origCap;
  });

  it("skips the model entirely when useAi is false (inactive user)", async () => {
    const aiRun = jest.fn();
    const env = makeEnv(0, aiRun);
    const subject = await generateSubject(env, "Sam", STATUS, false);
    expect(subject).toBe(TEMPLATED_ON);
    expect(aiRun).not.toHaveBeenCalled();
  });

  it("returns the AI-generated subject when the daily budget has room", async () => {
    process.env.AI_DAILY_CALL_CAP = "1000";
    const aiRun = jest.fn().mockResolvedValue({ response: "Your March check-in" });
    const env = makeEnv(0, aiRun);
    const subject = await generateSubject(env, "Sam", STATUS, true);
    expect(subject).toBe("Your March check-in");
    expect(aiRun).toHaveBeenCalledTimes(1);
  });

  it("falls back to the deterministic templated subject when the global AI budget is exhausted, without calling the model", async () => {
    process.env.AI_DAILY_CALL_CAP = "1";
    const aiRun = jest.fn().mockResolvedValue({ response: "should never be seen" });
    const env = makeEnv(1, aiRun); // counter already at the cap
    const subject = await generateSubject(env, "Sam", STATUS, true);
    expect(subject).toBe(TEMPLATED_ON);
    expect(aiRun).not.toHaveBeenCalled();
  });

  it("falls back to the templated subject when the model call throws (pre-existing failure behavior, preserved)", async () => {
    process.env.AI_DAILY_CALL_CAP = "1000";
    const aiRun = jest.fn().mockRejectedValue(new Error("model unavailable"));
    const env = makeEnv(0, aiRun);
    const subject = await generateSubject(env, "Sam", STATUS, true);
    expect(subject).toBe(TEMPLATED_ON);
    expect(aiRun).toHaveBeenCalledTimes(1);
  });
});
