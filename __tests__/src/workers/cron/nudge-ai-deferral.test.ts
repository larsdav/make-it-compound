/**
 * Producer/consumer split for the mid-month nudge AI subject (2026-07-16
 * Workers-AI cost fix).
 *
 * BEFORE: `nudgeOneUser` called `generateSubject` (a real `env.AI.run` call)
 * BEFORE enqueueing to EMAIL_QUEUE. `sendQueuedEmail` in queue-consumer.ts
 * only later runs the dev-outbound suppression, Resend plan-limit stop,
 * bounce/complaint suppression, and per-recipient daily cap — any of which
 * can still drop the send. A recipient caught by one of those gates
 * therefore cost a discarded model call every week.
 *
 * AFTER: `nudgeOneUser` enqueues the cheap INPUTS generateSubject needs
 * (firstName, status, aiOk) instead of a pre-generated subject. The actual
 * model call happens in queue-consumer.ts's `mid_month_nudge` render case,
 * AFTER the gates above — mirroring the pre-existing `reengage` flow, whose
 * producer (stale-items.ts) never touches env.AI at all.
 *
 * This file pins the PRODUCER side: nudgeOneUser must never call env.AI, and
 * must enqueue the new inputs-only shape. The render-time generation (both
 * the new shape and legacy-shape compatibility) is pinned in
 * __tests__/src/workers/queue-consumer-render-ai-deferral.test.ts.
 *
 * generateSubject/bodyFor/shouldSend's own unit tests (unchanged by this fix)
 * live in __tests__/workers/cron/nudge.test.ts — not duplicated here.
 */

import { nudgeOneUser, type NudgeEnv } from "@/src/workers/cron/nudge";
import { mockD1Database, mockKVNamespace, mockQueue, mockAI, type MockD1 } from "../../../../__mocks__/cfEnvMock";

// dbGetBudgetSetup / getCashflowExcludedCategoryIdsForUsers / isAiOptedOut are
// stubbed so this test controls the budget-status inputs directly instead of
// fabricating raw D1 row shapes for three unrelated modules — the DB_CORE
// mock below only needs to answer nudge.ts's OWN three sequential queries
// (shouldSend, the profile lookup, isRecentlyActive).
jest.mock("@/lib/budget-methods/setup", () => ({
  dbGetBudgetSetup: jest.fn(),
}));
jest.mock("@/lib/ai/opt-out", () => ({
  isAiOptedOut: jest.fn(),
}));
jest.mock("@/lib/categories/system", () => {
  const actual = jest.requireActual("@/lib/categories/system");
  return {
    ...actual,
    getCashflowExcludedCategoryIdsForUsers: jest.fn().mockResolvedValue([]),
  };
});

import { dbGetBudgetSetup } from "@/lib/budget-methods/setup";
import { isAiOptedOut } from "@/lib/ai/opt-out";

const mockedDbGetBudgetSetup = dbGetBudgetSetup as jest.MockedFunction<typeof dbGetBudgetSetup>;
const mockedIsAiOptedOut = isAiOptedOut as jest.MockedFunction<typeof isAiOptedOut>;

function setupRow() {
  return {
    id: "00000000-0000-0000-0000-000000000001",
    userId: "user-1",
    budgetMethod: "plan_ahead" as const,
    setupVersion: 1,
    monthlyIncomeCents: 500_000,
    incomeSource: "setup" as const,
    methodData: { daytoday_budget_cents: 100_000, fixed_total_cents: 200_000, sinking_total_cents: 50_000 },
    zeroBasedData: { category_count: 0, income_assigned_cents: 0 },
    fiftyThirtyTwentyData: { needs_target_pct: 50, wants_target_pct: 30, savings_target_pct: 20 },
    customData: { template_id: null, bucket_count: 0 },
    payYourselfFirstData: { savings_target_type: "percentage" as const, savings_target_value: 0, savings_target_cents: 0, available_to_spend_cents: 0 , savings_target_basis: "take_home" as const},
    envelopeData: { envelope_count: 0, funded_total_cents: 0, unfunded_income_cents: 0 },
    completedAt: "2026-06-10T00:00:00.000Z",
    createdAt: "2026-06-08T00:00:00.000Z",
    updatedAt: "2026-06-10T00:00:00.000Z",
  };
}

/** Builds a NudgeEnv whose DB_CORE answers, in order, the three sequential
 *  `.first()` calls nudgeOneUser's own code makes directly: shouldSend's
 *  dedup lookup, the profile lookup, and isRecentlyActive's session lookup.
 *  Returns the raw mock alongside the typed env so tests can assert on
 *  `_stmt` without fighting the NudgeEnv["DB_CORE"] cast. */
function buildEnv(opts: { active: boolean }): { env: NudgeEnv; dbCore: MockD1 } {
  const dbCore = mockD1Database();
  dbCore._stmt.first
    .mockResolvedValueOnce(null) // shouldSend: never nudged before → send
    .mockResolvedValueOnce({ full_name: "Jane Doe" }) // profile lookup
    .mockResolvedValueOnce(opts.active ? { 1: 1 } : null); // isRecentlyActive

  const env = {
    DB_CORE:      dbCore as unknown as NudgeEnv["DB_CORE"],
    DB_LEDGER:    mockD1Database() as unknown as NudgeEnv["DB_LEDGER"],
    EMAIL_QUEUE:  mockQueue() as unknown as NudgeEnv["EMAIL_QUEUE"],
    AI:           mockAI() as unknown as NudgeEnv["AI"],
    KV_CACHE:     mockKVNamespace() as unknown as NudgeEnv["KV_CACHE"],
  } as NudgeEnv;

  return { env, dbCore };
}

beforeEach(() => {
  jest.clearAllMocks();
  process.env.DATA_ENCRYPTION_KEY = "0".repeat(64);
  mockedDbGetBudgetSetup.mockResolvedValue(setupRow());
});

describe("nudgeOneUser — AI subject moved to render time (2026-07-16)", () => {
  it("never calls env.AI and enqueues the AI INPUTS instead of a pre-generated subject", async () => {
    mockedIsAiOptedOut.mockResolvedValue(false);
    const { env } = buildEnv({ active: true });
    await nudgeOneUser("user-1", env);

    expect(env.AI.run).not.toHaveBeenCalled();
    expect(env.EMAIL_QUEUE.send).toHaveBeenCalledTimes(1);

    const msg = (env.EMAIL_QUEUE.send as jest.Mock).mock.calls[0]![0] as Record<string, unknown>;
    expect(msg.type).toBe("mid_month_nudge");
    expect(msg).not.toHaveProperty("subject");
    expect(msg.userId).toBe("user-1");
    expect(msg.firstName).toBe("Jane");
    expect(msg.aiOk).toBe(true);
    expect(msg.status).toMatchObject({ hasBudget: true, method: "plan_ahead" });
    expect(typeof msg.body).toBe("string");
    expect(typeof msg.unsubToken).toBe("string");
  });

  it("computes aiOk=false for a recently-inactive user, still without calling env.AI", async () => {
    mockedIsAiOptedOut.mockResolvedValue(false);
    const { env } = buildEnv({ active: false });

    await nudgeOneUser("user-1", env);

    const msg = (env.EMAIL_QUEUE.send as jest.Mock).mock.calls[0]![0] as Record<string, unknown>;
    expect(msg.aiOk).toBe(false);
    expect(env.AI.run).not.toHaveBeenCalled();
  });

  it("computes aiOk=false for an AI-opted-out active user", async () => {
    mockedIsAiOptedOut.mockResolvedValue(true);
    const { env } = buildEnv({ active: true });

    await nudgeOneUser("user-1", env);

    const msg = (env.EMAIL_QUEUE.send as jest.Mock).mock.calls[0]![0] as Record<string, unknown>;
    expect(msg.aiOk).toBe(false);
    expect(env.AI.run).not.toHaveBeenCalled();
  });

  it("logs a deterministic (non-AI) subject to notification_log — env.AI is never touched by this function at all", async () => {
    mockedIsAiOptedOut.mockResolvedValue(false);
    const { env, dbCore } = buildEnv({ active: true });

    await nudgeOneUser("user-1", env);

    const insertCallIndex = (dbCore.prepare as jest.Mock).mock.calls.findIndex(
      ([sql]: [string]) => typeof sql === "string" && sql.includes("INSERT INTO notification_log"),
    );
    expect(insertCallIndex).toBeGreaterThanOrEqual(0);
    const bindArgs = (dbCore._stmt.bind as jest.Mock).mock.calls[insertCallIndex] as unknown[];
    const loggedSubject = bindArgs[3] as string;
    expect(typeof loggedSubject).toBe("string");
    expect(loggedSubject).toContain("Jane");
    expect(env.AI.run).not.toHaveBeenCalled();
  });
});
