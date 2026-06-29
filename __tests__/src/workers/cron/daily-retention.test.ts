/**
 * Retention sweep (cleanupLogs) — bounds the append-only log/audit tables that
 * previously grew unbounded toward the 10 GB D1 cap (SQL-3/4/8, 2026-06-29).
 *
 * Guards: every table is pruned on the RIGHT timestamp column, routed to the
 * RIGHT database (core / audit / cache), with a bound ISO cutoff. A wrong
 * column name would make the DELETE throw at runtime (silent no-prune).
 */

import { createMockEnv } from "../../../../__mocks__/cfEnvMock";
import { cleanupLogs } from "@/src/workers/cron/daily";

type Call = { sql: string; bindings: unknown[] };

function wire(db: ReturnType<typeof createMockEnv>["DB_CORE"], sink: Call[]) {
  const stmt = db._stmt;
  let last: Call = { sql: "", bindings: [] };
  db.prepare.mockImplementation((sql: string) => { last = { sql, bindings: [] }; return stmt; });
  stmt.bind.mockImplementation((...args: unknown[]) => { last.bindings = args; sink.push(last); return stmt; });
  stmt.run.mockResolvedValue({ success: true, meta: { changes: 3 } });
}

describe("cleanupLogs retention sweep", () => {
  const env = createMockEnv();
  const core: Call[] = [];
  const audit: Call[] = [];
  const cache: Call[] = [];

  beforeEach(() => {
    jest.clearAllMocks();
    core.length = audit.length = cache.length = 0;
    wire(env.DB_CORE, core);
    wire(env.DB_AUDIT, audit);
    wire(env.DB_CACHE, cache);
  });

  it("prunes each table on the correct column + database with a bound cutoff", async () => {
    await cleanupLogs(env as unknown as Parameters<typeof cleanupLogs>[0]);

    const EXPECT: Array<[Call[], string, string]> = [
      [core,  "notification_log",            "sent_at"],
      [core,  "weekly_wins",                 "created_at"],
      [core,  "budget_health_scores",        "created_at"],
      [audit, "plaid_item_errors",           "created_at"],
      [cache, "merchant_intelligence_audit", "called_at"],
      [cache, "fund_metrics_audit",          "called_at"],
    ];

    for (const [sink, table, column] of EXPECT) {
      const call = sink.find((c) => new RegExp(`DELETE FROM ${table} WHERE ${column} < \\?`).test(c.sql));
      expect(call).toBeDefined();
      // A single bound ISO cutoff — never an interpolated date.
      expect(call!.bindings).toHaveLength(1);
      expect(String(call!.bindings[0])).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    }

    // Exactly the six sweeps, routed correctly (no cross-DB leakage).
    expect(core).toHaveLength(3);
    expect(audit).toHaveLength(1);
    expect(cache).toHaveLength(2);
  });

  it("continues pruning other tables when one DELETE throws", async () => {
    env.DB_AUDIT._stmt.run.mockRejectedValueOnce(new Error("d1 unavailable"));
    await expect(cleanupLogs(env as unknown as Parameters<typeof cleanupLogs>[0])).resolves.toBeUndefined();
    // core + cache sweeps still ran despite the audit failure.
    expect(core.length + cache.length).toBe(5);
  });
});
