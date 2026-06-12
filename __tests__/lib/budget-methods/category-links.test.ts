/**
 * Ledger-category→bucket links (migration 0098) — the single-dropdown
 * unification. Covers the lazy-pass matcher (applyCategoryLinks), the
 * category-change hook (applyCategoryLinkForTransaction), and the
 * link-creation back-apply's unmapped-only filter.
 */

import {
  applyCategoryLinks,
  applyCategoryLinkForTransaction,
  dbBackApplyCategoryLink,
} from "@/lib/budget-methods/category-links";
import type { CompoundEnv } from "@/lib/db/env";
import type { D1Queryable } from "@/lib/db/server-session";

const USER = "00000000-0000-0000-0000-000000000002";
const CAT_DINING = "00000000-0000-0000-0000-00000000c001";
const CAT_FUEL   = "00000000-0000-0000-0000-00000000c002";
const ENV_EATING = "00000000-0000-0000-0000-00000000e001";
const ENV_GAS    = "00000000-0000-0000-0000-00000000e002";

interface FakeData {
  setupMethod?: string | null;
  links?: Array<{ category_id: string; target_id: string }>;
  /** Rows for `FROM transactions` reads: id + category_id (+ extras). */
  ledgerTxns?: Array<{ id: string; category_id: string | null }>;
  envelopes?: Array<{ id: string; name: string }>;
  /** Existing envelope mapping rows (transaction_id + envelope_id). */
  envelopeMappings?: Array<{ transaction_id: string; envelope_id: string }>;
}

interface Executed {
  sql: string;
  binds: unknown[];
}

function fakeDbs(data: FakeData): { env: CompoundEnv; core: D1Queryable; executed: Executed[] } {
  const executed: Executed[] = [];

  function respond(sql: string, binds: unknown[]): { first: unknown; all: unknown[] } {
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
    if (sql.includes("method_category_links")) return { first: null, all: data.links ?? [] };
    if (sql.includes("method_bucket_target_links")) return { first: null, all: [] };
    if (sql.includes("envelope_buckets")) return { first: null, all: data.envelopes ?? [] };
    if (sql.includes("envelope_transaction_mappings")) {
      const rows = data.envelopeMappings ?? [];
      // Prior-assignment read binds (user, transactionId); the back-apply
      // unmapped filter binds (user, ...txnIds).
      const first = rows.find((m) => m.transaction_id === binds[1]) ?? null;
      return {
        first: first ? { target: first.envelope_id, ...first } : null,
        all: rows,
      };
    }
    if (sql.includes("FROM transactions")) {
      return {
        first: null,
        all: (data.ledgerTxns ?? []).map((t) => ({
          ...t,
          plaid_transaction_id: null, amount_cents: 1000, pending: 0,
          merchant: "MERCHANT", merchant_entity_id: null, counterparty_entity_id: null,
        })),
      };
    }
    return { first: null, all: [] };
  }

  function stmt(sql: string) {
    return {
      bind(...binds: unknown[]) {
        return {
          async first() { return respond(sql, binds).first; },
          async all()   { return { results: respond(sql, binds).all }; },
          async run()   {
            executed.push({ sql, binds });
            return { meta: { changes: 1 } };
          },
        };
      },
    };
  }

  const db = {
    prepare: stmt,
    async batch(stmts: Array<{ first: () => Promise<unknown>; run?: () => Promise<unknown> }>) {
      // dbInsertAi* pass bound statements built by prepare().bind() — run each.
      for (const s of stmts) {
        const runnable = s as unknown as { run?: () => Promise<unknown> };
        if (runnable.run) await runnable.run();
      }
      return [];
    },
  };
  const kv = { get: async () => null, put: async () => undefined, delete: async () => undefined };
  const env = { DB_CORE: db, DB_LEDGER: db, KV_CACHE: kv } as unknown as CompoundEnv;
  return { env, core: db as unknown as D1Queryable, executed };
}

describe("applyCategoryLinks (lazy pass)", () => {
  it("matches unmapped transactions by ledger category and skips dead targets", async () => {
    const { env } = fakeDbs({
      links: [
        { category_id: CAT_DINING, target_id: ENV_EATING },
        { category_id: CAT_FUEL,   target_id: "deleted-envelope" },
      ],
      ledgerTxns: [
        { id: "t1", category_id: CAT_DINING },
        { id: "t2", category_id: CAT_FUEL },
        { id: "t3", category_id: null },
      ],
    });
    const matches = await applyCategoryLinks(
      env, USER, "envelope",
      [{ id: "t1" }, { id: "t2" }, { id: "t3" }],
      new Set([ENV_EATING, ENV_GAS]), // "deleted-envelope" is not live
    );
    expect(matches).toEqual([{ transactionId: "t1", targetId: ENV_EATING }]);
  });

  it("returns [] when there are no links or no valid targets", async () => {
    const { env } = fakeDbs({ links: [] });
    expect(await applyCategoryLinks(env, USER, "envelope", [{ id: "t1" }], new Set([ENV_EATING]))).toEqual([]);
    const { env: env2 } = fakeDbs({ links: [{ category_id: CAT_DINING, target_id: ENV_EATING }] });
    expect(await applyCategoryLinks(env2, USER, "envelope", [{ id: "t1" }], new Set())).toEqual([]);
  });
});

describe("applyCategoryLinkForTransaction (category-change hook)", () => {
  it("writes the linked mapping as source='rule' and returns the target name", async () => {
    const { env, core, executed } = fakeDbs({
      setupMethod: "envelope",
      links:       [{ category_id: CAT_DINING, target_id: ENV_EATING }],
      envelopes:   [{ id: ENV_EATING, name: "Eating out" }, { id: ENV_GAS, name: "Gas" }],
    });
    const res = await applyCategoryLinkForTransaction(env, core, USER, "t1", CAT_DINING);
    expect(res).toEqual({ method: "envelope", targetId: ENV_EATING, targetName: "Eating out" });
    const upsert = executed.find((e) => e.sql.includes("INSERT") && e.sql.includes("envelope_transaction_mappings"));
    expect(upsert).toBeDefined();
    expect(upsert!.binds).toContain("rule");
  });

  it("is a no-op for an unlinked category, a dead target, or a non-mapping method", async () => {
    // Unlinked category
    const a = fakeDbs({
      setupMethod: "envelope",
      links:       [{ category_id: CAT_DINING, target_id: ENV_EATING }],
      envelopes:   [{ id: ENV_EATING, name: "Eating out" }],
    });
    expect(await applyCategoryLinkForTransaction(a.env, a.core, USER, "t1", CAT_FUEL)).toBeNull();
    expect(a.executed).toHaveLength(0);

    // Linked, but the envelope was soft-deleted (not in the live list)
    const b = fakeDbs({
      setupMethod: "envelope",
      links:       [{ category_id: CAT_DINING, target_id: ENV_EATING }],
      envelopes:   [{ id: ENV_GAS, name: "Gas" }],
    });
    expect(await applyCategoryLinkForTransaction(b.env, b.core, USER, "t1", CAT_DINING)).toBeNull();
    expect(b.executed).toHaveLength(0);

    // PYF has no mapping layer at all
    const c = fakeDbs({ setupMethod: "pay_yourself_first" });
    expect(await applyCategoryLinkForTransaction(c.env, c.core, USER, "t1", CAT_DINING)).toBeNull();
  });
});

describe("dbBackApplyCategoryLink", () => {
  it("fills only UNMAPPED current-month transactions of the category", async () => {
    const { env, core, executed } = fakeDbs({
      ledgerTxns: [
        { id: "t1", category_id: CAT_DINING },
        { id: "t2", category_id: CAT_DINING }, // already mapped → skipped
      ],
      envelopeMappings: [{ transaction_id: "t2", envelope_id: ENV_GAS }],
    });
    const written = await dbBackApplyCategoryLink(env, core, USER, "envelope", CAT_DINING, ENV_EATING);
    expect(written).toEqual(["t1"]);
    const inserts = executed.filter((e) => e.sql.includes("envelope_transaction_mappings"));
    expect(inserts).toHaveLength(1);
    expect(inserts[0]!.binds).toContain("t1");
  });

  it("returns [] when the category has no transactions this month", async () => {
    const { env, core } = fakeDbs({ ledgerTxns: [] });
    expect(await dbBackApplyCategoryLink(env, core, USER, "envelope", CAT_DINING, ENV_EATING)).toEqual([]);
  });
});
