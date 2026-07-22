/**
 * Tests for the dormant-account pruning sweep (src/workers/cron/dormant-accounts.ts).
 *
 * Cost/safety invariants under test:
 *   • DETECT-ONLY by default — candidates are surfaced to plaid_orphaned_items
 *     but NO warning email is sent and nothing is disconnected.
 *   • ACTION mode (PLAID_DORMANT_PRUNE_ENABLED='true') ALSO enqueues a one-time
 *     reconnect-warning email, KV-deduped so it never re-warns during the grace.
 *   • No candidates → no surfacing, no email (cheap no-op).
 */

import { runDormantAccountSweep, type DormantAccountsEnv } from "@/src/workers/cron/dormant-accounts";

jest.mock("@/lib/analytics/metric", () => ({ writeMetric: jest.fn() }));

interface MockStmt {
  bind:  jest.Mock;
  all:   jest.Mock;
  run:   jest.Mock;
  first: jest.Mock;
}

function makeStmt(): MockStmt {
  const stmt: MockStmt = {
    bind:  jest.fn(),
    all:   jest.fn().mockResolvedValue({ results: [], success: true, meta: {} }),
    run:   jest.fn().mockResolvedValue({ success: true, meta: { changes: 1 } }),
    first: jest.fn().mockResolvedValue(null),
  };
  stmt.bind.mockReturnValue(stmt);
  return stmt;
}

function makeEnv(over: Partial<DormantAccountsEnv> = {}) {
  const stmt = makeStmt();
  const db = { prepare: jest.fn(() => stmt), _stmt: stmt };
  const kv = { get: jest.fn().mockResolvedValue(null), put: jest.fn().mockResolvedValue(undefined) };
  const queue = { send: jest.fn().mockResolvedValue(undefined) };
  const env = {
    DB_CORE: db,
    KV_CACHE: kv,
    EMAIL_QUEUE: queue,
    ...over,
  } as unknown as DormantAccountsEnv;
  return { env, db, stmt, kv, queue };
}

const CANDIDATES = [
  { plaid_item_id: "item-ext-1", internal_id: "row-1", user_id: "user-1", requires_reauth_at: "2026-01-01T00:00:00Z" },
  { plaid_item_id: "item-ext-2", internal_id: "row-2", user_id: "user-2", requires_reauth_at: "2026-01-02T00:00:00Z" },
];

describe("runDormantAccountSweep", () => {
  it("DETECT-ONLY by default: surfaces candidates, sends NO email", async () => {
    const { env, stmt, queue } = makeEnv();
    stmt.all.mockResolvedValueOnce({ results: CANDIDATES, success: true, meta: {} });

    const res = await runDormantAccountSweep(env);

    expect(res.actionMode).toBe(false);
    expect(res.detected).toBe(2);
    expect(res.surfaced).toBe(2);
    expect(res.warned).toBe(0);
    expect(queue.send).not.toHaveBeenCalled();
    // Each candidate inserted into plaid_orphaned_items as 'dormant_reauth'.
    const insertSql = stmt.bind.mock.calls.length;
    expect(insertSql).toBeGreaterThanOrEqual(2);
  });

  it("ACTION mode warns each candidate once and dedups via KV", async () => {
    const { env, stmt, queue, kv } = makeEnv({ PLAID_DORMANT_PRUNE_ENABLED: "true" });
    stmt.all.mockResolvedValueOnce({ results: CANDIDATES, success: true, meta: {} });

    const res = await runDormantAccountSweep(env);

    expect(res.actionMode).toBe(true);
    expect(res.warned).toBe(2);
    expect(queue.send).toHaveBeenCalledTimes(2);
    // Reuses the reconnect-prompt email type with a grace window.
    expect(queue.send).toHaveBeenCalledWith(
      expect.objectContaining({ type: "bank_disconnect_warning", userId: "user-1", reason: "dormant_reauth" }),
    );
    // A warn key is written per item so the next run won't re-warn.
    expect(kv.put).toHaveBeenCalledTimes(2);
  });

  it("ACTION mode skips the email when the item was already warned (KV hit)", async () => {
    const { env, stmt, queue, kv } = makeEnv({ PLAID_DORMANT_PRUNE_ENABLED: "true" });
    stmt.all.mockResolvedValueOnce({ results: [CANDIDATES[0]], success: true, meta: {} });
    kv.get.mockResolvedValue("2026-06-01T00:00:00Z"); // already warned

    const res = await runDormantAccountSweep(env);

    expect(res.surfaced).toBe(1);  // still surfaced for admin
    expect(res.warned).toBe(0);    // but not re-warned
    expect(queue.send).not.toHaveBeenCalled();
  });

  it("no candidates → clean no-op", async () => {
    const { env, queue, stmt } = makeEnv();
    const res = await runDormantAccountSweep(env);
    expect(res.detected).toBe(0);
    expect(res.surfaced).toBe(0);
    expect(queue.send).not.toHaveBeenCalled();
    // Only the candidate SELECT ran — no orphan inserts.
    expect(stmt.run).not.toHaveBeenCalled();
  });
});
