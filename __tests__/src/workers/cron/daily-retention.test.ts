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

    // plaid_item_errors left this list 2026-07-01 — the table was dropped
    // (migration 0116; its only writer, the dead error-classifier, was
    // deleted earlier the same day).
    const EXPECT: Array<[Call[], string, string]> = [
      [core,  "notification_log",            "sent_at"],
      [core,  "weekly_wins",                 "created_at"],
      [core,  "budget_health_scores",        "created_at"],
      // user_activity_days joined 2026-07-09 (migration 0128) — the day-level
      // engagement ledger keeps the same 2-year window as the score/wins
      // history it joins against.
      [core,  "user_activity_days",          "first_seen_at"],
      // active_sessions + ops_counters joined 2026-07-10 (perf audit) —
      // migration 0008's comment promised a nightly sweep that was never
      // built; ops_counters (migration 0134) documents this exact window.
      [core,  "active_sessions",             "last_active_at"],
      [core,  "ops_counters",                "updated_at"],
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

    // Exactly the eight sweeps, routed correctly (no cross-DB leakage; the
    // audit DB no longer has a retention row here — its audit_log/webhook
    // sweeps live in the archive functions, not cleanupLogs).
    expect(core).toHaveLength(6);
    expect(audit).toHaveLength(0);
    expect(cache).toHaveLength(2);
  });

  it("continues pruning other tables when one DELETE throws", async () => {
    env.DB_CORE._stmt.run.mockRejectedValueOnce(new Error("d1 unavailable"));
    await expect(cleanupLogs(env as unknown as Parameters<typeof cleanupLogs>[0])).resolves.toBeUndefined();
    // The remaining core + cache sweeps still ran despite the failure.
    expect(core.length + cache.length).toBe(8);
  });
});
