/**
 * buildEnvelopeMonthOverviewsForClients — the batched coach-roster form of
 * buildEnvelopeMonthOverview (2026-07-10 perf fix, coach-summary.ts item 2).
 *
 * Exercises the GROUP-BY anchor-resolution batching against THREE owners in
 * different roll states within one call:
 *   OWNER_ROLLED    — June already materialized, no walk-back needed.
 *   OWNER_NEEDS_ROLL — May is the anchor; June must be derived via the carry
 *                      chain (the path that used to be a per-client
 *                      ensureEnvelopeMonth write; now a batched projection).
 *   OWNER_NO_HISTORY — no envelope_ledger rows ever; June seeds at carry 0.
 *
 * The core assertion: batching produces IDENTICAL per-owner numbers to
 * calling the single-client buildEnvelopeMonthOverview for each owner one at
 * a time against the same starting state — proving the GROUP BY MAX(month)
 * anchor batching resolves each owner's OWN anchor month independently
 * (not bleeding one owner's anchor into another's).
 */

import type { CompoundEnv } from "@/lib/db/env";
import {
  buildEnvelopeMonthOverview,
  buildEnvelopeMonthOverviewsForClients,
} from "@/lib/budget-methods/envelope/setup";

jest.mock("@/lib/household", () => ({
  getHouseholdReadScope: jest.fn((userId: string) =>
    Promise.resolve({ userIds: [userId], isShared: false, ownerId: null, householdId: null }),
  ),
}));
jest.mock("@/lib/categories/system", () => ({
  getCashflowExcludedCategoryIdsForUsers: jest.fn().mockResolvedValue([]),
}));

const OWNER_ROLLED      = "00000000-0000-0000-0000-000000000001";
const OWNER_NEEDS_ROLL  = "00000000-0000-0000-0000-000000000002";
const OWNER_NO_HISTORY  = "00000000-0000-0000-0000-000000000003";

const ENV_ROLLED     = "10000000-0000-0000-0000-000000000001";
const ENV_NEEDS_ROLL = "20000000-0000-0000-0000-000000000002";
const ENV_NO_HISTORY = "30000000-0000-0000-0000-000000000003";

const MONTH_APRIL = "2026-04-01";
const MONTH_MAY   = "2026-05-01";
const MONTH_JUNE  = "2026-06-01";

interface EnvelopeRow { id: string; user_id: string; name: string; monthly_funding_cents: number }
interface LedgerRow { user_id: string; envelope_id: string; month: string; funded_cents: number; carry_in_cents: number }
interface MappingRow { user_id: string; transaction_id: string; envelope_id: string }
interface TxnRow { id: string; user_id: string; amount_cents: number; date: string; category_id: null; excluded_from_rate: number }

function fixtures() {
  const envelopes: EnvelopeRow[] = [
    { id: ENV_ROLLED,     user_id: OWNER_ROLLED,     name: "Groceries", monthly_funding_cents: 50_000 },
    { id: ENV_NEEDS_ROLL, user_id: OWNER_NEEDS_ROLL, name: "Dining",    monthly_funding_cents: 30_000 },
    { id: ENV_NO_HISTORY, user_id: OWNER_NO_HISTORY, name: "Fun",       monthly_funding_cents: 10_000 },
  ];
  const ledger: LedgerRow[] = [
    // OWNER_ROLLED: June already materialized.
    { user_id: OWNER_ROLLED, envelope_id: ENV_ROLLED, month: MONTH_JUNE, funded_cents: 50_000, carry_in_cents: 2_000 },
    // OWNER_NEEDS_ROLL: only April+May materialized; June must be derived.
    { user_id: OWNER_NEEDS_ROLL, envelope_id: ENV_NEEDS_ROLL, month: MONTH_APRIL, funded_cents: 30_000, carry_in_cents: 0 },
    { user_id: OWNER_NEEDS_ROLL, envelope_id: ENV_NEEDS_ROLL, month: MONTH_MAY,   funded_cents: 30_000, carry_in_cents: 5_000 },
    // OWNER_NO_HISTORY: nothing ever materialized.
  ];
  const mappings: MappingRow[] = [
    // OWNER_NEEDS_ROLL spent $280 (28_000c) in May against Dining.
    { user_id: OWNER_NEEDS_ROLL, transaction_id: "txn-may-dining", envelope_id: ENV_NEEDS_ROLL },
    // OWNER_ROLLED's June spend (post-roll, feeds spentCents via
    // computeEnvelopeSpendForUsers, NOT the carry chain).
    { user_id: OWNER_ROLLED, transaction_id: "txn-june-groceries", envelope_id: ENV_ROLLED },
  ];
  const txns: TxnRow[] = [
    { id: "txn-may-dining", user_id: OWNER_NEEDS_ROLL, amount_cents: 28_000, date: "2026-05-20", category_id: null, excluded_from_rate: 0 },
    { id: "txn-june-groceries", user_id: OWNER_ROLLED, amount_cents: 12_000, date: "2026-06-05", category_id: null, excluded_from_rate: 0 },
  ];
  return { envelopes, ledger, mappings, txns };
}

/** Builds an independent env bound to a FRESH deep copy of the shared
 *  fixtures — read-only fake (no db.batch), so a stray write attempt from
 *  the code under test throws instead of silently mutating shared state. */
function fakeEnv(): CompoundEnv {
  const { envelopes, ledger, mappings, txns } = fixtures();
  const core = {
    prepare(sql: string) {
      return {
        bind(...args: unknown[]) {
          return {
            async all() {
              if (sql.includes("FROM envelope_buckets")) {
                const userIds = args as string[];
                return {
                  results: envelopes
                    .filter((e) => userIds.includes(e.user_id))
                    .map((e) => ({ id: e.id, user_id: e.user_id, name: e.name, color: null, monthly_funding_cents: e.monthly_funding_cents, sort_order: 0 })),
                };
              }
              if (sql.includes("FROM envelope_ledger") && sql.includes("GROUP BY")) {
                // Batched anchor MAX(month) — args = [...userIds, targetMonth, floor].
                const userIds = args.slice(0, args.length - 2) as string[];
                const targetMonth = args[args.length - 2] as string;
                const floor = args[args.length - 1] as string;
                const byUser = new Map<string, string[]>();
                for (const r of ledger) {
                  if (!userIds.includes(r.user_id)) continue;
                  if (r.month >= targetMonth || r.month < floor) continue;
                  const list = byUser.get(r.user_id) ?? [];
                  list.push(r.month);
                  byUser.set(r.user_id, list);
                }
                return { results: [...byUser.entries()].map(([user_id, months]) => ({ user_id, m: months.sort().at(-1)! })) };
              }
              if (sql.includes("FROM envelope_ledger") && sql.includes("month IN")) {
                // Batched anchor-row fetch — args = [...ownersChunk, ...monthsInChunk].
                // Can't cleanly split without knowing chunk sizes, so just
                // return every row for the given owners; the caller
                // (buildEnvelopeMonthOverviewsForClients) filters by each
                // owner's own resolved anchor month afterward.
                const results = ledger.filter((r) => (args as string[]).includes(r.user_id));
                return { results: results.map((r) => ({ user_id: r.user_id, envelope_id: r.envelope_id, month: r.month, funded_cents: r.funded_cents, carry_in_cents: r.carry_in_cents })) };
              }
              if (sql.includes("FROM envelope_ledger")) {
                // Single-month lookup — args = [...userIds, month] (batched) OR
                // [userId, month] (single-client readEnvelopeMonthRows).
                const month = args.at(-1) as string;
                const userIds = args.slice(0, -1) as string[];
                return {
                  results: ledger
                    .filter((r) => userIds.includes(r.user_id) && r.month === month)
                    .map((r) => ({ user_id: r.user_id, envelope_id: r.envelope_id, month: r.month, funded_cents: r.funded_cents, carry_in_cents: r.carry_in_cents })),
                };
              }
              if (sql.includes("FROM envelope_transaction_mappings")) {
                const userIds = args.slice(0, args.length) as string[]; // may include trailing txn-id chunk; filter both ways below
                const results = mappings.filter((m) => userIds.includes(m.user_id));
                return { results: results.map((m) => ({ user_id: m.user_id, transaction_id: m.transaction_id, envelope_id: m.envelope_id, source: "manual" })) };
              }
              return { results: [] };
            },
            async first() {
              if (sql.includes("MAX(month)")) {
                // Single-client anchor query — args = [userId, targetMonth, floor].
                const [userId, targetMonth, floor] = args as [string, string, string];
                const months = ledger
                  .filter((r) => r.user_id === userId && r.month < targetMonth && r.month >= floor)
                  .map((r) => r.month);
                return { m: months.length > 0 ? months.sort().at(-1)! : null };
              }
              return null;
            },
            async run() {
              throw new Error("unexpected write in a read-only fake — the batched/single-client overview builders must never write");
            },
          };
        },
      };
    },
    async batch() {
      throw new Error("unexpected db.batch() call — buildEnvelopeMonthOverviewsForClients must never write");
    },
  };
  const ledgerDb = {
    prepare(sql: string) {
      return {
        bind(...args: unknown[]) {
          return {
            async all() {
              if (sql.includes("FROM transactions") && sql.includes("date <")) {
                // netSpendByMonthEnvelope(ForUsers): TWO date bounds —
                // args = [...userIds, windowStart, windowEnd].
                const userIds = args.slice(0, args.length - 2) as string[];
                const windowStart = args[args.length - 2] as string;
                const windowEnd = args[args.length - 1] as string;
                const results = txns.filter((t) => userIds.includes(t.user_id) && t.date >= windowStart && t.date < windowEnd);
                return { results: results.map((t) => ({ id: t.id, user_id: t.user_id, amount_cents: t.amount_cents, date: t.date })) };
              }
              if (sql.includes("FROM transactions")) {
                // computeEnvelopeSpendForUsers: ONE date bound (monthStart,
                // no upper end) — args = [...userIds, monthStart].
                const monthStart = args.at(-1) as string;
                const userIds = args.slice(0, -1) as string[];
                const results = txns.filter((t) => userIds.includes(t.user_id) && t.date >= monthStart);
                return {
                  results: results.map((t) => ({
                    id: t.id, user_id: t.user_id, merchant: "test", amount_cents: t.amount_cents,
                    date: t.date, category_id: t.category_id, excluded_from_rate: t.excluded_from_rate,
                  })),
                };
              }
              return { results: [] };
            },
          };
        },
      };
    },
  };
  return { DB_CORE: core, DB_LEDGER: ledgerDb } as unknown as CompoundEnv;
}

describe("buildEnvelopeMonthOverviewsForClients — matches the single-client builder", () => {
  it("resolves each owner's OWN anchor independently (rolled / needs-roll / no-history) and matches buildEnvelopeMonthOverview per owner", async () => {
    const ownerIds = [OWNER_ROLLED, OWNER_NEEDS_ROLL, OWNER_NO_HISTORY];
    const householdOf = (uid: string): string[] => [uid]; // solo everywhere in this fixture

    const batchedEnv = fakeEnv();
    const batched = await buildEnvelopeMonthOverviewsForClients(batchedEnv, ownerIds, MONTH_JUNE, householdOf);

    for (const uid of ownerIds) {
      const singleEnv = fakeEnv(); // independent fake per owner — proves no cross-owner leakage
      const single = await buildEnvelopeMonthOverview(singleEnv, uid, MONTH_JUNE);
      expect(batched.get(uid)).toEqual(single);
    }

    // Spot-check the actual numbers so a shared bug in both builders can't
    // hide behind "they agree with each other but are both wrong".
    const rolled = batched.get(OWNER_ROLLED)!;
    expect(rolled.envelopes).toEqual([
      { id: ENV_ROLLED, name: "Groceries", fundedCents: 50_000, carryInCents: 2_000, availableCents: 52_000, spentCents: 12_000, remainingCents: 40_000 },
    ]);

    const needsRoll = batched.get(OWNER_NEEDS_ROLL)!;
    // May: funded 30_000, carry_in 5_000, net spend 28_000 → June carry_in = 30_000+5_000-28_000 = 7_000.
    expect(needsRoll.envelopes).toEqual([
      { id: ENV_NEEDS_ROLL, name: "Dining", fundedCents: 30_000, carryInCents: 7_000, availableCents: 37_000, spentCents: 0, remainingCents: 37_000 },
    ]);

    const noHistory = batched.get(OWNER_NO_HISTORY)!;
    expect(noHistory.envelopes).toEqual([
      { id: ENV_NO_HISTORY, name: "Fun", fundedCents: 10_000, carryInCents: 0, availableCents: 10_000, spentCents: 0, remainingCents: 10_000 },
    ]);
  });

  it("returns an empty overview for an owner with no active envelopes, without touching the others", async () => {
    const env = fakeEnv();
    const out = await buildEnvelopeMonthOverviewsForClients(
      env, [OWNER_ROLLED, "no-envelopes-owner"], MONTH_JUNE, (uid) => [uid],
    );
    expect(out.get("no-envelopes-owner")).toEqual({
      envelopes: [], fundedTotalCents: 0, carryInTotalCents: 0,
      spentThisMonthCents: 0, remainingTotalCents: 0, envelopesOverBudget: 0, unmappedCount: 0,
    });
    expect(out.get(OWNER_ROLLED)!.envelopes).toHaveLength(1);
  });
});
