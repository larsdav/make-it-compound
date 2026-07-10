/**
 * Tests for lib/lifecycle/data-export.ts — throttling + CSV/JSON generator.
 *
 * The generator iterates a fixed table list across DB_CORE + DB_LEDGER. We
 * drive each `.all()` call by table-name lookup against the SQL.
 */

import { createMockEnv } from "../../../__mocks__/cfEnvMock";

const env = createMockEnv();

jest.mock("@/lib/cf-context", () => ({
  getEnv:      () => env,
  getEnvAsync: () => Promise.resolve(env),
}));

jest.mock("@/lib/email", () => ({
  sendDataExportEmail: jest.fn(async () => undefined),
}));

jest.mock("@/lib/audit", () => ({ auditAction: jest.fn() }));

import { requestDataExport, generateExport, processNextExport } from "@/lib/lifecycle/data-export";
import { auditAction } from "@/lib/audit";

let existingExportRow: { id: string } | null = null;
let tableRows: Record<string, Record<string, unknown>[]> = {};
let staleExportRows: Record<string, unknown>[] = [];

beforeEach(() => {
  jest.clearAllMocks();
  existingExportRow = null;
  tableRows = {};
  staleExportRows = [];

  function wireDb(db: typeof env.DB_CORE) {
    const stmt = db._stmt;
    let lastSql = "";
    db.prepare.mockImplementation((sql: string) => {
      lastSql = sql;
      return stmt;
    });
    stmt.bind.mockReturnValue(stmt);
    stmt.first.mockImplementation(async () => {
      if (lastSql.includes("FROM data_exports") && lastSql.includes("status IN ('pending'")) return existingExportRow;
      return null;
    });
    stmt.all.mockImplementation(async () => {
      // The stale-processing recovery sweep in processNextExport.
      if (lastSql.includes("FROM data_exports") && lastSql.includes("status = 'processing'")) {
        return { results: staleExportRows, meta: {}, success: true };
      }
      // Pull the table name from "FROM <table>" in the SQL.
      const m = lastSql.match(/FROM\s+(\w+)/);
      const table = m?.[1] ?? "";
      return { results: tableRows[table] ?? [], meta: {}, success: true };
    });
    stmt.run.mockResolvedValue({ success: true, meta: { changes: 1 } });
  }
  wireDb(env.DB_CORE);
  wireDb(env.DB_LEDGER);
});

describe("requestDataExport", () => {
  it("inserts a pending row when none exists", async () => {
    existingExportRow = null;
    const r = await requestDataExport("user-1", "a@b.co", "json");
    expect(r.ok).toBe(true);
    const inserted = (env.DB_CORE.prepare.mock.calls as unknown as Array<[string]>).some((c) =>
      c[0].includes("INSERT INTO data_exports"),
    );
    expect(inserted).toBe(true);
  });

  it("refuses when a pending export already exists", async () => {
    existingExportRow = { id: "exp-prev" };
    const r = await requestDataExport("user-1", "a@b.co", "csv");
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason).toBe("too_many_pending");
  });
});

describe("generateExport", () => {
  it("produces valid JSON containing every table label", async () => {
    tableRows = {
      profiles:     [{ id: "u1", full_name: "Ada" }],
      transactions: [{ id: "t1", amount_cents: 1234 }],
    };
    const r = await generateExport("user-1", "json");
    const parsed = JSON.parse(new TextDecoder().decode(r.bytes));
    expect(parsed.user_id).toBe("user-1");
    expect(parsed.tables.profile[0].full_name).toBe("Ada");
    expect(parsed.tables.transactions[0].amount_cents).toBe(1234);
    expect(r.rowCounts.profile).toBe(1);
    expect(r.rowCounts.transactions).toBe(1);
    expect(r.totalRows).toBe(2);
  });

  it("produces CSV with labelled blocks and escaped cells", async () => {
    tableRows = {
      profiles:     [{ id: "u1", full_name: 'O"Hare, "edge"' }],
      transactions: [{ id: "t1", name: "Multi\nline" }],
    };
    const r = await generateExport("user-1", "csv");
    const csv = new TextDecoder().decode(r.bytes);

    expect(csv).toContain("# profile");
    expect(csv).toContain("# transactions");
    expect(csv).toMatch(/"O""Hare, ""edge"""/);
    expect(csv).toMatch(/"Multi\nline"/);
  });

  it("emits (no rows) markers for empty tables", async () => {
    tableRows = {};
    const r = await generateExport("user-1", "csv");
    const csv = new TextDecoder().decode(r.bytes);
    expect(csv.match(/\(no rows\)/g)?.length ?? 0).toBeGreaterThan(0);
    expect(r.totalRows).toBe(0);
  });

  // Audit 2026-07-01 TXN-3: spreadsheet formula injection. STRING fields
  // starting with '=', '+', '-', '@', tab, or CR are neutralized with a
  // leading apostrophe; NUMBER fields (negative cents) must stay raw
  // numerics so the sheet still parses them.
  it("neutralizes formula-leading string cells but keeps negative numbers numeric", async () => {
    tableRows = {
      transactions: [
        {
          id: "t1",
          name: "=HYPERLINK(\"http://evil.test\")",
          notes: "@cmd",
          merchant_name: "-MID(A1,1,9)",
          amount_cents: -1234,
        },
        { id: "t2", name: "+SUM(1,2)", notes: "\ttabbed", merchant_name: "safe", amount_cents: 5678 },
      ],
    };
    const r = await generateExport("user-1", "csv");
    const csv = new TextDecoder().decode(r.bytes);

    // Dangerous leading chars on string fields → apostrophe-prefixed.
    expect(csv).toContain("'=HYPERLINK(\"\"http://evil.test\"\")");
    expect(csv).toContain("'@cmd");
    expect(csv).toContain("'-MID(A1,1,9)");
    expect(csv).toContain("'+SUM(1,2)");
    expect(csv).toContain("'\ttabbed");

    // Numeric fields untouched — the negative amount keeps its raw form.
    expect(csv).toContain("-1234");
    expect(csv).not.toContain("'-1234");
    expect(csv).toContain("5678");
  });

  it("only returns columns the spec asked for (no access_token_encrypted)", async () => {
    tableRows = {
      plaid_items: [{ id: "pi-1", item_id: "plaid-1", institution_name: "Chase" }],
    };
    const r = await generateExport("user-1", "json");
    const parsed = JSON.parse(new TextDecoder().decode(r.bytes));
    const row = parsed.tables.plaid_items[0];
    expect(row.item_id).toBe("plaid-1");
    expect(row.access_token_encrypted).toBeUndefined();
  });

  // Regression (COMP-3, 2026-06-29): the GDPR self-serve export must cover
  // EVERY owned-data table. These post-Sprint-5 user-keyed tables were shipped
  // without an export entry — a Subject Access Request silently omitted them.
  // If you add a new user-keyed table, add it to data-export.ts AND here.
  it("queries every post-Sprint-5 user-keyed table (no silent SAR omission)", async () => {
    await generateExport("user-1", "json");
    const sqls = [
      ...(env.DB_CORE.prepare.mock.calls as unknown as Array<[string]>),
      ...(env.DB_LEDGER.prepare.mock.calls as unknown as Array<[string]>),
    ].map((c) => c[0]);

    const REQUIRED = [
      "pay_schedules",
      "planned_cashflow_events",
      "recurring_overrides",
      "recurring_streams",
      "envelope_buckets",
      "envelope_ledger",
      "envelope_transaction_mappings",
      "method_mapping_rules",
      "method_category_links",
      "merchant_automap_overrides",
    ];
    for (const table of REQUIRED) {
      expect(sqls.some((s) => new RegExp(`FROM\\s+${table}\\b`).test(s))).toBe(true);
    }
  });

  it("pulls recurring_streams from the LEDGER db, not core", async () => {
    await generateExport("user-1", "json");
    const ledgerSqls = (env.DB_LEDGER.prepare.mock.calls as unknown as Array<[string]>).map((c) => c[0]);
    expect(ledgerSqls.some((s) => /FROM\s+recurring_streams\b/.test(s))).toBe(true);
    const coreSqls = (env.DB_CORE.prepare.mock.calls as unknown as Array<[string]>).map((c) => c[0]);
    expect(coreSqls.some((s) => /FROM\s+recurring_streams\b/.test(s))).toBe(false);
  });
});

// Regression (2026-07-10): a data_exports row orphaned in 'processing' — the
// worker died / the cron connection was severed AFTER the claim but BEFORE the
// catch could reset it to 'pending' — had NO recovery path: claimNextExportJob
// only claims 'pending' rows and the every-30-min reconciliation sweeper only
// covers transactions_sync_queue. processNextExport now self-heals its own
// queue at the top of every drain.
describe("processNextExport — stale 'processing' recovery", () => {
  function staleUpdateBinds(): Array<[string, string, string]> {
    return (env.DB_CORE._stmt.bind.mock.calls as unknown as Array<[string, string, string]>)
      .filter((c) => c[1] === "stale_processing_reset");
  }

  it("requeues a stale processing row back to pending (attempts remaining)", async () => {
    staleExportRows = [{ id: "exp-stale", user_id: "u1", format: "json", attempts: 1 }];
    const r = await processNextExport(5);

    expect(r.staleReset).toBe(1);
    const binds = staleUpdateBinds();
    expect(binds).toHaveLength(1);
    expect(binds[0]?.[0]).toBe("pending");
    expect(binds[0]?.[2]).toBe("exp-stale");
    expect(auditAction).not.toHaveBeenCalled();
  });

  it("dead-letters a stale row whose attempts are exhausted, with an audit row", async () => {
    staleExportRows = [{ id: "exp-dead", user_id: "u2", format: "csv", attempts: 3 }];
    const r = await processNextExport(5);

    expect(r.staleReset).toBe(1);
    const binds = staleUpdateBinds();
    expect(binds).toHaveLength(1);
    expect(binds[0]?.[0]).toBe("dead_letter");
    expect(binds[0]?.[2]).toBe("exp-dead");
    expect(auditAction).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "data_export.failed",
        resourceId: "exp-dead",
        success: false,
        metadata: expect.objectContaining({ dead_lettered: true, error: "stale_processing_reset" }),
      }),
    );
  });

  it("reports zero and drains nothing when the queue is clean", async () => {
    const r = await processNextExport(5);
    expect(r.staleReset).toBe(0);
    expect(r.drained).toBe(0);
    expect(staleUpdateBinds()).toHaveLength(0);
  });
});
