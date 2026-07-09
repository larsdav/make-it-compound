/**
 * Tests for dailySafeToSpendOneUser (src/workers/cron/daily-safe-to-spend.ts) —
 * the per-user unit the daily_safe_to_spend fanout consumer runs — and the
 * producer's eligibility scan.
 *
 * Guarantees:
 *   • the daily_summary_enabled opt-out is respected (no row written, no push)
 *   • a no-activity month is skipped (a zero-data figure is noise)
 *   • the push fires only when THIS run inserted the notification row
 *     (INSERT OR IGNORE → 0 changes on a retry means no double-push)
 *   • negative copy states what the gap is (income vs spend + upcoming bills)
 *     instead of the old "over your safe-to-spend" overspending accusation
 *   • the producer scan includes the platform admin without an active sub
 *     (founder-bypass site (5) — the 2026-07-06 supersede-cancel regression)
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

import { dailySafeToSpendOneUser, runDailySafeToSpendCron } from "@/src/workers/cron/daily-safe-to-spend";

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

it("phrases a negative default-source figure as income vs spend + upcoming bills (not overspend)", async () => {
  const env = createMockEnv();
  env.DB_NOTIFS._stmt.run.mockResolvedValue({ success: true, meta: { changes: 1 } });
  mockComputeSafeToSpend.mockResolvedValue({ ...ACTIVE_STS, safeToSpendCents: -3_000 });

  await dailySafeToSpendOneUser("u1", RUN_DATE, env as any);

  const note = mockDeliver.mock.calls[0][2];
  // The default figure includes upcoming bills + goal set-asides — "you're $X
  // over" read as an overspending accusation (the "$23,792 over" confusion).
  expect(note.body).toMatch(/spending plus upcoming bills/i);
  expect(note.body).toMatch(/\$30\b/);
  expect(note.body).not.toMatch(/over your safe-to-spend/i);
});

it("phrases a negative PYF figure as overspend against available-to-spend (which it is)", async () => {
  const env = createMockEnv();
  env.DB_NOTIFS._stmt.run.mockResolvedValue({ success: true, meta: { changes: 1 } });
  mockComputeSafeToSpend.mockResolvedValue({
    ...ACTIVE_STS,
    safeToSpendCents: -3_000,
    safeToSpendSource: "pay_yourself_first",
  });

  await dailySafeToSpendOneUser("u1", RUN_DATE, env as any);

  const note = mockDeliver.mock.calls[0][2];
  expect(note.body).toMatch(/more than your available-to-spend/i);
});

describe("runDailySafeToSpendCron — producer eligibility scan", () => {
  it("selects active/trialing subs via EXISTS OR the two-signal platform admin, binding lowercased ADMIN_EMAIL", async () => {
    const env = createMockEnv();
    (env as any).ADMIN_EMAIL = "Admin@Test.com"; // mixed case → must bind lowercased
    env.DB_CORE._stmt.all.mockResolvedValue({
      results: [{ user_id: "u1" }],
      meta: {},
      success: true,
    });

    await runDailySafeToSpendCron(env as any);

    const sql = env.DB_CORE.prepare.mock.calls[0][0] as string;
    expect(sql).toContain("EXISTS (SELECT 1 FROM subscriptions");
    expect(sql).toContain("s.status IN ('active','trialing')");
    // Two-signal admin bypass — role AND email, never role alone.
    expect(sql).toMatch(/p\.role = 'admin' AND lower\(p\.email\) = \?/);
    expect(env.DB_CORE._stmt.bind).toHaveBeenCalledWith("admin@test.com", "", 1_000);
    expect(env.FANOUT_QUEUE.sendBatch).toHaveBeenCalledTimes(1);
  });

  it("binds an empty string (matches no row — fails closed) when ADMIN_EMAIL is unset", async () => {
    const env = createMockEnv();
    (env as any).ADMIN_EMAIL = undefined;

    await runDailySafeToSpendCron(env as any);

    expect(env.DB_CORE._stmt.bind).toHaveBeenCalledWith("", "", 1_000);
  });
});
