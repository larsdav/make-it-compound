/**
 * Tests for lib/plaid/sync.ts — deleteTransactions chunking.
 *
 * D1's real per-statement bound-parameter cap is ~100, not SQLite's
 * generic ~999. Before this fix, deleteTransactions bound the full
 * plaidTxIds list into a single IN (...) on BOTH its SELECT and DELETE — a
 * /transactions/sync page reporting >~99 removed ids would throw "too many
 * SQL variables", and since the sync cursor had already advanced past that
 * page, the retry would refetch the identical page and wedge the Item
 * permanently. deleteTransactions now chunks at 80 ids/statement (matching
 * the CHUNK convention used ~200 lines earlier in the same file) and sums
 * the DELETE's affected-row count across chunks.
 */

import { createMockEnv } from "../../../__mocks__/cfEnvMock";

const env = createMockEnv();

// deleteTransactions never calls the Plaid SDK directly, but the module
// pulls in a lot of adjacent sync machinery at import time — mirrors the
// zero-mock import already proven safe by plaid-sync-pagination.test.ts.
jest.mock("@/lib/db/ledger", () => ({
  ledgerForUser: jest.fn().mockImplementation(() => env.DB_LEDGER),
}));

import { deleteTransactions } from "@/lib/plaid/sync";

const USER_A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";

function idList(n: number, prefix = "plaid-tx"): string[] {
  return Array.from({ length: n }, (_, i) => `${prefix}-${i}`);
}

beforeEach(() => {
  jest.clearAllMocks();
  const stmt = env.DB_LEDGER._stmt;
  env.DB_LEDGER.prepare.mockReturnValue(stmt);
  stmt.bind.mockReturnValue(stmt);
  stmt.all.mockResolvedValue({ success: true, meta: {}, results: [] });
  // Report as many "changed" rows as ids were bound in the chunk that just
  // ran (bind args are [userId, ...chunk]), so the summed return value can
  // be checked against the true total regardless of exact chunk boundaries.
  stmt.run.mockImplementation(() => {
    const lastBind = (stmt.bind as jest.Mock).mock.calls.at(-1) as unknown[];
    const chunkSize = Math.max(0, lastBind.length - 1);
    return Promise.resolve({ success: true, meta: { changes: chunkSize } });
  });
});

describe("deleteTransactions chunking", () => {
  it("returns 0 and touches no db for an empty id list", async () => {
    const removed = await deleteTransactions(USER_A, [], env as never);
    expect(removed).toBe(0);
    expect(env.DB_LEDGER.prepare).not.toHaveBeenCalled();
  });

  it("keeps a small removed list as a single chunk (unchanged fast path)", async () => {
    const removed = await deleteTransactions(USER_A, ["plaid-tx-1", "plaid-tx-2"], env as never);
    expect(removed).toBe(2);
    // One SELECT + one DELETE — no chunking needed.
    expect(env.DB_LEDGER.prepare).toHaveBeenCalledTimes(2);
  });

  it("chunks a 250-id removed list so no single statement binds more than D1's real ~100-param cap", async () => {
    const ids = idList(250);
    const removed = await deleteTransactions(USER_A, ids, env as never);

    // Total DELETE changes summed across chunks equals every id, not just
    // the last chunk's.
    expect(removed).toBe(250);

    // Multiple SELECT+DELETE round trips actually happened (chunking, not
    // one 250-id IN-list in a single statement).
    expect((env.DB_LEDGER.prepare as jest.Mock).mock.calls.length).toBeGreaterThan(2);

    // Every prepared statement (SELECT and DELETE alike) stays comfortably
    // under D1's real ~100-bound-parameter-per-statement cap: userId (1) +
    // a chunk of plaid ids.
    for (const args of (env.DB_LEDGER._stmt.bind as jest.Mock).mock.calls) {
      expect((args as unknown[]).length).toBeLessThanOrEqual(90);
    }

    // Every SELECT/DELETE pair bound the SAME chunk of ids (sanity: the
    // WHERE predicates stay in sync across the pair).
    const sqlAndBinds = (env.DB_LEDGER.prepare as jest.Mock).mock.calls.map(
      (c, i) => ({ sql: c[0] as string, binds: (env.DB_LEDGER._stmt.bind as jest.Mock).mock.calls[i] }),
    );
    const deletes = sqlAndBinds.filter((c) => /DELETE FROM transactions/.test(c.sql));
    const selects = sqlAndBinds.filter((c) => /SELECT id FROM transactions/.test(c.sql));
    expect(deletes.length).toBe(selects.length);
    for (let i = 0; i < deletes.length; i++) {
      expect(deletes[i]!.binds).toEqual(selects[i]!.binds);
    }
  });

  it("collects internal ids across every chunk for the Vectorize cleanup, not just one chunk's", async () => {
    const ids = idList(250);
    let selectCall = 0;
    env.DB_LEDGER._stmt.all.mockImplementation(() => {
      selectCall++;
      return Promise.resolve({
        success: true, meta: {},
        results: [{ id: `internal-${selectCall}` }],
      });
    });

    const mockDeleteEmbeddings = jest.fn().mockResolvedValue(undefined);
    jest.doMock("@/lib/ai/embeddings", () => ({
      deleteTransactionEmbeddings: (...args: unknown[]) => mockDeleteEmbeddings(...args),
    }));

    await deleteTransactions(USER_A, ids, env as never);

    // waitUntil fires the embeddings cleanup fire-and-forget; flush
    // microtasks (including the dynamic import) so it has a chance to run.
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();

    expect(mockDeleteEmbeddings).toHaveBeenCalledTimes(1);
    const [calledIds] = mockDeleteEmbeddings.mock.calls[0]!;
    // Every chunk's internal id made it into the single merged call — not
    // just the ids returned by the last chunk's SELECT.
    expect(calledIds).toEqual(
      expect.arrayContaining(["internal-1", "internal-2", "internal-3"]),
    );
  });
});
