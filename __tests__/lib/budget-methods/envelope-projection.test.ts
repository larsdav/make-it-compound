/**
 * projectEnvelopeMonth / buildEnvelopeMonthOverview — the coach-view
 * read-only twin of ensureEnvelopeMonth (2026-07-10 perf fix).
 *
 * Before this fix, buildEnvelopeMonthOverview (the roster + coach
 * client-detail read) called ensureEnvelopeMonth directly, so a coach's GET
 * triggered an envelope_ledger INSERT batch on the first render after a
 * month rollover — a write side effect on someone else's data from a read
 * endpoint. The fix extracts the carry-chain computation into a shared,
 * non-writing core (computeEnvelopeMonthRows) that both ensureEnvelopeMonth
 * (persists) and projectEnvelopeMonth (does not) call.
 *
 * These tests pin:
 *   1. ensureEnvelopeMonth's write behavior is UNCHANGED — it still issues
 *      exactly one db.batch() INSERT and the row it returns lands in the
 *      table.
 *   2. projectEnvelopeMonth computes BIT-IDENTICAL rows against an
 *      independent (unwritten) copy of the same starting state, and NEVER
 *      calls db.batch().
 *   3. buildEnvelopeMonthOverview (the actual coach-surface entry point)
 *      produces the same funded/carryIn/available figures a client's
 *      ensureEnvelopeMonth-backed read would show, and never writes either.
 */

import type { CompoundEnv } from "@/lib/db/env";
import type { D1Queryable } from "@/lib/db/server-session";
import {
  ensureEnvelopeMonth,
  projectEnvelopeMonth,
  buildEnvelopeMonthOverview,
} from "@/lib/budget-methods/envelope/setup";

jest.mock("@/lib/household", () => ({
  // jest.mock factories are hoisted above module-scope consts, so this
  // derives the solo-user scope from the CALL's own userId rather than
  // closing over the USER constant declared below.
  getHouseholdReadScope: jest.fn((userId: string) =>
    Promise.resolve({ userIds: [userId], isShared: false, ownerId: null, householdId: null }),
  ),
}));
jest.mock("@/lib/categories/system", () => ({
  getCashflowExcludedCategoryIdsForUsers: jest.fn().mockResolvedValue([]),
}));

const USER = "00000000-0000-0000-0000-000000000001";
const ENV_A = "00000000-0000-0000-0000-00000000000a";
const MONTH_MAY  = "2026-05-01";
const MONTH_JUNE = "2026-06-01";

interface LedgerTableRow { id: string; user_id: string; envelope_id: string; month: string; funded_cents: number; carry_in_cents: number }

interface State {
  envelopeLedger: LedgerTableRow[];
  batchCalls: number;
}

function freshState(): State {
  return {
    // May is already materialized: funded 600, carry_in 0.
    envelopeLedger: [
      { id: "led-1", user_id: USER, envelope_id: ENV_A, month: MONTH_MAY, funded_cents: 60_000, carry_in_cents: 0 },
    ],
    batchCalls: 0,
  };
}

/** Builds an independent CompoundEnv-shaped fake bound to `state` — the
 *  envelope_buckets table (1 active envelope, ENV_A, funding 60_000), the
 *  envelope_ledger table (mutable via db.batch), one $550 May transaction
 *  mapped to ENV_A (so June's carry_in derives to 5_000), and the ledger DB
 *  for the transaction read. */
function fakeEnv(state: State): CompoundEnv {
  const core = {
    prepare(sql: string) {
      return {
        bind(...args: unknown[]) {
          return {
            async all() {
              if (sql.includes("FROM envelope_buckets")) {
                return { results: [{ id: ENV_A, name: "Groceries", color: "teal", monthly_funding_cents: 60_000, sort_order: 0 }] };
              }
              if (sql.includes("FROM envelope_ledger")) {
                const [userId, month] = args as [string, string];
                return {
                  results: state.envelopeLedger
                    .filter((r) => r.user_id === userId && r.month === month)
                    .map((r) => ({ envelope_id: r.envelope_id, month: r.month, funded_cents: r.funded_cents, carry_in_cents: r.carry_in_cents })),
                };
              }
              if (sql.includes("FROM envelope_transaction_mappings")) {
                const [userId] = args as [string];
                return { results: userId === USER ? [{ transaction_id: "txn-may", envelope_id: ENV_A }] : [] };
              }
              return { results: [] };
            },
            async first() {
              if (sql.includes("MAX(month)")) {
                const [userId, targetMonth, floor] = args as [string, string, string];
                const months = state.envelopeLedger
                  .filter((r) => r.user_id === userId && r.month < targetMonth && r.month >= floor)
                  .map((r) => r.month);
                return { m: months.length > 0 ? months.sort().at(-1)! : null };
              }
              return null;
            },
            async run() {
              return { meta: { changes: 0 } };
            },
          };
        },
      };
    },
    async batch(statements: Array<{ bind: unknown }>) {
      state.batchCalls += 1;
      // Each statement in this test is one INSERT OR IGNORE INTO
      // envelope_ledger — replay it against `state` using the args the real
      // db.prepare(sql).bind(...) call captured (mirrors the shape
      // lib/budget-methods/envelope/setup.ts actually issues).
      for (const stmt of statements as unknown as Array<{ __sql: string; __args: unknown[] }>) {
        const [id, userId, envelopeId, month, fundedCents, carryInCents] = stmt.__args as [string, string, string, string, number, number];
        const exists = state.envelopeLedger.some((r) => r.user_id === userId && r.envelope_id === envelopeId && r.month === month);
        if (!exists) {
          state.envelopeLedger.push({ id, user_id: userId, envelope_id: envelopeId, month, funded_cents: fundedCents, carry_in_cents: carryInCents });
        }
      }
      return statements.map(() => ({ meta: { changes: 1 } }));
    },
  };
  return { DB_CORE: wrapPrepareForBatch(core), DB_LEDGER: fakeLedgerDb() } as unknown as CompoundEnv;
}

/** Wraps `db.prepare(sql).bind(...args)` so the returned "statement" also
 *  carries its sql/args for `db.batch()` to replay (D1's real batch() takes
 *  already-bound D1PreparedStatement objects; this fake mirrors that shape
 *  minimally). `batch`'s param is typed `never[]` (a subtype of every array
 *  type) purely so any concrete fake's more specific `batch` signature is
 *  accepted here without restating it. */
function wrapPrepareForBatch(
  core: { prepare: (sql: string) => { bind: (...args: unknown[]) => unknown }; batch: (statements: never[]) => Promise<unknown> },
): D1Queryable {
  return {
    prepare(sql: string) {
      const real = core.prepare(sql);
      return {
        bind(...args: unknown[]) {
          const bound = real.bind(...args) as Record<string, unknown>;
          return { ...bound, __sql: sql, __args: args };
        },
      } as unknown as ReturnType<D1Queryable["prepare"]>;
    },
    batch: core.batch as unknown as D1Queryable["batch"],
  } as unknown as D1Queryable;
}

function fakeLedgerDb() {
  return {
    prepare(sql: string) {
      return {
        bind(..._args: unknown[]) {
          return {
            async all() {
              if (sql.includes("FROM transactions")) {
                // The May $550 outflow mapped to ENV_A above.
                return { results: [{ id: "txn-may", amount_cents: 55_000, date: "2026-05-15" }] };
              }
              return { results: [] };
            },
          };
        },
      };
    },
  };
}

describe("ensureEnvelopeMonth vs. projectEnvelopeMonth — identical values, only one writes", () => {
  it("ensureEnvelopeMonth persists the rolled June row via exactly one db.batch() INSERT", async () => {
    const state = freshState();
    const env = fakeEnv(state);

    const { rows, rolled } = await ensureEnvelopeMonth(env.DB_CORE, env, USER, MONTH_JUNE);

    expect(rolled).toBe(true);
    expect(rows).toEqual([{ envelopeId: ENV_A, month: MONTH_JUNE, fundedCents: 60_000, carryInCents: 5_000 }]);
    expect(state.batchCalls).toBe(1);
    // The row actually landed in the table.
    expect(state.envelopeLedger.some((r) => r.month === MONTH_JUNE && r.envelope_id === ENV_A)).toBe(true);
  });

  it("projectEnvelopeMonth computes the SAME row against an independent, unwritten copy of the same starting state — and never calls db.batch()", async () => {
    const writtenState = freshState();
    const writtenEnv = fakeEnv(writtenState);
    const { rows: writtenRows } = await ensureEnvelopeMonth(writtenEnv.DB_CORE, writtenEnv, USER, MONTH_JUNE);

    const projectedState = freshState(); // identical starting fixture, independent instance
    const projectedEnv = fakeEnv(projectedState);
    const { rows: projectedRows } = await projectEnvelopeMonth(projectedEnv.DB_CORE, projectedEnv, USER, MONTH_JUNE);

    expect(projectedRows).toEqual(writtenRows);
    expect(projectedState.batchCalls).toBe(0);
    // Nothing was appended to the projected copy's table — still just May.
    expect(projectedState.envelopeLedger).toHaveLength(1);
    expect(projectedState.envelopeLedger[0]!.month).toBe(MONTH_MAY);
  });

  it("buildEnvelopeMonthOverview (the coach roster/detail entry point) reports the same funded/carryIn/available as the write path, and never writes", async () => {
    const state = freshState();
    const env = fakeEnv(state);

    const overview = await buildEnvelopeMonthOverview(env, USER, MONTH_JUNE);

    expect(overview.envelopes).toEqual([
      {
        id: ENV_A, name: "Groceries",
        fundedCents: 60_000, carryInCents: 5_000, availableCents: 65_000,
        spentCents: 0, remainingCents: 65_000,
      },
    ]);
    expect(state.batchCalls).toBe(0);
    expect(state.envelopeLedger).toHaveLength(1); // still just the May seed row
  });
});
