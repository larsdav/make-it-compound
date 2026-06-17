/**
 * Tests for approveCoachApplication — the single chokepoint that flips
 * profiles.role to 'coach'. The critical invariant under test: a user is
 * never promoted to coach unless their Coach Agreement acceptance is on file.
 */

import { createMockEnv } from "../../../__mocks__/cfEnvMock";

const env = createMockEnv();

jest.mock("@/lib/cf-context", () => ({
  getEnv:      () => env,
  getEnvAsync: () => Promise.resolve(env),
}));

const mockInvalidate = jest.fn((..._a: unknown[]) => Promise.resolve(undefined));
jest.mock("@/lib/subscription", () => ({
  invalidateProfileCache: (...a: unknown[]) => mockInvalidate(...a),
}));

import { approveCoachApplication } from "@/lib/coach/applications";

type ExistingRow = {
  application_status: string;
  coach_connection_code: string | null;
  coach_agreement_accepted_at: string | null;
};

beforeEach(() => {
  jest.clearAllMocks();
  const stmt = env.DB_CORE._stmt;
  stmt.bind.mockReturnValue(stmt);
  stmt.run.mockResolvedValue({ success: true, meta: { changes: 1 } });
  env.DB_CORE.batch.mockResolvedValue([]);
});

describe("approveCoachApplication — Coach Agreement gate", () => {
  it("refuses to promote when coach_agreement_accepted_at is null", async () => {
    const stmt = env.DB_CORE._stmt;
    stmt.first.mockResolvedValueOnce({
      application_status: "pending",
      coach_connection_code: null,
      coach_agreement_accepted_at: null,
    } satisfies ExistingRow);

    const res = await approveCoachApplication("user-1", "admin-1");

    expect(res.ok).toBe(false);
    expect(res.error).toMatch(/Coach Agreement/i);
    // Must NOT have flipped the role or provisioned a subscription.
    expect(env.DB_CORE.batch).not.toHaveBeenCalled();
    expect(mockInvalidate).not.toHaveBeenCalled();
  });

  it("promotes when Coach Agreement acceptance is on file", async () => {
    const stmt = env.DB_CORE._stmt;
    stmt.first
      // 1) the existing-application lookup
      .mockResolvedValueOnce({
        application_status: "pending",
        coach_connection_code: null,
        coach_agreement_accepted_at: "2026-05-27T00:00:00Z",
      } satisfies ExistingRow)
      // 2) ensureConnectionCode's lookup — already has a code, short-circuits
      .mockResolvedValueOnce({ coach_connection_code: "MIC-ABC123" });

    const res = await approveCoachApplication("user-1", "admin-1");

    expect(res.ok).toBe(true);
    expect(res.connectionCode).toBe("MIC-ABC123");
    // role flip happens in the batch; cache busted. No coach_subscriptions
    // trial row is provisioned — the coach trial runs through Paddle (started
    // at first checkout from /coach/onboarding).
    expect(env.DB_CORE.batch).toHaveBeenCalledTimes(1);
    expect(mockInvalidate).toHaveBeenCalledWith(env.KV_CACHE, "user-1");
  });

  it("seeds coach_settings + onboarding progress from the application answers (Gap 10)", async () => {
    const stmt = env.DB_CORE._stmt;
    type Call = { sql: string; bindings: unknown[] };
    const calls: Call[] = [];
    let lastCall: Call = { sql: "", bindings: [] };
    env.DB_CORE.prepare.mockImplementation((sql: string) => {
      lastCall = { sql, bindings: [] };
      calls.push(lastCall);
      return stmt;
    });
    stmt.bind.mockImplementation((...args: unknown[]) => {
      lastCall.bindings = args;
      return stmt;
    });
    stmt.first.mockImplementation(async () => {
      if (lastCall.sql.includes("coach_agreement_accepted_at")) {
        return {
          application_status: "pending",
          coach_connection_code: null,
          coach_agreement_accepted_at: "2026-05-27T00:00:00Z",
        } satisfies ExistingRow;
      }
      if (lastCall.sql.includes("SELECT coach_connection_code")) {
        return { coach_connection_code: "MIC-ABC123" };
      }
      if (lastCall.sql.includes("preferred_budget_method")) {
        return { preferred_budget_method: "zero_based", preferred_allow_client_choice: 1 };
      }
      return null;
    });

    const res = await approveCoachApplication("user-1", "admin-1");

    expect(res.ok).toBe(true);
    expect(res.preferredBudgetMethod).toBe("zero_based");

    const settingsInsert = calls.find((c) => c.sql.includes("INSERT INTO coach_settings"));
    expect(settingsInsert).toBeDefined();
    expect(settingsInsert!.sql).toContain("ON CONFLICT(coach_id) DO NOTHING");
    expect(settingsInsert!.bindings[1]).toBe("user-1");
    expect(settingsInsert!.bindings[2]).toBe("zero_based");
    expect(settingsInsert!.bindings[3]).toBe(1);

    const progressInsert = calls.find((c) => c.sql.includes("INSERT INTO coach_onboarding_progress"));
    expect(progressInsert).toBeDefined();
    expect(progressInsert!.bindings[1]).toBe("user-1");
  });

  it("a 'custom' application preference seeds a plan_ahead DEFAULT (no template yet)", async () => {
    const stmt = env.DB_CORE._stmt;
    type Call = { sql: string; bindings: unknown[] };
    const calls: Call[] = [];
    let lastCall: Call = { sql: "", bindings: [] };
    env.DB_CORE.prepare.mockImplementation((sql: string) => {
      lastCall = { sql, bindings: [] };
      calls.push(lastCall);
      return stmt;
    });
    stmt.bind.mockImplementation((...args: unknown[]) => {
      lastCall.bindings = args;
      return stmt;
    });
    stmt.first.mockImplementation(async () => {
      if (lastCall.sql.includes("coach_agreement_accepted_at")) {
        return {
          application_status: "pending",
          coach_connection_code: null,
          coach_agreement_accepted_at: "2026-05-27T00:00:00Z",
        } satisfies ExistingRow;
      }
      if (lastCall.sql.includes("SELECT coach_connection_code")) {
        return { coach_connection_code: "MIC-ABC123" };
      }
      if (lastCall.sql.includes("preferred_budget_method")) {
        return { preferred_budget_method: "custom", preferred_allow_client_choice: null };
      }
      return null;
    });

    const res = await approveCoachApplication("user-1", "admin-1");

    expect(res.ok).toBe(true);
    // The email still names custom...
    expect(res.preferredBudgetMethod).toBe("custom");
    // ...but the settings default stays plan_ahead until a template exists.
    const settingsInsert = calls.find((c) => c.sql.includes("INSERT INTO coach_settings"));
    expect(settingsInsert!.bindings[2]).toBe("plan_ahead");
    expect(settingsInsert!.bindings[3]).toBe(0);
  });

  it("is idempotent for an already-approved coach (legacy, even if agreement null)", async () => {
    const stmt = env.DB_CORE._stmt;
    stmt.first.mockResolvedValueOnce({
      application_status: "approved",
      coach_connection_code: "MIC-LEGACY",
      coach_agreement_accepted_at: null,
    } satisfies ExistingRow);

    const res = await approveCoachApplication("user-1", "admin-1");

    expect(res).toEqual({ ok: true, connectionCode: "MIC-LEGACY", alreadyApproved: true });
    expect(env.DB_CORE.batch).not.toHaveBeenCalled();
  });
});
