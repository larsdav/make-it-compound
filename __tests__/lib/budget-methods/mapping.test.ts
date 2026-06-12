/**
 * resolveTransactionMappings (Gap 9) — the per-transaction method-context
 * resolver behind the Vectorize embedding metadata. Covers all four methods'
 * semantics plus the no-method and unmapped cases.
 */

import { resolveTransactionMappings } from "@/lib/budget-methods/mapping";
import type { CompoundEnv } from "@/lib/db/env";

const USER = "00000000-0000-0000-0000-000000000002";

interface FakeData {
  setupMethod?: string | null;
  fixedBills?: Array<{ id: string; merchant_name: string }>;
  ledgerTxns?: Array<{ id: string; merchant: string | null }>;
  zeroBasedRows?: Array<{ id: string; transaction_id: string; name: string }>;
  fiftyRows?: Array<{ id: string; transaction_id: string; bucket: string }>;
  customRows?: Array<{ id: string; transaction_id: string; bucket_id: string }>;
  snapshotBuckets?: Array<{ id: string; name: string; archived?: boolean }>;
}

function fakeEnv(data: FakeData): CompoundEnv {
  function respond(sql: string): { first: unknown; all: unknown[] } {
    if (sql.includes("coach_connections")) return { first: null, all: [] };
    if (sql.includes("coach_settings"))    return { first: null, all: [] };
    if (sql.includes("budget_setup")) {
      if (!data.setupMethod) return { first: null, all: [] };
      return {
        first: {
          id: "s1", user_id: USER, budget_method: data.setupMethod, setup_version: 1,
          monthly_income_cents: null, method_data: "{}",
          completed_at: "2026-06-01T00:00:00Z",
          created_at: "2026-06-01T00:00:00Z", updated_at: "2026-06-01T00:00:00Z",
        },
        all: [],
      };
    }
    if (sql.includes("fixed_bills")) return { first: null, all: data.fixedBills ?? [] };
    if (sql.includes("zero_based_transaction_mappings")) return { first: null, all: data.zeroBasedRows ?? [] };
    if (sql.includes("fifty_thirty_twenty_mappings"))    return { first: null, all: data.fiftyRows ?? [] };
    if (sql.includes("custom_method_mappings"))          return { first: null, all: data.customRows ?? [] };
    if (sql.includes("custom_method_client_setup")) {
      if (!data.snapshotBuckets) return { first: null, all: [] };
      return {
        first: {
          id: "cs1", user_id: USER, template_id: "t1", updated_at: "2026-06-01T00:00:00Z",
          template_snapshot: JSON.stringify({
            template_id: "t1", name: "Coach Plan", description: null,
            snapshot_at: "2026-06-01T00:00:00Z",
            buckets: data.snapshotBuckets.map((b, i) => ({
              id: b.id, name: b.name, description: null, target_type: "untargeted",
              target_value: null, example_transactions: [], color_ramp: "teal",
              sort_order: i, archived: b.archived ?? false,
            })),
          }),
        },
        all: [],
      };
    }
    if (sql.includes("FROM transactions")) return { first: null, all: data.ledgerTxns ?? [] };
    return { first: null, all: [] };
  }
  const db = {
    prepare(sql: string) {
      return {
        bind() {
          return {
            async first() { return respond(sql).first; },
            async all()   { return { results: respond(sql).all }; },
          };
        },
      };
    },
  };
  // KV stub: the household budget-view resolution (Gap 2) inside
  // resolveClientBudgetMethod reads the household-scope cache; always-miss
  // keeps these tests on the solo path.
  const kv = { get: async () => null, put: async () => undefined, delete: async () => undefined };
  return { DB_CORE: db, DB_LEDGER: db, KV_CACHE: kv } as unknown as CompoundEnv;
}

describe("resolveTransactionMappings", () => {
  it("returns an empty map when the user has no resolved method", async () => {
    const map = await resolveTransactionMappings(fakeEnv({}), USER, ["t1", "t2"]);
    expect(map.size).toBe(0);
  });

  it("plan_ahead: fixed-bill merchant match → Fixed bills, else Day-to-day", async () => {
    const map = await resolveTransactionMappings(
      fakeEnv({
        setupMethod: "plan_ahead",
        fixedBills:  [{ id: "fb1", merchant_name: "Comcast" }],
        ledgerTxns:  [
          { id: "t1", merchant: "COMCAST" },
          { id: "t2", merchant: "Chipotle" },
        ],
      }),
      USER,
      ["t1", "t2"],
    );
    // plan_ahead is inference-only: bucketOrCategoryId stays null (not assignable).
    expect(map.get("t1")).toEqual({ method: "plan_ahead", bucketOrCategory: "Fixed bills", methodSpecificId: "fb1", bucketOrCategoryId: null });
    expect(map.get("t2")).toEqual({ method: "plan_ahead", bucketOrCategory: "Day-to-day", methodSpecificId: null, bucketOrCategoryId: null });
  });

  it("zero_based: mapped rows carry the category name; unmapped keep the method", async () => {
    const map = await resolveTransactionMappings(
      fakeEnv({
        setupMethod:   "zero_based",
        zeroBasedRows: [{ id: "m1", transaction_id: "t1", name: "Dining out" }],
      }),
      USER,
      ["t1", "t2"],
    );
    expect(map.get("t1")).toEqual(expect.objectContaining({ method: "zero_based", bucketOrCategory: "Dining out", methodSpecificId: "m1" }));
    expect(map.get("t2")).toEqual({ method: "zero_based", bucketOrCategory: null, methodSpecificId: null, bucketOrCategoryId: null });
  });

  it("fifty_thirty_twenty: bucket codes map to display labels", async () => {
    const map = await resolveTransactionMappings(
      fakeEnv({
        setupMethod: "fifty_thirty_twenty",
        fiftyRows:   [{ id: "m1", transaction_id: "t1", bucket: "savings" }],
      }),
      USER,
      ["t1"],
    );
    // bucketOrCategoryId carries the raw bucket key — the picker's value.
    expect(map.get("t1")).toEqual({ method: "fifty_thirty_twenty", bucketOrCategory: "Savings", methodSpecificId: "m1", bucketOrCategoryId: "savings" });
  });

  it("custom: bucket names resolve from the snapshot, incl. archived buckets", async () => {
    const map = await resolveTransactionMappings(
      fakeEnv({
        setupMethod:     "custom",
        snapshotBuckets: [{ id: "b1", name: "Joy fund" }, { id: "b2", name: "Old bucket", archived: true }],
        customRows: [
          { id: "m1", transaction_id: "t1", bucket_id: "b1" },
          { id: "m2", transaction_id: "t2", bucket_id: "b2" },
          { id: "m3", transaction_id: "t3", bucket_id: "gone" },
        ],
      }),
      USER,
      ["t1", "t2", "t3"],
    );
    expect(map.get("t1")?.bucketOrCategory).toBe("Joy fund");
    expect(map.get("t2")?.bucketOrCategory).toBe("Old bucket");
    expect(map.get("t3")?.bucketOrCategory).toBe("Archived bucket");
  });
});
