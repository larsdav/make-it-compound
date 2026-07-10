/**
 * Tests for lib/transactions/splits.ts — loadSplitsInRange
 */

import { loadSplitsInRange } from "@/lib/transactions/splits";
import { createMockEnv } from "../../../__mocks__/cfEnvMock";

const env = createMockEnv();
const USER_A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";

jest.mock("@/lib/db/ledger", () => ({
  ledgerForUser: jest.fn().mockImplementation(() => env.DB_LEDGER),
}));

beforeEach(() => {
  jest.clearAllMocks();
  const ls = env.DB_LEDGER._stmt;
  env.DB_LEDGER.prepare.mockReturnValue(ls);
  ls.bind.mockReturnValue(ls);
  ls.all.mockResolvedValue({ success: true, meta: {}, results: [] });

  const cs = env.DB_CORE._stmt;
  env.DB_CORE.prepare.mockReturnValue(cs);
  cs.bind.mockReturnValue(cs);
  cs.all.mockResolvedValue({ success: true, meta: {}, results: [] });
});

describe("loadSplitsInRange", () => {
  it("returns empty array immediately for empty userIds", async () => {
    const result = await loadSplitsInRange(env as never, [], "2026-05-01", "2026-05-31");
    expect(result).toEqual([]);
    expect(env.DB_LEDGER.prepare).not.toHaveBeenCalled();
  });

  it("returns empty array when no parent transactions are found", async () => {
    const result = await loadSplitsInRange(env as never, [USER_A], "2026-05-01", "2026-05-31");
    expect(result).toEqual([]);
    expect(env.DB_CORE.prepare).not.toHaveBeenCalled();
  });

  it("maps split rows with date inherited from parent transaction", async () => {
    env.DB_LEDGER._stmt.all.mockResolvedValue({
      success: true, meta: {},
      results: [{ id: "tx-1", date: "2026-05-15" }],
    });
    env.DB_CORE._stmt.all.mockResolvedValue({
      success: true, meta: {},
      results: [
        { transaction_id: "tx-1", category_id: "cat-groceries", amount_cents: 6000 },
        { transaction_id: "tx-1", category_id: "cat-household", amount_cents: 4000 },
      ],
    });

    const result = await loadSplitsInRange(env as never, [USER_A], "2026-05-01", "2026-05-31");

    expect(result).toHaveLength(2);
    expect(result[0]).toEqual({ category_id: "cat-groceries", amount_cents: 6000, date: "2026-05-15" });
    expect(result[1]).toEqual({ category_id: "cat-household", amount_cents: 4000, date: "2026-05-15" });
  });

  it("skips split rows whose transaction_id does not match any parent", async () => {
    env.DB_LEDGER._stmt.all.mockResolvedValue({
      success: true, meta: {},
      results: [{ id: "tx-1", date: "2026-05-15" }],
    });
    env.DB_CORE._stmt.all.mockResolvedValue({
      success: true, meta: {},
      results: [
        { transaction_id: "tx-1",      category_id: "cat-1", amount_cents: 5000 },
        { transaction_id: "tx-orphan", category_id: "cat-2", amount_cents: 3000 },
      ],
    });

    const result = await loadSplitsInRange(env as never, [USER_A], "2026-05-01", "2026-05-31");

    expect(result).toHaveLength(1);
    expect(result[0]!.amount_cents).toBe(5000);
  });

  it("handles null category_id on a split (uncategorized split)", async () => {
    env.DB_LEDGER._stmt.all.mockResolvedValue({
      success: true, meta: {},
      results: [{ id: "tx-1", date: "2026-05-20" }],
    });
    env.DB_CORE._stmt.all.mockResolvedValue({
      success: true, meta: {},
      results: [{ transaction_id: "tx-1", category_id: null, amount_cents: 2500 }],
    });

    const result = await loadSplitsInRange(env as never, [USER_A], "2026-05-01", "2026-05-31");
    expect(result[0]!.category_id).toBeNull();
    expect(result[0]!.date).toBe("2026-05-20");
  });

  it("queries transaction_splits in DB_CORE after finding parent rows", async () => {
    env.DB_LEDGER._stmt.all.mockResolvedValue({
      success: true, meta: {},
      results: [{ id: "tx-1", date: "2026-05-10" }],
    });
    env.DB_CORE._stmt.all.mockResolvedValue({ success: true, meta: {}, results: [] });

    await loadSplitsInRange(env as never, [USER_A], "2026-05-01", "2026-05-31");

    const corePrepareCalls = (env.DB_CORE.prepare as jest.Mock).mock.calls.map(([sql]: [string]) => sql);
    expect(corePrepareCalls.some((s) => s.includes("transaction_splits"))).toBe(true);
  });

  // D1's real per-statement bound-parameter cap is ~100 (not SQLite's
  // generic ~999). A household with >~98 split-parent transactions in the
  // queried window used to throw a single unchunked IN-list on the step-2
  // query — this is the regression guard for the chunking fix.
  it("chunks a >90 parent-id list across multiple statements and returns every split (not just one chunk's)", async () => {
    const parents = Array.from({ length: 150 }, (_, i) => ({ id: `tx-${i}`, date: "2026-05-01" }));
    env.DB_LEDGER._stmt.all.mockResolvedValue({ success: true, meta: {}, results: parents });

    // One split per parent, keyed off whichever chunk of ids was just
    // bound — robust to the exact internal chunk size, just proves every
    // parent's split comes back across however many round trips it takes.
    const cs = env.DB_CORE._stmt;
    cs.all.mockImplementation(async () => {
      const lastBind = (cs.bind as jest.Mock).mock.calls.at(-1) as unknown[];
      const chunkIds = lastBind.slice(1) as string[]; // [0] is the single userId bind
      return {
        success: true, meta: {},
        results: chunkIds.map((id) => ({ transaction_id: id, category_id: "cat-x", amount_cents: 100 })),
      };
    });

    const result = await loadSplitsInRange(env as never, [USER_A], "2026-05-01", "2026-05-31");

    // Every parent's split made it back — proves chunk results are
    // collected across the whole loop, not just one chunk.
    expect(result).toHaveLength(150);

    // More than one round trip actually happened (chunking, not a single
    // 150-id IN-list in one statement).
    expect((env.DB_CORE.prepare as jest.Mock).mock.calls.length).toBeGreaterThan(1);

    // No single statement bound more than D1's real ~100-param cap worth
    // of ids (the 1 userId bind + a chunk of parent ids).
    for (const args of (cs.bind as jest.Mock).mock.calls) {
      expect((args as unknown[]).length).toBeLessThanOrEqual(90);
    }
  });
});
