/**
 * resolveTransactionMappings — household split (Gap 2 §Method SPEND).
 *
 * A household shares ONE budget: method STRUCTURE (custom snapshot, plan_ahead
 * fixed bills) belongs to the budget OWNER, but a per-transaction MAPPING ROW is
 * stamped under the TRANSACTION owner (a partner's own-account spend lives under
 * the partner's user_id). This resolver must therefore look mapping rows up
 * across the whole household member set while reading structure under the owner.
 *
 * These stubs are BIND-AWARE (unlike the solo mapping.test.ts): the mapping-row
 * and snapshot stubs only return a row when the query actually scoped to that
 * row's user_id, so the tests fail against the pre-fix single-user query.
 */

import { resolveTransactionMappings } from "@/lib/budget-methods/mapping";
import type { CompoundEnv } from "@/lib/db/env";

const OWNER   = "00000000-0000-0000-0000-0000000000aa";
const PARTNER = "00000000-0000-0000-0000-0000000000bb";
const HH      = "00000000-0000-0000-0000-0000000000cc";
const TXN_P   = "11111111-1111-1111-1111-1111111111bb"; // a transaction owned by PARTNER

interface HouseholdCfg {
  /** Present → the profile resolves into this household; absent → solo. */
  household?: { ownerId: string; memberIds: string[]; ownerName?: string; setupOwners?: string[] };
  /** zero_based_transaction_mappings rows, each stamped under a member `user_id`. */
  zeroRows?: Array<{ id: string; transaction_id: string; category_id: string; name: string; user_id: string }>;
  /** custom_method_mappings rows, each stamped under a member `user_id`. */
  customRows?: Array<{ id: string; transaction_id: string; bucket_id: string; user_id: string }>;
  /** Owner of the custom snapshot + its buckets (structure read must target this id). */
  snapshotOwner?: string;
  snapshotBuckets?: Array<{ id: string; name: string }>;
}

function fakeEnv(cfg: HouseholdCfg): CompoundEnv {
  function respond(sql: string, binds: readonly unknown[]): { first: unknown; all: unknown[] } {
    // getBudgetView owner-name lookup.
    if (sql.includes("full_name FROM profiles")) {
      return { first: { full_name: cfg.household?.ownerName ?? "Owner" }, all: [] };
    }
    // getHouseholdReadScope: resolve the caller's household + owner.
    if (sql.includes("LEFT JOIN households")) {
      if (!cfg.household) return { first: null, all: [] }; // solo
      return { first: { household_id: HH, owner_id: cfg.household.ownerId }, all: [] };
    }
    // getHouseholdReadScope: expand household → member ids.
    if (sql.includes("SELECT id FROM profiles WHERE household_id")) {
      return { first: null, all: (cfg.household?.memberIds ?? []).map((id) => ({ id })) };
    }
    // getBudgetView: which members have their own active setup (rule 3 gate).
    if (sql.includes("budget_setup") && sql.includes("user_id IN")) {
      return { first: null, all: (cfg.household?.setupOwners ?? []).map((user_id) => ({ user_id })) };
    }
    // custom snapshot — bind-aware: only resolves when queried under the snapshot owner.
    if (sql.includes("custom_method_client_setup")) {
      if (!cfg.snapshotOwner || !binds.includes(cfg.snapshotOwner)) return { first: null, all: [] };
      return {
        first: {
          id: "cs1", user_id: cfg.snapshotOwner, template_id: "t1", updated_at: "2026-06-01T00:00:00Z",
          template_snapshot: JSON.stringify({
            template_id: "t1", name: "Coach Plan", description: null, snapshot_at: "2026-06-01T00:00:00Z",
            buckets: (cfg.snapshotBuckets ?? []).map((b, i) => ({
              id: b.id, name: b.name, description: null, target_type: "untargeted",
              target_value: null, example_transactions: [], color_ramp: "teal", sort_order: i, archived: false,
            })),
          }),
        },
        all: [],
      };
    }
    // Mapping rows — bind-aware: a row only surfaces when the query scoped to its owner.
    if (sql.includes("zero_based_transaction_mappings")) {
      return { first: null, all: (cfg.zeroRows ?? []).filter((r) => binds.includes(r.user_id)) };
    }
    if (sql.includes("custom_method_mappings")) {
      return { first: null, all: (cfg.customRows ?? []).filter((r) => binds.includes(r.user_id)) };
    }
    return { first: null, all: [] };
  }

  const db = {
    prepare(sql: string) {
      return {
        bind(...args: unknown[]) {
          return {
            async first() { return respond(sql, args).first; },
            async all()   { return { results: respond(sql, args).all }; },
          };
        },
      };
    },
  };
  const kv = { get: async () => null, put: async () => undefined, delete: async () => undefined };
  return { DB_CORE: db, DB_LEDGER: db, KV_CACHE: kv } as unknown as CompoundEnv;
}

describe("resolveTransactionMappings — household split", () => {
  it("resolves a partner-stamped mapping row when the display caller passes the OWNER id", async () => {
    // Display path: page/route pass methodCtx.budgetOwnerId (= OWNER). The
    // partner's own transaction has a zero_based mapping row stamped under
    // PARTNER, pointing at one of the OWNER's categories. The pre-fix
    // `m.user_id = OWNER` filter missed it (→ null); the widened
    // `m.user_id IN (OWNER, PARTNER)` finds it.
    const map = await resolveTransactionMappings(
      fakeEnv({
        household: { ownerId: OWNER, memberIds: [OWNER, PARTNER] },
        zeroRows: [
          { id: "m1", transaction_id: TXN_P, category_id: "cat1", name: "Groceries", user_id: PARTNER },
        ],
      }),
      OWNER,          // caller = budget owner (display path)
      [TXN_P],
      "zero_based",   // knownMethod, mirroring the page/route callers
    );
    expect(map.get(TXN_P)).toEqual(
      expect.objectContaining({ method: "zero_based", bucketOrCategory: "Groceries", methodSpecificId: "m1", bucketOrCategoryId: "cat1" }),
    );
  });

  it("reads custom STRUCTURE under the budget owner while finding the partner-stamped row (sync caller passes the partner id)", async () => {
    // Sync/embedding path: caller passes the TRANSACTION owner (PARTNER, who has
    // no setup — partner view). The mapping row is under PARTNER, but the bucket
    // NAME must come from the OWNER's snapshot. Pre-fix the snapshot was read
    // under PARTNER (none) → "Archived bucket"; the owner-pinned read resolves
    // the real bucket name.
    const map = await resolveTransactionMappings(
      fakeEnv({
        household: { ownerId: OWNER, memberIds: [OWNER, PARTNER], setupOwners: [OWNER], ownerName: "Owner" },
        snapshotOwner: OWNER,
        snapshotBuckets: [{ id: "b1", name: "Joy fund" }],
        customRows: [
          { id: "m1", transaction_id: TXN_P, bucket_id: "b1", user_id: PARTNER },
        ],
      }),
      PARTNER,        // caller = transaction owner (sync path)
      [TXN_P],
      "custom",
    );
    expect(map.get(TXN_P)).toEqual(
      expect.objectContaining({ method: "custom", bucketOrCategory: "Joy fund", methodSpecificId: "m1", bucketOrCategoryId: "b1" }),
    );
  });

  it("solo user is unchanged: the member set collapses to the caller and their own row resolves", async () => {
    const map = await resolveTransactionMappings(
      fakeEnv({
        // no household → solo scope [OWNER]
        zeroRows: [
          { id: "m1", transaction_id: "t-solo", category_id: "cat9", name: "Dining out", user_id: OWNER },
        ],
      }),
      OWNER,
      ["t-solo"],
      "zero_based",
    );
    expect(map.get("t-solo")).toEqual(
      expect.objectContaining({ method: "zero_based", bucketOrCategory: "Dining out", methodSpecificId: "m1", bucketOrCategoryId: "cat9" }),
    );
  });

  it("does NOT resolve a mapping row that belongs to a user outside the household", async () => {
    // Guard: widening to the member set must not leak a stranger's row. A row
    // stamped under a non-member id is never bound, so it stays unmapped.
    const OUTSIDER = "99999999-9999-9999-9999-999999999999";
    const map = await resolveTransactionMappings(
      fakeEnv({
        household: { ownerId: OWNER, memberIds: [OWNER, PARTNER] },
        zeroRows: [
          { id: "m1", transaction_id: TXN_P, category_id: "cat1", name: "Groceries", user_id: OUTSIDER },
        ],
      }),
      OWNER,
      [TXN_P],
      "zero_based",
    );
    expect(map.get(TXN_P)).toEqual({ method: "zero_based", bucketOrCategory: null, methodSpecificId: null, bucketOrCategoryId: null });
  });
});
