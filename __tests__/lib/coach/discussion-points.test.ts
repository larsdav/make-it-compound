/**
 * Tests for lib/coach/discussion-points.ts (migration 0115).
 *
 * The boundaries that matter:
 *   - every statement scopes by BOTH coach_id and client_id (a coach can
 *     never read/clear another coach's flags, or reach past one client);
 *   - add() upserts idempotently, truncates the label/detail snapshots,
 *     rejects an empty label without touching the DB, and enforces the cap;
 *   - remove()/clearAll() are hard deletes.
 */

import { createMockEnv } from "../../../__mocks__/cfEnvMock";

const env = createMockEnv();

jest.mock("@/lib/cf-context", () => ({
  getEnv:      () => env,
  getEnvAsync: () => Promise.resolve(env),
}));

import {
  add,
  clearAll,
  listForCoach,
  remove,
  DISCUSSION_LABEL_MAX,
  DISCUSSION_DETAIL_MAX,
  DISCUSSION_POINTS_CAP,
} from "@/lib/coach/discussion-points";

beforeEach(() => {
  jest.clearAllMocks();
  env.DB_SESSIONS._stmt.first.mockResolvedValue({ n: 0 });
  env.DB_SESSIONS._stmt.run.mockResolvedValue({ success: true, meta: { changes: 1 } });
  env.DB_SESSIONS._stmt.all.mockResolvedValue({ results: [], meta: {}, success: true });
});

describe("add", () => {
  it("inserts with both coach and client scope plus snapshots", async () => {
    const res = await add({
      coachId: "c1", clientId: "u1",
      itemType: "category", itemId: "cat_9",
      label: "Dining out", detail: "Budget category",
    });
    expect(res.ok).toBe(true);
    expect(env.DB_SESSIONS._stmt.bind).toHaveBeenCalledWith(
      expect.any(String), "c1", "u1", "category", "cat_9", "Dining out", "Budget category",
    );
  });

  it("rejects an empty label without touching the DB", async () => {
    const res = await add({
      coachId: "c1", clientId: "u1",
      itemType: "category", itemId: "cat_9", label: "   ",
    });
    expect(res.ok).toBe(false);
    expect(env.DB_SESSIONS._stmt.run).not.toHaveBeenCalled();
  });

  it("truncates oversize label and detail snapshots", async () => {
    await add({
      coachId: "c1", clientId: "u1",
      itemType: "transaction", itemId: "txn_1",
      label: "x".repeat(DISCUSSION_LABEL_MAX + 50),
      detail: "y".repeat(DISCUSSION_DETAIL_MAX + 50),
    });
    const bound = env.DB_SESSIONS._stmt.bind.mock.calls.at(-1)!;
    expect((bound[5] as string).length).toBe(DISCUSSION_LABEL_MAX);
    expect((bound[6] as string).length).toBe(DISCUSSION_DETAIL_MAX);
  });

  it("refuses past the per-client cap", async () => {
    env.DB_SESSIONS._stmt.first.mockResolvedValue({ n: DISCUSSION_POINTS_CAP });
    const res = await add({
      coachId: "c1", clientId: "u1",
      itemType: "category", itemId: "cat_9", label: "Dining",
    });
    expect(res.ok).toBe(false);
    expect(env.DB_SESSIONS._stmt.run).not.toHaveBeenCalled();
  });
});

describe("scoping", () => {
  it("listForCoach binds coach AND client", async () => {
    await listForCoach("c1", "u1");
    expect(env.DB_SESSIONS._stmt.bind).toHaveBeenCalledWith("c1", "u1");
  });

  it("remove binds coach, client, and the exact item", async () => {
    await remove("c1", "u1", "transaction", "txn_1");
    expect(env.DB_SESSIONS._stmt.bind).toHaveBeenCalledWith("c1", "u1", "transaction", "txn_1");
  });

  it("clearAll binds coach AND client (never a bare coach-wide delete)", async () => {
    await clearAll("c1", "u1");
    expect(env.DB_SESSIONS._stmt.bind).toHaveBeenCalledWith("c1", "u1");
  });
});

describe("list mapping", () => {
  it("maps snake_case rows to the wire shape", async () => {
    env.DB_SESSIONS._stmt.all.mockResolvedValue({
      results: [{
        id: "dp1", item_type: "category", item_id: "cat_9",
        label: "Dining out", detail: null, created_at: "2026-07-01T00:00:00Z",
      }],
      meta: {}, success: true,
    });
    const points = await listForCoach("c1", "u1");
    expect(points).toEqual([{
      id: "dp1", itemType: "category", itemId: "cat_9",
      label: "Dining out", detail: null, createdAt: "2026-07-01T00:00:00Z",
    }]);
  });
});
