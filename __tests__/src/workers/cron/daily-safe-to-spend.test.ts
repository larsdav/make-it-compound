/**
 * Tests for dailySafeToSpendOneUser (src/workers/cron/daily-safe-to-spend.ts) —
 * the per-user unit the daily_safe_to_spend fanout consumer runs.
 *
 * Guarantees:
 *   • the daily_summary_enabled opt-out is respected (no row written, no push)
 *   • a no-activity month is skipped (a zero-data figure is noise)
 *   • the push fires only when THIS run inserted the notification row
 *     (INSERT OR IGNORE → 0 changes on a retry means no double-push)
 */

import { createMockEnv } from "../../../../__mocks__/cfEnvMock";

/* eslint-disable @typescript-eslint/no-explicit-any */
const mockGetPrefs = jest.fn<Promise<any>, any[]>();
jest.mock("@/lib/notification-prefs", () => ({
  getNotificationPrefs: (...a: any[]) => mockGetPrefs(...a),
}));

const mockComputeSafeToSpend = jest.fn<Promise<any>, any[]>();
jest.mock("@/lib/budget/safe-to-spend", () => ({
  computeSafeToSpend: (...a: any[]) => mockComputeSafeToSpend(...a),
}));

const mockDeliver = jest.fn().mockResolvedValue(undefined);
jest.mock("@/src/workers/push-delivery", () => ({
  deliverNotification: (...a: any[]) => mockDeliver(...a),
}));

import { dailySafeToSpendOneUser } from "@/src/workers/cron/daily-safe-to-spend";

const RUN_DATE = "2026-06-25T09:00:00.000Z";

const ACTIVE_STS = {
  safeToSpendCents: 42_000,
  safePerDayCents: 8_400,
  safeToSpendSource: "default" as const,
  totalIncomeCents: 500_000,
  totalSpentCents: 120_000,
  daysLeft: 5,
  budgetMethod: "plan_ahead",
};

beforeEach(() => {
  jest.clearAllMocks();
  mockGetPrefs.mockResolvedValue({ dailySummaryEnabled: true });
  mockComputeSafeToSpend.mockResolvedValue(ACTIVE_STS);
});

it("writes the row and pushes when enabled, there's activity, and the row is new", async () => {
  const env = createMockEnv();
  env.DB_NOTIFS._stmt.run.mockResolvedValue({ success: true, meta: { changes: 1 } });

  await dailySafeToSpendOneUser("u1", RUN_DATE, env as any);

  expect(env.DB_NOTIFS._stmt.run).toHaveBeenCalledTimes(1);
  expect(mockDeliver).toHaveBeenCalledTimes(1);
  const note = mockDeliver.mock.calls[0][2];
  expect(note).toMatchObject({ type: "system", title: "Safe to spend", actionUrl: "/app" });
  expect(note.id).toMatch(/^daily_sts_/);
});

it("does nothing when the user opted out", async () => {
  const env = createMockEnv();
  mockGetPrefs.mockResolvedValue({ dailySummaryEnabled: false });

  await dailySafeToSpendOneUser("u1", RUN_DATE, env as any);

  expect(mockComputeSafeToSpend).not.toHaveBeenCalled();
  expect(env.DB_NOTIFS._stmt.run).not.toHaveBeenCalled();
  expect(mockDeliver).not.toHaveBeenCalled();
});

it("skips a month with no activity (no income and no spend)", async () => {
  const env = createMockEnv();
  mockComputeSafeToSpend.mockResolvedValue({
    ...ACTIVE_STS,
    totalIncomeCents: 0,
    totalSpentCents: 0,
  });

  await dailySafeToSpendOneUser("u1", RUN_DATE, env as any);

  expect(env.DB_NOTIFS._stmt.run).not.toHaveBeenCalled();
  expect(mockDeliver).not.toHaveBeenCalled();
});

it("does NOT re-push when the row already existed (queue retry)", async () => {
  const env = createMockEnv();
  // INSERT OR IGNORE → 0 changes: a prior run already wrote today's row.
  env.DB_NOTIFS._stmt.run.mockResolvedValue({ success: true, meta: { changes: 0 } });

  await dailySafeToSpendOneUser("u1", RUN_DATE, env as any);

  expect(env.DB_NOTIFS._stmt.run).toHaveBeenCalledTimes(1);
  expect(mockDeliver).not.toHaveBeenCalled();
});

it("phrases an over-budget figure as 'over your safe-to-spend'", async () => {
  const env = createMockEnv();
  env.DB_NOTIFS._stmt.run.mockResolvedValue({ success: true, meta: { changes: 1 } });
  mockComputeSafeToSpend.mockResolvedValue({ ...ACTIVE_STS, safeToSpendCents: -3_000 });

  await dailySafeToSpendOneUser("u1", RUN_DATE, env as any);

  const note = mockDeliver.mock.calls[0][2];
  expect(note.body).toMatch(/over your safe-to-spend/i);
});
