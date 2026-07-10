/**
 * Tests for src/workers/cron/wrapped.ts — Compound Wrapped delivery, split
 * into a producer (`runWrappedCron`) and a per-user fanout consumer
 * (`wrappedOneUser`) in the 2026-07-10 perf audit (the old flat `LIMIT 5000`
 * scan ran dedup/prefs/activity-gate/notify/email inline for every
 * candidate in ONE cron invocation).
 *
 * Guarantees:
 *   • wrappedOneUser: once-ever dedup short-circuits BEFORE any other read;
 *     milestones_enabled gates the celebration; the activity gate (≥
 *     MIN_WRAPPED_MONTHS distinct active months) skips a thin year; the
 *     email leg additionally respects email_wins_enabled and needs an
 *     unsubscribe token (both re-read fresh in the consumer — not carried
 *     in the fanout message)
 *   • runWrappedCron: scans via the shared ENGAGEMENT_ELIGIBLE_SQL fragment,
 *     keyset-paginated, enqueues one message per candidate with the year
 *     frozen at producer time
 */

import { createMockEnv } from "../../../../__mocks__/cfEnvMock";

/* eslint-disable @typescript-eslint/no-explicit-any */
const mockNotify = jest.fn<Promise<any>, any[]>();
const mockNotificationExists = jest.fn<Promise<boolean>, any[]>();
jest.mock("@/lib/notifications", () => ({
  notify: (...a: any[]) => mockNotify(...a),
  notificationExists: (...a: any[]) => mockNotificationExists(...a),
}));

const mockGetPrefs = jest.fn<Promise<any>, any[]>();
jest.mock("@/lib/notification-prefs", () => ({
  getNotificationPrefs: (...a: any[]) => mockGetPrefs(...a),
}));

const mockGetHouseholdReadScope = jest.fn<Promise<{ userIds: string[] }>, any[]>();
jest.mock("@/lib/household", () => ({
  getHouseholdReadScope: (...a: any[]) => mockGetHouseholdReadScope(...a),
  householdScopeSql: (scope: { userIds: string[] }, column: string) => ({
    whereClause: `${column} IN (${scope.userIds.map(() => "?").join(",")})`,
    binds: scope.userIds,
  }),
}));

import { wrappedOneUser, runWrappedCron } from "@/src/workers/cron/wrapped";

const YEAR = 2026;

beforeEach(() => {
  jest.clearAllMocks();
  mockNotificationExists.mockResolvedValue(false);
  mockGetPrefs.mockResolvedValue({ milestonesEnabled: true, emailWinsEnabled: true });
  mockGetHouseholdReadScope.mockResolvedValue({ userIds: ["user-1"] });
  mockNotify.mockResolvedValue("wrapped-2026-user-1");
});

function withActiveMonths(env: ReturnType<typeof createMockEnv>, months: number) {
  env.DB_LEDGER._stmt.first.mockResolvedValue({ m: months });
}

describe("wrappedOneUser — fanout consumer", () => {
  it("once-ever short-circuit skips BEFORE any other read", async () => {
    const env = createMockEnv();
    mockNotificationExists.mockResolvedValue(true);

    await wrappedOneUser("user-1", YEAR, env as never);

    expect(mockGetPrefs).not.toHaveBeenCalled();
    expect(env.DB_LEDGER.prepare).not.toHaveBeenCalled();
    expect(mockNotify).not.toHaveBeenCalled();
  });

  it("skips when milestones_enabled is off", async () => {
    const env = createMockEnv();
    mockGetPrefs.mockResolvedValue({ milestonesEnabled: false, emailWinsEnabled: true });

    await wrappedOneUser("user-1", YEAR, env as never);

    expect(env.DB_LEDGER.prepare).not.toHaveBeenCalled();
    expect(mockNotify).not.toHaveBeenCalled();
  });

  it("skips a thin year (fewer than MIN_WRAPPED_MONTHS active months) — no notify call", async () => {
    const env = createMockEnv();
    withActiveMonths(env, 2); // MIN_WRAPPED_MONTHS is 3

    await wrappedOneUser("user-1", YEAR, env as never);

    expect(mockNotify).not.toHaveBeenCalled();
    expect(env.EMAIL_QUEUE.send).not.toHaveBeenCalled();
  });

  it("notifies + emails on the happy path, re-reading full_name/unsubscribe_token fresh", async () => {
    const env = createMockEnv();
    withActiveMonths(env, 6);
    env.DB_CORE._stmt.first.mockResolvedValue({ full_name: "Jane Doe", unsubscribe_token: "tok-123" });

    await wrappedOneUser("user-1", YEAR, env as never);

    expect(mockNotify).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: "user-1",
        type: "system",
        dedupeId: "wrapped-2026-user-1",
        metadata: { subtype: "wrapped", year: "2026" },
      }),
      env,
    );
    expect(env.EMAIL_QUEUE.send).toHaveBeenCalledWith({
      type:       "wrapped",
      userId:     "user-1",
      firstName:  "Jane",
      year:       YEAR,
      unsubToken: "tok-123",
    });
  });

  it("does not email when notify() returns null (already-notified race)", async () => {
    const env = createMockEnv();
    withActiveMonths(env, 6);
    mockNotify.mockResolvedValue(null);

    await wrappedOneUser("user-1", YEAR, env as never);

    expect(env.EMAIL_QUEUE.send).not.toHaveBeenCalled();
    expect(env.DB_CORE.prepare).not.toHaveBeenCalled(); // never reached the profile lookup
  });

  it("skips the email when email_wins_enabled is off but still celebrates in-app", async () => {
    const env = createMockEnv();
    withActiveMonths(env, 6);
    mockGetPrefs.mockResolvedValue({ milestonesEnabled: true, emailWinsEnabled: false });

    await wrappedOneUser("user-1", YEAR, env as never);

    expect(mockNotify).toHaveBeenCalledTimes(1);
    expect(env.EMAIL_QUEUE.send).not.toHaveBeenCalled();
  });

  it("skips the email when the profile has no unsubscribe_token", async () => {
    const env = createMockEnv();
    withActiveMonths(env, 6);
    env.DB_CORE._stmt.first.mockResolvedValue({ full_name: "Jane Doe", unsubscribe_token: null });

    await wrappedOneUser("user-1", YEAR, env as never);

    expect(env.EMAIL_QUEUE.send).not.toHaveBeenCalled();
  });

  it("greets 'there' when the profile has no full_name", async () => {
    const env = createMockEnv();
    withActiveMonths(env, 6);
    env.DB_CORE._stmt.first.mockResolvedValue({ full_name: null, unsubscribe_token: "tok-123" });

    await wrappedOneUser("user-1", YEAR, env as never);

    expect(env.EMAIL_QUEUE.send).toHaveBeenCalledWith(
      expect.objectContaining({ firstName: "there" }),
    );
  });
});

describe("runWrappedCron — producer scan", () => {
  it("scans engagement-eligible onboarded users, keyset-paginated, and enqueues one message per candidate with the frozen year", async () => {
    const env = createMockEnv();
    env.DB_CORE._stmt.all
      .mockResolvedValueOnce({ results: [{ user_id: "user-1" }, { user_id: "user-2" }], meta: {}, success: true })
      .mockResolvedValue({ results: [], meta: {}, success: true });

    await runWrappedCron(env as never);

    const sql = env.DB_CORE.prepare.mock.calls[0][0] as string;
    expect(sql).toContain("p.onboarding_completed_at IS NOT NULL");
    expect(sql).toMatch(/EXISTS \(SELECT 1 FROM subscriptions/);
    expect(sql).toContain("p.id > ?"); // keyset pagination

    expect(env.FANOUT_QUEUE.sendBatch).toHaveBeenCalledTimes(1);
    const batch = env.FANOUT_QUEUE.sendBatch.mock.calls[0][0] as Array<{ body: unknown }>;
    const currentYear = new Date().getUTCFullYear();
    expect(batch.map((m) => m.body)).toEqual([
      { kind: "wrapped", userId: "user-1", year: currentYear },
      { kind: "wrapped", userId: "user-2", year: currentYear },
    ]);
    // No per-user work happened in the producer.
    expect(mockNotify).not.toHaveBeenCalled();
    expect(env.EMAIL_QUEUE.send).not.toHaveBeenCalled();
  });

  it("logs and no-ops when FANOUT_QUEUE is unbound", async () => {
    const env = createMockEnv();
    const withoutFanout = { ...env, FANOUT_QUEUE: undefined };

    await runWrappedCron(withoutFanout as never);

    expect(env.DB_CORE.prepare).not.toHaveBeenCalled();
  });
});
