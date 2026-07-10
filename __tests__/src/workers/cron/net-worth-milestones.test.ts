/**
 * Tests for src/workers/cron/net-worth-milestones.ts — the weekly net-worth
 * ladder-rung push, split into a producer (`runNetWorthMilestonesCron`) and
 * a per-user fanout consumer (`netWorthMilestoneOneUser`) in the 2026-07-10
 * perf audit (the old flat `LIMIT 2000` scan ran a snapshot-history read,
 * loadHouseholdNetWorth, notify(), and an achievement grant inline for
 * every candidate in ONE cron invocation).
 *
 * Candidate SQL is UNCHANGED (net_worth_snapshots recency, no engagement-
 * eligibility join added) — only keyset-paginated. See the fix summary for
 * why: the task description's "wrapped/nwm both import
 * ENGAGEMENT_ELIGIBLE_SQL" claim only held for wrapped.ts, and
 * specs/background-jobs-and-workers.md's canonical 7-producer engagement
 * list explicitly excludes net-worth-milestones — adding the join would be
 * an undocumented eligibility-scope change outside this fix's remit.
 *
 * Guarantees:
 *   • netWorthMilestoneOneUser: no snapshot history → no-op; only a "ladder"
 *     kind milestone triggers notify(); badge grants key off ABSOLUTE
 *     current net worth (10k / 100k), independent of whether a rung notify
 *     fired; invalidateProgressCache only runs when a NEW badge was granted
 *   • runNetWorthMilestonesCron: scans net_worth_snapshots recency,
 *     keyset-paginated, enqueues one message per candidate id
 */

import { createMockEnv } from "../../../../__mocks__/cfEnvMock";

/* eslint-disable @typescript-eslint/no-explicit-any */
const mockLoadHouseholdNetWorth = jest.fn<Promise<{ netWorthCents: number }>, any[]>();
jest.mock("@/lib/net-worth", () => ({
  loadHouseholdNetWorth: (...a: any[]) => mockLoadHouseholdNetWorth(...a),
}));

const mockDetectMilestone = jest.fn<any, any[]>();
jest.mock("@/lib/milestones/net-worth", () => ({
  detectNetWorthMilestone: (...a: any[]) => mockDetectMilestone(...a),
}));

const mockNotify = jest.fn<Promise<any>, any[]>();
jest.mock("@/lib/notifications", () => ({
  notify: (...a: any[]) => mockNotify(...a),
}));

const mockGrantAchievements = jest.fn<Promise<any[]>, any[]>();
jest.mock("@/lib/achievements", () => ({
  grantAchievements: (...a: any[]) => mockGrantAchievements(...a),
}));

const mockInvalidateProgressCache = jest.fn<Promise<void>, any[]>();
jest.mock("@/lib/progress", () => ({
  invalidateProgressCache: (...a: any[]) => mockInvalidateProgressCache(...a),
}));

import { netWorthMilestoneOneUser, runNetWorthMilestonesCron } from "@/src/workers/cron/net-worth-milestones";

beforeEach(() => {
  jest.clearAllMocks();
  mockNotify.mockResolvedValue("notif-1");
  mockGrantAchievements.mockResolvedValue([]);
});

function withHistory(env: ReturnType<typeof createMockEnv>, cents: number[]) {
  env.DB_CORE._stmt.all.mockResolvedValue({
    results: cents.map((net_worth_cents) => ({ net_worth_cents })),
    meta: {},
    success: true,
  });
}

describe("netWorthMilestoneOneUser — fanout consumer", () => {
  it("no-ops when the user has no snapshot history", async () => {
    const env = createMockEnv();
    env.DB_CORE._stmt.all.mockResolvedValue({ results: [], meta: {}, success: true });

    await netWorthMilestoneOneUser("user-1", env as never);

    expect(mockLoadHouseholdNetWorth).not.toHaveBeenCalled();
    expect(mockNotify).not.toHaveBeenCalled();
  });

  it("no-ops when detectNetWorthMilestone returns null (no crossing)", async () => {
    const env = createMockEnv();
    withHistory(env, [50_000_00]);
    mockLoadHouseholdNetWorth.mockResolvedValue({ netWorthCents: 51_000_00 });
    mockDetectMilestone.mockReturnValue(null);

    await netWorthMilestoneOneUser("user-1", env as never);

    expect(mockNotify).not.toHaveBeenCalled();
    expect(mockGrantAchievements).not.toHaveBeenCalled();
  });

  it("no-ops on a non-ladder milestone kind (e.g. an all-time-high, banner-only)", async () => {
    const env = createMockEnv();
    withHistory(env, [50_000_00]);
    mockLoadHouseholdNetWorth.mockResolvedValue({ netWorthCents: 60_000_00 });
    mockDetectMilestone.mockReturnValue({ kind: "ath", amountCents: 60_000_00, title: "x", narrative: "y" });

    await netWorthMilestoneOneUser("user-1", env as never);

    expect(mockNotify).not.toHaveBeenCalled();
  });

  it("notifies on a ladder crossing with a user-scoped dedupe id", async () => {
    const env = createMockEnv();
    withHistory(env, [8_000_00]);
    mockLoadHouseholdNetWorth.mockResolvedValue({ netWorthCents: 10_500_00 });
    mockDetectMilestone.mockReturnValue({
      kind: "ladder", amountCents: 10_000_00, title: "Crossed $10k", narrative: "nice",
    });

    await netWorthMilestoneOneUser("user-1", env as never);

    expect(mockNotify).toHaveBeenCalledWith(
      expect.objectContaining({
        userId:    "user-1",
        type:      "net_worth_milestone",
        dedupeId:  "networth-1000000-user-1",
        actionUrl: "/app/net-worth",
      }),
      env,
    );
  });

  it("grants the 10k badge at/above 10k net worth and busts the Progress cache", async () => {
    const env = createMockEnv();
    withHistory(env, [8_000_00]);
    mockLoadHouseholdNetWorth.mockResolvedValue({ netWorthCents: 10_500_00 });
    mockDetectMilestone.mockReturnValue({
      kind: "ladder", amountCents: 10_000_00, title: "t", narrative: "n",
    });
    mockGrantAchievements.mockResolvedValue([{ key: "net_worth_10k" }]);

    await netWorthMilestoneOneUser("user-1", env as never);

    expect(mockGrantAchievements).toHaveBeenCalledWith(
      env.DB_CORE, "user-1", [{ key: "net_worth_10k" }],
    );
    expect(mockInvalidateProgressCache).toHaveBeenCalledWith(env.KV_CACHE, "user-1");
  });

  it("grants BOTH the 10k and 100k badges at/above 100k net worth", async () => {
    const env = createMockEnv();
    withHistory(env, [90_000_00]);
    mockLoadHouseholdNetWorth.mockResolvedValue({ netWorthCents: 105_000_00 });
    mockDetectMilestone.mockReturnValue({
      kind: "ladder", amountCents: 100_000_00, title: "t", narrative: "n",
    });

    await netWorthMilestoneOneUser("user-1", env as never);

    expect(mockGrantAchievements).toHaveBeenCalledWith(
      env.DB_CORE, "user-1",
      [{ key: "net_worth_10k" }, { key: "net_worth_100k" }],
    );
  });

  it("does not bust the Progress cache when grantAchievements returns nothing new", async () => {
    const env = createMockEnv();
    withHistory(env, [8_000_00]);
    mockLoadHouseholdNetWorth.mockResolvedValue({ netWorthCents: 10_500_00 });
    mockDetectMilestone.mockReturnValue({ kind: "ladder", amountCents: 10_000_00, title: "t", narrative: "n" });
    mockGrantAchievements.mockResolvedValue([]); // already had the badge

    await netWorthMilestoneOneUser("user-1", env as never);

    expect(mockInvalidateProgressCache).not.toHaveBeenCalled();
  });

  it("skips badge grants entirely below the 10k threshold", async () => {
    const env = createMockEnv();
    withHistory(env, [5_00]);
    mockLoadHouseholdNetWorth.mockResolvedValue({ netWorthCents: 900_00 });
    mockDetectMilestone.mockReturnValue({ kind: "ladder", amountCents: 500_00, title: "t", narrative: "n" });

    await netWorthMilestoneOneUser("user-1", env as never);

    expect(mockGrantAchievements).not.toHaveBeenCalled();
  });
});

describe("runNetWorthMilestonesCron — producer scan", () => {
  it("scans net_worth_snapshots recency (unchanged), keyset-paginated on user_id, no engagement-eligibility join", async () => {
    const env = createMockEnv();

    await runNetWorthMilestonesCron(env as never);

    const sql = env.DB_CORE.prepare.mock.calls[0][0] as string;
    expect(sql).toContain("net_worth_snapshots");
    expect(sql).toContain("updated_at >= ?");
    expect(sql).toContain("created_at >= ?");
    expect(sql).toContain("user_id > ?"); // keyset pagination
    expect(sql).not.toMatch(/ENGAGEMENT_ELIGIBLE|EXISTS \(SELECT 1 FROM subscriptions/);
    expect(mockNotify).not.toHaveBeenCalled();
  });

  it("enqueues one FANOUT_QUEUE message per candidate, no per-user work inline", async () => {
    const env = createMockEnv();
    env.DB_CORE._stmt.all
      .mockResolvedValueOnce({ results: [{ user_id: "user-1" }, { user_id: "user-2" }], meta: {}, success: true })
      .mockResolvedValue({ results: [], meta: {}, success: true });

    await runNetWorthMilestonesCron(env as never);

    expect(env.FANOUT_QUEUE.sendBatch).toHaveBeenCalledTimes(1);
    const batch = env.FANOUT_QUEUE.sendBatch.mock.calls[0][0] as Array<{ body: unknown }>;
    expect(batch.map((m) => m.body)).toEqual([
      { kind: "net_worth_milestone", userId: "user-1" },
      { kind: "net_worth_milestone", userId: "user-2" },
    ]);
    expect(mockLoadHouseholdNetWorth).not.toHaveBeenCalled();
  });

  it("logs and no-ops when FANOUT_QUEUE is unbound", async () => {
    const env = createMockEnv();
    const withoutFanout = { ...env, FANOUT_QUEUE: undefined };

    await runNetWorthMilestonesCron(withoutFanout as never);

    expect(env.DB_CORE.prepare).not.toHaveBeenCalled();
  });
});
