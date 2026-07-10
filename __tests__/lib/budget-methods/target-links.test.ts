/**
 * Bucket → goal/debt links (migration 0099) — the apply/reverse engine in
 * lib/budget-methods/target-links.ts. Stateful fake-D1: tracks links, debts,
 * goals, both ledger tables (with the shared source_transaction_id UNIQUE
 * from migration 0057), and ledger transactions, so the tests pin the END
 * STATE (balances + ledger rows), not just call shapes.
 *
 * resolveLinkAmount's math is pinned in __tests__/lib/transaction-links.test.ts
 * — these tests cover the wiring, idempotency, reversal, and the
 * merchant-link collision (applied_via discriminator).
 */

import {
  applyBucketLink,
  applyBucketLinksAfterSync,
  applyBucketLinksForNewMappings,
  backApplyBucketLinkOnCreate,
  dbDeactivateBucketLink,
  dbUpsertBucketLink,
  handleBucketMappingChange,
  handleBucketRemap,
  reverseBucketLinkApplication,
  type BucketTargetLink,
} from "@/lib/budget-methods/target-links";
import type { CompoundEnv } from "@/lib/db/env";

const USER = "00000000-0000-0000-0000-000000000001";

interface LinkRow {
  id: string; user_id: string; method: string; bucket_id: string;
  target_kind: "debt" | "goal"; target_id: string;
  apply_mode: string; fixed_amount_cents: number | null; active: number;
}
interface LedgerRow {
  id: string; target_id: string; amount_cents: number;
  source_transaction_id: string; applied_via: string | null;
}

interface State {
  links: LinkRow[];
  debts: Map<string, { balance_cents: number; apr_basis_points: number; account_id: string | null }>;
  goals: Map<string, { current_amount_cents: number; account_id: string | null }>;
  debtPayments: LedgerRow[];
  goalContribs: LedgerRow[];
  txns: Map<string, { plaid_transaction_id: string | null; amount_cents: number; pending: number; date?: string }>;
  envelopeMappings: Array<{ transaction_id: string; envelope_id: string }>;
  /** Every SQL string executed — lets the remap tests pin the N+1 fix. */
  queries: string[];
}

function emptyState(): State {
  return {
    links: [], debts: new Map(), goals: new Map(),
    debtPayments: [], goalContribs: [], txns: new Map(),
    envelopeMappings: [],
    queries: [],
  };
}

function fakeEnv(state: State): CompoundEnv {
  function exec(sql: string, args: unknown[]): { first: unknown; all: unknown[]; changes: number } {
    state.queries.push(sql);
    // ── method_bucket_target_links ──────────────────────────────────────────
    if (sql.includes("SELECT DISTINCT method FROM method_bucket_target_links")) {
      const [userId] = args as [string];
      const methods = [...new Set(state.links.filter((l) => l.user_id === userId && l.active === 1).map((l) => l.method))];
      return { first: null, all: methods.map((m) => ({ method: m })), changes: 0 };
    }
    if (sql.includes("SELECT 1 AS one FROM method_bucket_target_links")) {
      const [userId, method] = args as [string, string];
      const hit = state.links.some((l) => l.user_id === userId && l.method === method && l.active === 1);
      return { first: hit ? { one: 1 } : null, all: [], changes: 0 };
    }
    if (sql.includes("FROM method_bucket_target_links") && sql.includes("bucket_id IN")) {
      const [userId, method, ...bucketIds] = args as [string, string, ...string[]];
      const rows = state.links.filter(
        (l) => l.user_id === userId && l.method === method && l.active === 1 && bucketIds.includes(l.bucket_id),
      );
      return { first: rows[0] ?? null, all: rows, changes: 0 };
    }
    if (sql.includes("FROM method_bucket_target_links l")) {
      // name-joined summary read — not exercised here
      return { first: null, all: [], changes: 0 };
    }
    if (sql.includes("FROM method_bucket_target_links")) {
      const [userId, method] = args as [string, string];
      const rows = state.links.filter((l) => l.user_id === userId && l.method === method && l.active === 1);
      return { first: rows[0] ?? null, all: rows, changes: 0 };
    }
    if (sql.includes("UPDATE method_bucket_target_links")) {
      const [userId, method, bucketId] = args as [string, string, string];
      let changes = 0;
      for (const l of state.links) {
        if (l.user_id === userId && l.method === method && l.bucket_id === bucketId && l.active === 1) {
          l.active = 0; changes++;
        }
      }
      return { first: null, all: [], changes };
    }
    if (sql.includes("INSERT INTO method_bucket_target_links")) {
      const [id, userId, method, bucketId, targetKind, targetId, applyMode, fixedAmountCents] =
        args as [string, string, string, string, "debt" | "goal", string, string, number | null];
      state.links.push({
        id, user_id: userId, method, bucket_id: bucketId, target_kind: targetKind,
        target_id: targetId, apply_mode: applyMode, fixed_amount_cents: fixedAmountCents, active: 1,
      });
      return { first: null, all: [], changes: 1 };
    }

    // ── ledger transactions ─────────────────────────────────────────────────
    if (sql.includes("date >=")) {
      // backApplyBucketLinkOnCreate's current-month posted-outflow filter.
      // args = [ownerId, monthStart] (2026-07-10: month-bounded-first reshape
      // fetches EVERY in-month posted outflow, no id filter — reversed from
      // the prior "fetch the bucket's lifetime mappings, then id-filter this
      // chunk" shape, which bound a trailing id chunk here). Txns with no
      // date count as in-month.
      const [, monthStart] = args as [string, string];
      const rows: Array<{ id: string; plaid_transaction_id: string | null; amount_cents: number; pending: number }> = [];
      for (const [id, t] of state.txns) {
        if (t.pending !== 0 || t.amount_cents <= 0) continue;
        if ((t.date ?? "2999-01-01") < monthStart) continue;
        rows.push({ id, plaid_transaction_id: t.plaid_transaction_id, amount_cents: t.amount_cents, pending: t.pending });
      }
      return { first: rows[0] ?? null, all: rows, changes: 0 };
    }
    if (sql.includes("plaid_transaction_id IN")) {
      const [, ...plaidIds] = args as [string, ...string[]];
      const rows: Array<{ id: string }> = [];
      for (const [id, t] of state.txns) {
        if (t.pending === 0 && t.plaid_transaction_id && plaidIds.includes(t.plaid_transaction_id)) {
          rows.push({ id });
        }
      }
      return { first: rows[0] ?? null, all: rows, changes: 0 };
    }
    if (sql.includes("FROM transactions") && sql.includes("id IN")) {
      // applyBucketLinksBatch's batched ledger pre-fetch — args = [ownerId, ...ids].
      const [, ...ids] = args as [string, ...string[]];
      const rows: Array<{ id: string; plaid_transaction_id: string | null; amount_cents: number; pending: number }> = [];
      for (const id of ids) {
        const t = state.txns.get(id);
        if (t) rows.push({ id, plaid_transaction_id: t.plaid_transaction_id, amount_cents: t.amount_cents, pending: t.pending });
      }
      return { first: rows[0] ?? null, all: rows, changes: 0 };
    }
    if (sql.includes("FROM transactions")) {
      const [, txnId] = args as [string, string];
      const t = state.txns.get(txnId);
      return {
        first: t ? { id: txnId, plaid_transaction_id: t.plaid_transaction_id, amount_cents: t.amount_cents, pending: t.pending } : null,
        all: [], changes: 0,
      };
    }

    // ── envelope mappings ───────────────────────────────────────────────────
    if (sql.includes("envelope_id = ?")) {
      // Back-apply's mappings-by-bucket read.
      const [, bucketId] = args as [string, string];
      const rows = state.envelopeMappings
        .filter((m) => m.envelope_id === bucketId)
        .map((m) => ({ transaction_id: m.transaction_id }));
      return { first: rows[0] ?? null, all: rows, changes: 0 };
    }
    if (sql.includes("FROM envelope_transaction_mappings")) {
      const [, ...txnIds] = args as [string, ...string[]];
      const rows = state.envelopeMappings
        .filter((m) => txnIds.includes(m.transaction_id))
        .map((m) => ({ transaction_id: m.transaction_id, bucket_id: m.envelope_id }));
      return { first: rows[0] ?? null, all: rows, changes: 0 };
    }
    if (sql.includes("FROM zero_based_transaction_mappings")) {
      return { first: null, all: [], changes: 0 };
    }

    // ── debts ────────────────────────────────────────────────────────────────
    if (sql.includes("FROM debts WHERE id IN")) {
      // applyBucketLinksBatch's batched starting-balance pre-fetch —
      // args = [...debtIds, ownerId].
      const debtIds = args.slice(0, -1) as string[];
      const rows = debtIds
        .map((id) => {
          const d = state.debts.get(id);
          return d ? { id, ...d } : null;
        })
        .filter((d): d is { id: string; balance_cents: number; apr_basis_points: number; account_id: string | null } => !!d);
      return { first: rows[0] ?? null, all: rows, changes: 0 };
    }
    if (sql.includes("FROM debts WHERE")) {
      const [debtId] = args as [string];
      const d = state.debts.get(debtId);
      return { first: d ? { ...d } : null, all: [], changes: 0 };
    }
    if (sql.includes("UPDATE debts SET balance_cents = MAX(0, balance_cents - ")) {
      const [cents, debtId] = args as [number, string];
      const d = state.debts.get(debtId);
      if (d) d.balance_cents = Math.max(0, d.balance_cents - cents);
      return { first: null, all: [], changes: d ? 1 : 0 };
    }
    if (sql.includes("UPDATE debts SET balance_cents = balance_cents + ")) {
      const [cents, debtId] = args as [number, string];
      const d = state.debts.get(debtId);
      if (d) d.balance_cents += cents;
      return { first: null, all: [], changes: d ? 1 : 0 };
    }
    if (sql.includes("UPDATE debts SET balance_cents = ?")) {
      // applyBucketLinksBatch's DIRECT-SET final-balance write (it has
      // already computed the exact end value via the in-memory simulation,
      // so unlike the sequential paths above this isn't a decrement formula).
      const [finalBalance, debtId] = args as [number, string];
      const d = state.debts.get(debtId);
      if (d) d.balance_cents = finalBalance;
      return { first: null, all: [], changes: d ? 1 : 0 };
    }

    // ── goals ────────────────────────────────────────────────────────────────
    if (sql.includes("FROM goals WHERE id IN")) {
      // applyBucketLinksBatch's batched starting-amount pre-fetch —
      // args = [...goalIds, ownerId].
      const goalIds = args.slice(0, -1) as string[];
      const rows = goalIds
        .map((id) => {
          const g = state.goals.get(id);
          return g ? { id, account_id: g.account_id, current_amount_cents: g.current_amount_cents } : null;
        })
        .filter((g): g is { id: string; account_id: string | null; current_amount_cents: number } => !!g);
      return { first: rows[0] ?? null, all: rows, changes: 0 };
    }
    if (sql.includes("FROM goals WHERE")) {
      const [goalId] = args as [string];
      const g = state.goals.get(goalId);
      return { first: g ? { account_id: g.account_id } : null, all: [], changes: 0 };
    }
    if (sql.includes("UPDATE goals SET current_amount_cents = MAX(0, current_amount_cents - ")) {
      const [cents, goalId] = args as [number, string];
      const g = state.goals.get(goalId);
      if (g) g.current_amount_cents = Math.max(0, g.current_amount_cents - cents);
      return { first: null, all: [], changes: g ? 1 : 0 };
    }
    if (sql.includes("UPDATE goals SET current_amount_cents = ?")) {
      // applyBucketLinksBatch's DIRECT-SET final-total write.
      const [finalTotal, goalId] = args as [number, string];
      const g = state.goals.get(goalId);
      if (g) g.current_amount_cents = finalTotal;
      return { first: null, all: [], changes: g ? 1 : 0 };
    }
    if (sql.includes("UPDATE goals SET current_amount_cents = current_amount_cents + ")) {
      const [cents, goalId] = args as [number, string];
      const g = state.goals.get(goalId);
      if (g) g.current_amount_cents += cents;
      return { first: null, all: [], changes: g ? 1 : 0 };
    }

    // ── debt_payments ────────────────────────────────────────────────────────
    if (sql.includes("SELECT 1 AS one FROM debt_payments")) {
      // handleBucketRemap's up-front prior-applies probe.
      const [, appliedVia] = args as [string, string];
      const hit = state.debtPayments.some((p) => p.applied_via === appliedVia);
      return { first: hit ? { one: 1 } : null, all: [], changes: 0 };
    }
    if (sql.includes("INSERT OR IGNORE INTO debt_payments")) {
      const [id, debtId, , , amountCents, , sourceKey, appliedVia] =
        args as [string, string, string, string | null, number, string, string, string];
      // Shared UNIQUE on source_transaction_id (migration 0057) — across BOTH
      // writers, regardless of applied_via.
      if (state.debtPayments.some((p) => p.source_transaction_id === sourceKey)) {
        return { first: null, all: [], changes: 0 };
      }
      state.debtPayments.push({ id, target_id: debtId, amount_cents: amountCents, source_transaction_id: sourceKey, applied_via: appliedVia });
      return { first: null, all: [], changes: 1 };
    }
    if (sql.includes("DELETE FROM debt_payments")) {
      const [id] = args as [string];
      const before = state.debtPayments.length;
      state.debtPayments = state.debtPayments.filter((p) => p.id !== id);
      return { first: null, all: [], changes: before - state.debtPayments.length };
    }
    if (sql.includes("SELECT source_transaction_id FROM debt_payments")) {
      // applyBucketLinksBatch's idempotency pre-check (no applied_via filter —
      // ANY existing row, merchant-link or bucket-link, blocks a new insert,
      // mirroring the shared source_transaction_id UNIQUE index) —
      // args = [...sourceKeys].
      const sourceKeys = args as string[];
      const rows = state.debtPayments
        .filter((p) => sourceKeys.includes(p.source_transaction_id))
        .map((p) => ({ source_transaction_id: p.source_transaction_id }));
      return { first: rows[0] ?? null, all: rows, changes: 0 };
    }
    if (sql.includes("FROM debt_payments") && sql.includes("source_transaction_id IN")) {
      // applyBucketLinksBatch's batched reversal lookup — args = [...sourceKeys, appliedVia].
      const [appliedVia] = args.slice(-1) as [string];
      const sourceKeys = args.slice(0, -1) as string[];
      const rows = state.debtPayments
        .filter((p) => sourceKeys.includes(p.source_transaction_id) && p.applied_via === appliedVia)
        .map((p) => ({ id: p.id, debt_id: p.target_id, amount_cents: p.amount_cents }));
      return { first: rows[0] ?? null, all: rows, changes: 0 };
    }
    if (sql.includes("FROM debt_payments")) {
      const [sourceKey, , appliedVia] = args as [string, string, string];
      const row = state.debtPayments.find(
        (p) => p.source_transaction_id === sourceKey && p.applied_via === appliedVia,
      );
      return { first: row ? { id: row.id, debt_id: row.target_id, amount_cents: row.amount_cents } : null, all: [], changes: 0 };
    }

    // ── savings_goal_contributions ───────────────────────────────────────────
    if (sql.includes("SELECT 1 AS one FROM savings_goal_contributions")) {
      // handleBucketRemap's up-front prior-applies probe.
      const [, appliedVia] = args as [string, string];
      const hit = state.goalContribs.some((p) => p.applied_via === appliedVia);
      return { first: hit ? { one: 1 } : null, all: [], changes: 0 };
    }
    if (sql.includes("INSERT OR IGNORE INTO savings_goal_contributions")) {
      const [id, goalId, , , amountCents, , sourceKey, appliedVia] =
        args as [string, string, string, string | null, number, string, string, string];
      if (state.goalContribs.some((p) => p.source_transaction_id === sourceKey)) {
        return { first: null, all: [], changes: 0 };
      }
      state.goalContribs.push({ id, target_id: goalId, amount_cents: amountCents, source_transaction_id: sourceKey, applied_via: appliedVia });
      return { first: null, all: [], changes: 1 };
    }
    if (sql.includes("DELETE FROM savings_goal_contributions")) {
      const [id] = args as [string];
      const before = state.goalContribs.length;
      state.goalContribs = state.goalContribs.filter((p) => p.id !== id);
      return { first: null, all: [], changes: before - state.goalContribs.length };
    }
    if (sql.includes("SELECT source_transaction_id FROM savings_goal_contributions")) {
      // applyBucketLinksBatch's idempotency pre-check — args = [...sourceKeys].
      const sourceKeys = args as string[];
      const rows = state.goalContribs
        .filter((p) => sourceKeys.includes(p.source_transaction_id))
        .map((p) => ({ source_transaction_id: p.source_transaction_id }));
      return { first: rows[0] ?? null, all: rows, changes: 0 };
    }
    if (sql.includes("FROM savings_goal_contributions") && sql.includes("source_transaction_id IN")) {
      // applyBucketLinksBatch's batched reversal lookup — args = [...sourceKeys, appliedVia].
      const [appliedVia] = args.slice(-1) as [string];
      const sourceKeys = args.slice(0, -1) as string[];
      const rows = state.goalContribs
        .filter((p) => sourceKeys.includes(p.source_transaction_id) && p.applied_via === appliedVia)
        .map((p) => ({ id: p.id, goal_id: p.target_id, amount_cents: p.amount_cents }));
      return { first: rows[0] ?? null, all: rows, changes: 0 };
    }
    if (sql.includes("FROM savings_goal_contributions")) {
      const [sourceKey, , appliedVia] = args as [string, string, string];
      const row = state.goalContribs.find(
        (p) => p.source_transaction_id === sourceKey && p.applied_via === appliedVia,
      );
      return { first: row ? { id: row.id, goal_id: row.target_id, amount_cents: row.amount_cents } : null, all: [], changes: 0 };
    }

    // Household-scope lookups (getHouseholdKey on a KV miss) — solo user.
    if (sql.includes("profiles")) return { first: { household_id: null }, all: [], changes: 0 };
    return { first: null, all: [], changes: 0 };
  }

  const db = {
    prepare(sql: string) {
      return {
        bind(...args: unknown[]) {
          return {
            async first() { return exec(sql, args).first; },
            async all()   { return { results: exec(sql, args).all }; },
            async run()   { const r = exec(sql, args); return { meta: { changes: r.changes } }; },
          };
        },
      };
    },
    // Real D1's batch() takes already-bound prepared statements (the return
    // value of prepare().bind()) and runs them atomically. Each statement
    // here already closes over its own (sql, args) via the run() above, so
    // replaying the batch is just calling each one's run() in order against
    // the SAME `state` — exercises applyBucketLinksBatch's writes exactly
    // like real D1 would, without a second SQL-parsing implementation.
    async batch(statements: Array<{ run(): Promise<{ meta: { changes: number } }> }>) {
      const results: Array<{ meta: { changes: number } }> = [];
      for (const stmt of statements) results.push(await stmt.run());
      return results;
    },
  };
  const kv = { get: async () => null, put: async () => undefined, delete: async () => undefined };
  return { DB_CORE: db, DB_LEDGER: db, KV_CACHE: kv } as unknown as CompoundEnv;
}

function link(overrides: Partial<BucketTargetLink> = {}): BucketTargetLink {
  return {
    id: "l1", method: "envelope", bucketId: "b1", targetKind: "debt",
    targetId: "d1", applyMode: "full", fixedAmountCents: null, ...overrides,
  };
}

function core(env: CompoundEnv) {
  return env.DB_CORE as unknown as Parameters<typeof applyBucketLink>[1];
}

describe("applyBucketLink", () => {
  it("debt full mode: writes a bucket_link payment and decrements the balance", async () => {
    const state = emptyState();
    state.debts.set("d1", { balance_cents: 50_000, apr_basis_points: 0, account_id: null });
    state.txns.set("t1", { plaid_transaction_id: "plaid-1", amount_cents: 12_345, pending: 0 });
    const env = fakeEnv(state);

    const res = await applyBucketLink(env, core(env), USER, null, link(), "t1");

    expect(res).toEqual({ applied: true, appliedCents: 12_345 });
    expect(state.debts.get("d1")!.balance_cents).toBe(50_000 - 12_345);
    expect(state.debtPayments).toHaveLength(1);
    expect(state.debtPayments[0]).toMatchObject({
      source_transaction_id: "plaid-1", applied_via: "bucket_link", amount_cents: 12_345,
    });
  });

  it("goal full mode: writes a contribution and increments progress", async () => {
    const state = emptyState();
    state.goals.set("g1", { current_amount_cents: 1_000, account_id: null });
    state.txns.set("t1", { plaid_transaction_id: "plaid-1", amount_cents: 5_000, pending: 0 });
    const env = fakeEnv(state);

    const res = await applyBucketLink(env, core(env), USER, null, link({ targetKind: "goal", targetId: "g1" }), "t1");

    expect(res.applied).toBe(true);
    expect(state.goals.get("g1")!.current_amount_cents).toBe(6_000);
    expect(state.goalContribs[0]).toMatchObject({ applied_via: "bucket_link", amount_cents: 5_000 });
  });

  it("is idempotent: a second apply of the same transaction is a no-op", async () => {
    const state = emptyState();
    state.debts.set("d1", { balance_cents: 50_000, apr_basis_points: 0, account_id: null });
    state.txns.set("t1", { plaid_transaction_id: "plaid-1", amount_cents: 10_000, pending: 0 });
    const env = fakeEnv(state);

    await applyBucketLink(env, core(env), USER, null, link(), "t1");
    const second = await applyBucketLink(env, core(env), USER, null, link(), "t1");

    expect(second.applied).toBe(false);
    expect(state.debts.get("d1")!.balance_cents).toBe(40_000); // decremented ONCE
    expect(state.debtPayments).toHaveLength(1);
  });

  it("skips pending transactions and refunds (non-positive amounts)", async () => {
    const state = emptyState();
    state.debts.set("d1", { balance_cents: 50_000, apr_basis_points: 0, account_id: null });
    state.txns.set("pending", { plaid_transaction_id: "p", amount_cents: 1_000, pending: 1 });
    state.txns.set("refund",  { plaid_transaction_id: "r", amount_cents: -1_000, pending: 0 });
    const env = fakeEnv(state);

    expect((await applyBucketLink(env, core(env), USER, null, link(), "pending")).applied).toBe(false);
    expect((await applyBucketLink(env, core(env), USER, null, link(), "refund")).applied).toBe(false);
    expect(state.debtPayments).toHaveLength(0);
    expect(state.debts.get("d1")!.balance_cents).toBe(50_000);
  });

  it("skips account-linked targets (derived balance — double-count guard)", async () => {
    const state = emptyState();
    state.debts.set("d1", { balance_cents: 50_000, apr_basis_points: 0, account_id: "acct-1" });
    state.txns.set("t1", { plaid_transaction_id: "p1", amount_cents: 1_000, pending: 0 });
    const env = fakeEnv(state);

    expect((await applyBucketLink(env, core(env), USER, null, link(), "t1")).applied).toBe(false);
    expect(state.debtPayments).toHaveLength(0);
  });

  it("manual transaction (NULL plaid id) falls back to the ledger id as source key", async () => {
    const state = emptyState();
    state.debts.set("d1", { balance_cents: 50_000, apr_basis_points: 0, account_id: null });
    state.txns.set("manual-1", { plaid_transaction_id: null, amount_cents: 2_000, pending: 0 });
    const env = fakeEnv(state);

    await applyBucketLink(env, core(env), USER, null, link(), "manual-1");
    expect(state.debtPayments[0]!.source_transaction_id).toBe("manual-1");
  });

  it("missing target deactivates the link and never throws", async () => {
    const state = emptyState();
    state.links.push({
      id: "l1", user_id: USER, method: "envelope", bucket_id: "b1",
      target_kind: "debt", target_id: "gone", apply_mode: "full", fixed_amount_cents: null, active: 1,
    });
    state.txns.set("t1", { plaid_transaction_id: "p1", amount_cents: 1_000, pending: 0 });
    const env = fakeEnv(state);

    const res = await applyBucketLink(env, core(env), USER, null, link({ targetId: "gone" }), "t1");
    expect(res.applied).toBe(false);
    expect(state.links[0]!.active).toBe(0);
  });

  it("does not double-apply a transaction the merchant-link system already applied", async () => {
    const state = emptyState();
    state.debts.set("d1", { balance_cents: 50_000, apr_basis_points: 0, account_id: null });
    state.txns.set("t1", { plaid_transaction_id: "plaid-1", amount_cents: 10_000, pending: 0 });
    // Pre-existing merchant-link row (applied_via NULL) on the shared UNIQUE key.
    state.debtPayments.push({
      id: "merchant-row", target_id: "d1", amount_cents: 10_000,
      source_transaction_id: "plaid-1", applied_via: null,
    });
    const env = fakeEnv(state);

    const res = await applyBucketLink(env, core(env), USER, null, link(), "t1");
    expect(res.applied).toBe(false);
    expect(state.debts.get("d1")!.balance_cents).toBe(50_000); // untouched
    expect(state.debtPayments).toHaveLength(1);
  });
});

describe("reverseBucketLinkApplication", () => {
  it("debt: deletes the bucket_link row and restores the balance", async () => {
    const state = emptyState();
    state.debts.set("d1", { balance_cents: 40_000, apr_basis_points: 0, account_id: null });
    state.debtPayments.push({
      id: "p1", target_id: "d1", amount_cents: 10_000,
      source_transaction_id: "plaid-1", applied_via: "bucket_link",
    });
    const env = fakeEnv(state);

    const res = await reverseBucketLinkApplication(env, core(env), USER, "envelope", "plaid-1");
    expect(res).toEqual({ reversed: true, reversedCents: 10_000 });
    expect(state.debts.get("d1")!.balance_cents).toBe(50_000);
    expect(state.debtPayments).toHaveLength(0);
  });

  it("goal: deletes the row and floors progress at 0", async () => {
    const state = emptyState();
    state.goals.set("g1", { current_amount_cents: 3_000, account_id: null });
    state.goalContribs.push({
      id: "c1", target_id: "g1", amount_cents: 5_000,
      source_transaction_id: "plaid-1", applied_via: "bucket_link",
    });
    const env = fakeEnv(state);

    const res = await reverseBucketLinkApplication(env, core(env), USER, "envelope", "plaid-1");
    expect(res.reversed).toBe(true);
    expect(state.goals.get("g1")!.current_amount_cents).toBe(0); // floored
  });

  it("NEVER reverses a merchant-link row (applied_via NULL)", async () => {
    const state = emptyState();
    state.debts.set("d1", { balance_cents: 40_000, apr_basis_points: 0, account_id: null });
    state.debtPayments.push({
      id: "merchant-row", target_id: "d1", amount_cents: 10_000,
      source_transaction_id: "plaid-1", applied_via: null,
    });
    const env = fakeEnv(state);

    const res = await reverseBucketLinkApplication(env, core(env), USER, "envelope", "plaid-1");
    expect(res.reversed).toBe(false);
    expect(state.debtPayments).toHaveLength(1);
    expect(state.debts.get("d1")!.balance_cents).toBe(40_000);
  });

  it("no-ops when the row is already gone (target cascade)", async () => {
    const env = fakeEnv(emptyState());
    const res = await reverseBucketLinkApplication(env, core(env), USER, "envelope", "plaid-1");
    expect(res.reversed).toBe(false);
  });
});

describe("handleBucketMappingChange", () => {
  function seeded(): State {
    const state = emptyState();
    state.debts.set("d1", { balance_cents: 50_000, apr_basis_points: 0, account_id: null });
    state.goals.set("g1", { current_amount_cents: 0, account_id: null });
    state.txns.set("t1", { plaid_transaction_id: "plaid-1", amount_cents: 10_000, pending: 0 });
    state.links.push(
      { id: "l1", user_id: USER, method: "envelope", bucket_id: "b1", target_kind: "debt", target_id: "d1", apply_mode: "full", fixed_amount_cents: null, active: 1 },
      { id: "l2", user_id: USER, method: "envelope", bucket_id: "b2", target_kind: "goal", target_id: "g1", apply_mode: "full", fixed_amount_cents: null, active: 1 },
    );
    return state;
  }

  it("unlinked→linked applies only", async () => {
    const state = seeded();
    const env = fakeEnv(state);
    await handleBucketMappingChange(env, core(env), USER, {
      method: "envelope", transactionId: "t1", priorBucketId: null, newBucketId: "b1",
    });
    expect(state.debts.get("d1")!.balance_cents).toBe(40_000);
    expect(state.debtPayments).toHaveLength(1);
  });

  it("linked→unlinked reverses only", async () => {
    const state = seeded();
    const env = fakeEnv(state);
    await handleBucketMappingChange(env, core(env), USER, {
      method: "envelope", transactionId: "t1", priorBucketId: null, newBucketId: "b1",
    });
    await handleBucketMappingChange(env, core(env), USER, {
      method: "envelope", transactionId: "t1", priorBucketId: "b1", newBucketId: "b-unlinked",
    });
    expect(state.debts.get("d1")!.balance_cents).toBe(50_000);
    expect(state.debtPayments).toHaveLength(0);
  });

  it("linked→linked reverses the old target and applies the new one", async () => {
    const state = seeded();
    const env = fakeEnv(state);
    await handleBucketMappingChange(env, core(env), USER, {
      method: "envelope", transactionId: "t1", priorBucketId: null, newBucketId: "b1",
    });
    await handleBucketMappingChange(env, core(env), USER, {
      method: "envelope", transactionId: "t1", priorBucketId: "b1", newBucketId: "b2",
    });
    expect(state.debts.get("d1")!.balance_cents).toBe(50_000);      // restored
    expect(state.goals.get("g1")!.current_amount_cents).toBe(10_000); // applied
    expect(state.debtPayments).toHaveLength(0);
    expect(state.goalContribs).toHaveLength(1);
  });

  it("no-ops when prior === new", async () => {
    const state = seeded();
    const env = fakeEnv(state);
    await handleBucketMappingChange(env, core(env), USER, {
      method: "envelope", transactionId: "t1", priorBucketId: "b1", newBucketId: "b1",
    });
    expect(state.debtPayments).toHaveLength(0);
  });

  it("reverses a prior apply even after its link was deactivated", async () => {
    const state = seeded();
    const env = fakeEnv(state);
    await handleBucketMappingChange(env, core(env), USER, {
      method: "envelope", transactionId: "t1", priorBucketId: null, newBucketId: "b1",
    });
    // Owner removes the link, THEN remaps the transaction away.
    await dbDeactivateBucketLink(core(env), USER, "envelope", "b1");
    await dbDeactivateBucketLink(core(env), USER, "envelope", "b2");
    await handleBucketMappingChange(env, core(env), USER, {
      method: "envelope", transactionId: "t1", priorBucketId: "b1", newBucketId: "b2",
    });
    expect(state.debts.get("d1")!.balance_cents).toBe(50_000); // still reversed
    expect(state.goalContribs).toHaveLength(0);                // no new apply (link gone)
  });

  it("never throws on a broken transaction fetch", async () => {
    const state = seeded();
    const env = fakeEnv(state);
    await expect(
      handleBucketMappingChange(env, core(env), USER, {
        method: "envelope", transactionId: "missing-txn", priorBucketId: null, newBucketId: "b1",
      }),
    ).resolves.toBeUndefined();
    expect(state.debtPayments).toHaveLength(0);
  });
});

describe("handleBucketRemap (batch delete-with-remap)", () => {
  it("no links + no prior applies: skips ALL per-transaction work (the N+1 fix)", async () => {
    const state = emptyState();
    // 100 remapped transactions, owner never linked a bucket. The old per-txn
    // loop issued 4+ queries per transaction; the batch does a constant probe.
    const ids = Array.from({ length: 100 }, (_, i) => `t${i}`);
    const env = fakeEnv(state);

    await handleBucketRemap(env, core(env), USER, {
      method: "zero_based", transactionIds: ids, priorBucketId: "deleted-cat", newBucketId: "target-cat",
    });

    // No per-transaction ledger fetches at all…
    expect(state.queries.filter((q) => q.includes("FROM transactions")).length).toBe(0);
    // …just the constant up-front probes (link lookup + 2 applied-row probes).
    expect(state.queries.length).toBeLessThanOrEqual(4);
    expect(state.debtPayments).toHaveLength(0);
    expect(state.goalContribs).toHaveLength(0);
  });

  it("applies the target bucket's link to every remapped transaction", async () => {
    const state = emptyState();
    state.debts.set("d1", { balance_cents: 50_000, apr_basis_points: 0, account_id: null });
    state.txns.set("t1", { plaid_transaction_id: "p1", amount_cents: 10_000, pending: 0 });
    state.txns.set("t2", { plaid_transaction_id: "p2", amount_cents: 2_500, pending: 0 });
    state.links.push({
      id: "l1", user_id: USER, method: "zero_based", bucket_id: "target-cat",
      target_kind: "debt", target_id: "d1", apply_mode: "full", fixed_amount_cents: null, active: 1,
    });
    const env = fakeEnv(state);

    await handleBucketRemap(env, core(env), USER, {
      method: "zero_based", transactionIds: ["t1", "t2"], priorBucketId: "deleted-cat", newBucketId: "target-cat",
    });

    expect(state.debtPayments).toHaveLength(2);
    expect(state.debts.get("d1")!.balance_cents).toBe(50_000 - 12_500);
  });

  it("reverses the deleted bucket's prior applies even when every link is deactivated", async () => {
    const state = emptyState();
    state.debts.set("d1", { balance_cents: 40_000, apr_basis_points: 0, account_id: null });
    state.txns.set("t1", { plaid_transaction_id: "p1", amount_cents: 10_000, pending: 0 });
    // Applied under the deleted bucket's (since-removed) link.
    state.debtPayments.push({
      id: "prior", target_id: "d1", amount_cents: 10_000,
      source_transaction_id: "p1", applied_via: "bucket_link",
    });
    const env = fakeEnv(state);

    await handleBucketRemap(env, core(env), USER, {
      method: "zero_based", transactionIds: ["t1"], priorBucketId: "deleted-cat", newBucketId: "target-cat",
    });

    expect(state.debtPayments).toHaveLength(0);
    expect(state.debts.get("d1")!.balance_cents).toBe(50_000); // restored
  });

  it("linked→linked parity: reverses the old target and applies the new one per transaction", async () => {
    const state = emptyState();
    state.debts.set("d1", { balance_cents: 40_000, apr_basis_points: 0, account_id: null });
    state.goals.set("g1", { current_amount_cents: 0, account_id: null });
    state.txns.set("t1", { plaid_transaction_id: "p1", amount_cents: 10_000, pending: 0 });
    // Prior apply from the deleted bucket's debt link…
    state.debtPayments.push({
      id: "prior", target_id: "d1", amount_cents: 10_000,
      source_transaction_id: "p1", applied_via: "bucket_link",
    });
    // …and the target bucket carries a goal link.
    state.links.push({
      id: "l2", user_id: USER, method: "zero_based", bucket_id: "target-cat",
      target_kind: "goal", target_id: "g1", apply_mode: "full", fixed_amount_cents: null, active: 1,
    });
    const env = fakeEnv(state);

    await handleBucketRemap(env, core(env), USER, {
      method: "zero_based", transactionIds: ["t1"], priorBucketId: "deleted-cat", newBucketId: "target-cat",
    });

    expect(state.debts.get("d1")!.balance_cents).toBe(50_000);        // reversed
    expect(state.goals.get("g1")!.current_amount_cents).toBe(10_000); // applied
    expect(state.debtPayments).toHaveLength(0);
    expect(state.goalContribs).toHaveLength(1);
  });

  it("matches the single-transaction orchestrator's end state on the same remap", async () => {
    // Same seed, two paths: N× handleBucketMappingChange vs one handleBucketRemap.
    function seed(): State {
      const s = emptyState();
      s.debts.set("d1", { balance_cents: 40_000, apr_basis_points: 0, account_id: null });
      s.goals.set("g1", { current_amount_cents: 0, account_id: null });
      s.txns.set("t1", { plaid_transaction_id: "p1", amount_cents: 10_000, pending: 0 });
      s.txns.set("t2", { plaid_transaction_id: "p2", amount_cents: 4_000, pending: 0 });
      s.debtPayments.push({
        id: "prior", target_id: "d1", amount_cents: 10_000,
        source_transaction_id: "p1", applied_via: "bucket_link",
      });
      s.links.push({
        id: "l2", user_id: USER, method: "zero_based", bucket_id: "new-cat",
        target_kind: "goal", target_id: "g1", apply_mode: "full", fixed_amount_cents: null, active: 1,
      });
      return s;
    }

    const loopState = seed();
    const loopEnv = fakeEnv(loopState);
    for (const txnId of ["t1", "t2"]) {
      await handleBucketMappingChange(loopEnv, core(loopEnv), USER, {
        method: "zero_based", transactionId: txnId, priorBucketId: "old-cat", newBucketId: "new-cat",
      });
    }

    const batchState = seed();
    const batchEnv = fakeEnv(batchState);
    await handleBucketRemap(batchEnv, core(batchEnv), USER, {
      method: "zero_based", transactionIds: ["t1", "t2"], priorBucketId: "old-cat", newBucketId: "new-cat",
    });

    expect(batchState.debts.get("d1")).toEqual(loopState.debts.get("d1"));
    expect(batchState.goals.get("g1")).toEqual(loopState.goals.get("g1"));
    expect(batchState.debtPayments).toEqual(loopState.debtPayments);
    expect(batchState.goalContribs.map((c) => ({ ...c, id: "x" })))
      .toEqual(loopState.goalContribs.map((c) => ({ ...c, id: "x" })));
  });

  it("no-ops on an empty id list and on a same-bucket remap", async () => {
    const state = emptyState();
    state.debtPayments.push({
      id: "prior", target_id: "d1", amount_cents: 1,
      source_transaction_id: "p1", applied_via: "bucket_link",
    });
    const env = fakeEnv(state);

    await handleBucketRemap(env, core(env), USER, {
      method: "zero_based", transactionIds: [], priorBucketId: "a", newBucketId: "b",
    });
    await handleBucketRemap(env, core(env), USER, {
      method: "zero_based", transactionIds: ["t1"], priorBucketId: "same", newBucketId: "same",
    });

    expect(state.queries).toHaveLength(0);
    expect(state.debtPayments).toHaveLength(1); // untouched
  });

  it("tolerates missing ledger rows and never throws", async () => {
    const state = emptyState();
    // Prior applies exist, but the remapped ids don't resolve to ledger rows.
    state.debtPayments.push({
      id: "prior", target_id: "d1", amount_cents: 1,
      source_transaction_id: "p-other", applied_via: "bucket_link",
    });
    const env = fakeEnv(state);

    await expect(
      handleBucketRemap(env, core(env), USER, {
        method: "zero_based", transactionIds: ["ghost-1", "ghost-2"], priorBucketId: "a", newBucketId: "b",
      }),
    ).resolves.toBeUndefined();
    expect(state.debtPayments).toHaveLength(1); // untouched
  });
});

describe("applyBucketLinksForNewMappings", () => {
  it("applies only the mappings whose bucket has an active link", async () => {
    const state = emptyState();
    state.debts.set("d1", { balance_cents: 50_000, apr_basis_points: 0, account_id: null });
    state.txns.set("t1", { plaid_transaction_id: "p1", amount_cents: 1_000, pending: 0 });
    state.txns.set("t2", { plaid_transaction_id: "p2", amount_cents: 2_000, pending: 0 });
    state.links.push({
      id: "l1", user_id: USER, method: "zero_based", bucket_id: "cat-1",
      target_kind: "debt", target_id: "d1", apply_mode: "full", fixed_amount_cents: null, active: 1,
    });
    const env = fakeEnv(state);

    await applyBucketLinksForNewMappings(env, core(env), USER, "zero_based", [
      { transactionId: "t1", bucketId: "cat-1" },
      { transactionId: "t2", bucketId: "cat-unlinked" },
    ]);
    expect(state.debtPayments).toHaveLength(1);
    expect(state.debts.get("d1")!.balance_cents).toBe(49_000);
  });

  it("no-ops on an empty mapping list", async () => {
    const state = emptyState();
    const env = fakeEnv(state);
    await applyBucketLinksForNewMappings(env, core(env), USER, "envelope", []);
    expect(state.debtPayments).toHaveLength(0);
  });

  // ── Batched write-ordering correctness (2026-07-10 perf fix) ──────────────
  // 'principal' apply mode splits interest/principal off the debt's CURRENT
  // balance. Two mappings landing on the SAME debt in ONE batched call must
  // see each other's effect in the SAME order the old sequential
  // applyBucketLink loop would have — the whole reason applyBucketLinksBatch
  // threads a running balance through its in-memory simulation instead of
  // reading a single starting snapshot for the whole batch.
  it("threads the running balance through 'principal' mode across MULTIPLE mappings on the SAME debt, in call order", async () => {
    const state = emptyState();
    state.debts.set("d1", { balance_cents: 100_000, apr_basis_points: 1_200, account_id: null }); // 12% APR
    state.txns.set("t1", { plaid_transaction_id: "p1", amount_cents: 5_000, pending: 0 });
    state.txns.set("t2", { plaid_transaction_id: "p2", amount_cents: 5_000, pending: 0 });
    state.links.push({
      id: "l1", user_id: USER, method: "zero_based", bucket_id: "cat-1",
      target_kind: "debt", target_id: "d1", apply_mode: "principal", fixed_amount_cents: null, active: 1,
    });
    const env = fakeEnv(state);

    await applyBucketLinksForNewMappings(env, core(env), USER, "zero_based", [
      { transactionId: "t1", bucketId: "cat-1" },
      { transactionId: "t2", bucketId: "cat-1" },
    ]);

    // t1: interest = round(100_000 × 0.12 / 12) = 1_000; principal = 5_000 − 1_000 = 4_000.
    //     balance after t1 = 100_000 − 4_000 = 96_000.
    // t2: interest = round(96_000 × 0.12 / 12) = 960 (uses the POST-t1 balance,
    //     not the batch's starting 100_000 — a stale/independent computation
    //     would wrongly reuse 1_000 here); principal = 5_000 − 960 = 4_040.
    //     balance after t2 = 96_000 − 4_040 = 91_960.
    expect(state.debts.get("d1")!.balance_cents).toBe(91_960);
    expect(state.debtPayments).toHaveLength(2);
    const byTxn = new Map(state.debtPayments.map((p) => [p.source_transaction_id, p]));
    expect(byTxn.get("p1")!.amount_cents).toBe(4_000);
    expect(byTxn.get("p2")!.amount_cents).toBe(4_040);
  });

  it("matches sequential single-transaction applies for the SAME 'principal'-mode debt (batched vs. looped end state)", async () => {
    function seeded(): State {
      const state = emptyState();
      state.debts.set("d1", { balance_cents: 100_000, apr_basis_points: 1_200, account_id: null });
      state.txns.set("t1", { plaid_transaction_id: "p1", amount_cents: 5_000, pending: 0 });
      state.txns.set("t2", { plaid_transaction_id: "p2", amount_cents: 5_000, pending: 0 });
      state.links.push({
        id: "l1", user_id: USER, method: "zero_based", bucket_id: "cat-1",
        target_kind: "debt", target_id: "d1", apply_mode: "principal", fixed_amount_cents: null, active: 1,
      });
      return state;
    }

    const batchState = seeded();
    const batchEnv = fakeEnv(batchState);
    await applyBucketLinksForNewMappings(batchEnv, core(batchEnv), USER, "zero_based", [
      { transactionId: "t1", bucketId: "cat-1" },
      { transactionId: "t2", bucketId: "cat-1" },
    ]);

    const loopState = seeded();
    const loopEnv = fakeEnv(loopState);
    await applyBucketLink(loopEnv, core(loopEnv), USER, null, link({ applyMode: "principal", targetId: "d1" }), "t1");
    await applyBucketLink(loopEnv, core(loopEnv), USER, null, link({ applyMode: "principal", targetId: "d1" }), "t2");

    expect(batchState.debts.get("d1")!.balance_cents).toBe(loopState.debts.get("d1")!.balance_cents);
    expect(batchState.debtPayments.map((p) => p.amount_cents).sort()).toEqual(loopState.debtPayments.map((p) => p.amount_cents).sort());
  });

  it("idempotency within one batch: a mapping whose source is ALREADY applied is skipped and does not double-decrement the debt", async () => {
    const state = emptyState();
    state.debts.set("d1", { balance_cents: 50_000, apr_basis_points: 0, account_id: null });
    state.txns.set("t1", { plaid_transaction_id: "p1", amount_cents: 1_000, pending: 0 }); // already applied
    state.txns.set("t2", { plaid_transaction_id: "p2", amount_cents: 2_000, pending: 0 }); // new
    state.debtPayments.push({
      id: "prior", target_id: "d1", amount_cents: 1_000, source_transaction_id: "p1", applied_via: "bucket_link",
    });
    state.links.push({
      id: "l1", user_id: USER, method: "zero_based", bucket_id: "cat-1",
      target_kind: "debt", target_id: "d1", apply_mode: "full", fixed_amount_cents: null, active: 1,
    });
    const env = fakeEnv(state);

    await applyBucketLinksForNewMappings(env, core(env), USER, "zero_based", [
      { transactionId: "t1", bucketId: "cat-1" }, // no-op — already applied
      { transactionId: "t2", bucketId: "cat-1" }, // applies fresh
    ]);

    expect(state.debtPayments).toHaveLength(2); // the prior row + the one new row
    expect(state.debts.get("d1")!.balance_cents).toBe(50_000 - 2_000); // ONLY t2's amount decremented
  });

  it("issues a small, FIXED number of D1 round trips regardless of mapping count (the point of batching)", async () => {
    const state = emptyState();
    state.debts.set("d1", { balance_cents: 1_000_000, apr_basis_points: 0, account_id: null });
    state.links.push({
      id: "l1", user_id: USER, method: "zero_based", bucket_id: "cat-1",
      target_kind: "debt", target_id: "d1", apply_mode: "full", fixed_amount_cents: null, active: 1,
    });
    const mappings: Array<{ transactionId: string; bucketId: string }> = [];
    for (let i = 0; i < 40; i++) {
      const id = `t${i}`;
      state.txns.set(id, { plaid_transaction_id: `p${i}`, amount_cents: 100, pending: 0 });
      mappings.push({ transactionId: id, bucketId: "cat-1" });
    }
    const env = fakeEnv(state);

    await applyBucketLinksForNewMappings(env, core(env), USER, "zero_based", mappings);

    expect(state.debtPayments).toHaveLength(40);
    expect(state.debts.get("d1")!.balance_cents).toBe(1_000_000 - 40 * 100);
    // Fixed-shape query count (link lookup, householdKey, ledger pre-fetch,
    // idempotency check ×2 tables, debt pre-fetch, then ONE db.batch() call
    // whose statements are each individually counted by exec()) — the point
    // is this does NOT scale linearly with mapping count the way ~4
    // round-trips × 40 mappings (160) would have before this fix.
    expect(state.queries.length).toBeLessThan(40 * 2);
  });
});

describe("applyBucketLinksAfterSync (pending→posted gap)", () => {
  function seeded(): State {
    const state = emptyState();
    state.debts.set("d1", { balance_cents: 50_000, apr_basis_points: 0, account_id: null });
    state.links.push({
      id: "l1", user_id: USER, method: "envelope", bucket_id: "b1",
      target_kind: "debt", target_id: "d1", apply_mode: "full", fixed_amount_cents: null, active: 1,
    });
    // Mapped while pending — the mapping-time apply was skipped.
    state.txns.set("t1", { plaid_transaction_id: "plaid-pending", amount_cents: 10_000, pending: 1 });
    state.envelopeMappings.push({ transaction_id: "t1", envelope_id: "b1" });
    return state;
  }

  it("applies a mapped transaction once sync promotes it to posted", async () => {
    const state = seeded();
    const env = fakeEnv(state);

    // Pre-post: mapping-time apply skipped (pinned by the pending-skip test).
    // Sync promotes the row in place (same ledger id, new plaid id).
    state.txns.set("t1", { plaid_transaction_id: "plaid-posted", amount_cents: 10_000, pending: 0 });
    await applyBucketLinksAfterSync(env, USER, { promotedRowIds: ["t1"], postedPlaidIds: [] });

    expect(state.debts.get("d1")!.balance_cents).toBe(40_000);
    expect(state.debtPayments).toHaveLength(1);
    expect(state.debtPayments[0]!.source_transaction_id).toBe("plaid-posted");
  });

  it("resolves the /sync modified path by posted plaid id", async () => {
    const state = seeded();
    const env = fakeEnv(state);
    state.txns.set("t1", { plaid_transaction_id: "plaid-pending", amount_cents: 10_000, pending: 0 });

    await applyBucketLinksAfterSync(env, USER, { promotedRowIds: [], postedPlaidIds: ["plaid-pending"] });
    expect(state.debtPayments).toHaveLength(1);
  });

  it("re-syncing an already-applied transaction is a no-op", async () => {
    const state = seeded();
    const env = fakeEnv(state);
    state.txns.set("t1", { plaid_transaction_id: "plaid-posted", amount_cents: 10_000, pending: 0 });

    await applyBucketLinksAfterSync(env, USER, { promotedRowIds: ["t1"], postedPlaidIds: [] });
    await applyBucketLinksAfterSync(env, USER, { promotedRowIds: [], postedPlaidIds: ["plaid-posted"] });

    expect(state.debts.get("d1")!.balance_cents).toBe(40_000); // decremented ONCE
    expect(state.debtPayments).toHaveLength(1);
  });

  it("does nothing for unmapped posted transactions or when no links exist", async () => {
    const state = seeded();
    state.links[0]!.active = 0; // no active links → early-out
    state.txns.set("t1", { plaid_transaction_id: "p", amount_cents: 10_000, pending: 0 });
    const env = fakeEnv(state);

    await applyBucketLinksAfterSync(env, USER, { promotedRowIds: ["t1"], postedPlaidIds: ["p"] });
    expect(state.debtPayments).toHaveLength(0);
  });
});

describe("backApplyBucketLinkOnCreate", () => {
  it("applies the bucket's current-month posted spending to a fresh link", async () => {
    const state = emptyState();
    state.debts.set("d1", { balance_cents: 50_000, apr_basis_points: 0, account_id: null });
    state.txns.set("t1", { plaid_transaction_id: "p1", amount_cents: 10_000, pending: 0 });
    state.txns.set("t2", { plaid_transaction_id: "p2", amount_cents: 2_500, pending: 0 });
    state.envelopeMappings.push(
      { transaction_id: "t1", envelope_id: "b1" },
      { transaction_id: "t2", envelope_id: "b1" },
    );
    const env = fakeEnv(state);

    const res = await backApplyBucketLinkOnCreate(env, core(env), USER, link());

    expect(res).toEqual({ appliedCount: 2, appliedCents: 12_500 });
    expect(state.debts.get("d1")!.balance_cents).toBe(50_000 - 12_500);
    expect(state.debtPayments).toHaveLength(2);
  });

  it("skips prior-month, pending, and refund transactions", async () => {
    const state = emptyState();
    state.debts.set("d1", { balance_cents: 50_000, apr_basis_points: 0, account_id: null });
    state.txns.set("old",     { plaid_transaction_id: "p1", amount_cents: 9_000, pending: 0, date: "2001-01-15" });
    state.txns.set("pending", { plaid_transaction_id: "p2", amount_cents: 9_000, pending: 1 });
    state.txns.set("refund",  { plaid_transaction_id: "p3", amount_cents: -9_000, pending: 0 });
    state.envelopeMappings.push(
      { transaction_id: "old", envelope_id: "b1" },
      { transaction_id: "pending", envelope_id: "b1" },
      { transaction_id: "refund", envelope_id: "b1" },
    );
    const env = fakeEnv(state);

    const res = await backApplyBucketLinkOnCreate(env, core(env), USER, link());
    expect(res).toEqual({ appliedCount: 0, appliedCents: 0 });
    expect(state.debts.get("d1")!.balance_cents).toBe(50_000);
  });

  it("only touches the linked bucket's mappings", async () => {
    const state = emptyState();
    state.debts.set("d1", { balance_cents: 50_000, apr_basis_points: 0, account_id: null });
    state.txns.set("t1", { plaid_transaction_id: "p1", amount_cents: 10_000, pending: 0 });
    state.envelopeMappings.push({ transaction_id: "t1", envelope_id: "other-bucket" });
    const env = fakeEnv(state);

    const res = await backApplyBucketLinkOnCreate(env, core(env), USER, link());
    expect(res.appliedCount).toBe(0);
    expect(state.debtPayments).toHaveLength(0);
  });

  it("replacing a link moves this month's applies to the new target", async () => {
    const state = emptyState();
    state.debts.set("d1", { balance_cents: 40_000, apr_basis_points: 0, account_id: null });
    state.goals.set("g1", { current_amount_cents: 0, account_id: null });
    state.txns.set("t1", { plaid_transaction_id: "p1", amount_cents: 10_000, pending: 0 });
    state.envelopeMappings.push({ transaction_id: "t1", envelope_id: "b1" });
    // Already applied to the OLD target (the debt) under the prior link.
    state.debtPayments.push({
      id: "prior", target_id: "d1", amount_cents: 10_000,
      source_transaction_id: "p1", applied_via: "bucket_link",
    });
    const env = fakeEnv(state);

    const res = await backApplyBucketLinkOnCreate(
      env, core(env), USER, link({ targetKind: "goal", targetId: "g1" }),
    );

    expect(res).toEqual({ appliedCount: 1, appliedCents: 10_000 });
    expect(state.debts.get("d1")!.balance_cents).toBe(50_000); // old apply reversed
    expect(state.debtPayments).toHaveLength(0);
    expect(state.goals.get("g1")!.current_amount_cents).toBe(10_000);
  });

  it("never reverses or double-applies a merchant-link row", async () => {
    const state = emptyState();
    state.debts.set("d1", { balance_cents: 40_000, apr_basis_points: 0, account_id: null });
    state.txns.set("t1", { plaid_transaction_id: "p1", amount_cents: 10_000, pending: 0 });
    state.envelopeMappings.push({ transaction_id: "t1", envelope_id: "b1" });
    state.debtPayments.push({
      id: "merchant-row", target_id: "d1", amount_cents: 10_000,
      source_transaction_id: "p1", applied_via: null,
    });
    const env = fakeEnv(state);

    const res = await backApplyBucketLinkOnCreate(env, core(env), USER, link());
    expect(res.appliedCount).toBe(0);
    expect(state.debtPayments).toHaveLength(1); // merchant row untouched
    expect(state.debts.get("d1")!.balance_cents).toBe(40_000);
  });
});

describe("dbUpsertBucketLink", () => {
  it("replaces the bucket's active link (one active per bucket)", async () => {
    const state = emptyState();
    const env = fakeEnv(state);
    const c = core(env);
    await dbUpsertBucketLink(c, USER, {
      method: "envelope", bucketId: "b1", targetKind: "debt", targetId: "d1",
      applyMode: "full", fixedAmountCents: null,
    });
    await dbUpsertBucketLink(c, USER, {
      method: "envelope", bucketId: "b1", targetKind: "goal", targetId: "g1",
      applyMode: "fixed", fixedAmountCents: 5_000,
    });
    const active = state.links.filter((l) => l.active === 1);
    expect(active).toHaveLength(1);
    expect(active[0]).toMatchObject({ target_kind: "goal", target_id: "g1", fixed_amount_cents: 5_000 });
  });
});
