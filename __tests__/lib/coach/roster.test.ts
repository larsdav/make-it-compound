/**
 * buildCoachRoster (lib/coach/roster.ts) — the CHUNK/SPEND_SUBCHUNK
 * decoupling fix (perf).
 *
 * CHUNK governs the 5 cheap per-client queries (plaid/budgets/activity/
 * plans/notes); the SPEND query is sub-chunked independently at
 * SPEND_SUBCHUNK because its bind cost compounds (household expansion ×
 * excluded-category ids per member) far faster than the others. These tests
 * pin behavior preservation across the refactor:
 *   1. A household member's spend still attributes back to the owning
 *      client's card (the whole point of the household expansion).
 *   2. A roster large enough to span multiple SPEND_SUBCHUNK sub-batches
 *      still returns every client's correct total — nobody silently drops
 *      at a sub-chunk boundary, and no single spend query's bind count blows
 *      past what a real D1 would accept.
 *
 * `getCashflowExcludedCategoryIdsForUsers` / `transferExclusionClause` run
 * for REAL against the fake DB_CORE (not mocked) so the sub-chunked
 * exclusion-list resolution is actually exercised, not just assumed.
 */

import { buildCoachRoster } from "@/lib/coach/roster";
import { listConnectedCustomers, type ConnectedCustomer } from "@/lib/coach/access";
import { buildClientBudgetSummaries } from "@/lib/budget-methods/coach-summary";
import { getHouseholdMembersForUsers } from "@/lib/household";

jest.mock("@/lib/coach/access", () => ({ listConnectedCustomers: jest.fn() }));
jest.mock("@/lib/budget-methods/coach-summary", () => ({ buildClientBudgetSummaries: jest.fn() }));
jest.mock("@/lib/household", () => ({ getHouseholdMembersForUsers: jest.fn() }));

const COACH = "coach-1";

function customer(id: string, overrides: Partial<ConnectedCustomer> = {}): ConnectedCustomer {
  return {
    connectionId: `conn-${id}`,
    customerId: id,
    fullName: `Client ${id}`,
    connectedAt: "2026-01-01T00:00:00.000Z",
    methodChangedAt: null,
    subscriptionEndedAt: null,
    ...overrides,
  };
}

/** A branching fake D1: transactions/categories/plaid_items/budgets/profiles/
 *  subscriptions/session_notes all live on the SAME fake core+ledger so the
 *  household-expansion + sub-chunked exclusion-list logic runs unmodified. */
function fakeEnv(opts: {
  /** user_id -> transaction rows (amount_cents, only positive/non-excluded
   *  rows matter for this test — kept simple). */
  txnsByUser: Map<string, number>;
  /** Users with an active plaid connection. */
  activeUsers?: Set<string>;
}) {
  const spendQueryCalls: string[][] = []; // each call's bound user-id list, for sub-chunk assertions
  const db = {
    prepare(sql: string) {
      return {
        bind(...args: unknown[]) {
          return {
            async all() {
              if (sql.includes("FROM categories")) {
                // No transfer/reward categories in this fixture — every
                // transaction counts as spend.
                return { results: [] };
              }
              if (sql.includes("FROM transactions")) {
                // args = [...idsSlice, monthStart, ...cashExcl.binds] — cashExcl
                // is empty here (no excluded categories), so just the ids +
                // monthStart precede nothing else.
                const ids = args.slice(0, args.length - 1) as string[];
                spendQueryCalls.push(ids);
                const results = ids
                  .filter((id) => opts.txnsByUser.has(id))
                  .map((id) => ({ user_id: id, spent: opts.txnsByUser.get(id)! }));
                return { results };
              }
              if (sql.includes("FROM plaid_items")) {
                const ids = args as string[];
                const active = opts.activeUsers ?? new Set(opts.txnsByUser.keys());
                return { results: ids.filter((id) => active.has(id)).map((id) => ({ user_id: id, status: "active" })) };
              }
              if (sql.includes("FROM budgets")) return { results: [] };
              if (sql.includes("FROM profiles")) {
                const ids = args as string[];
                return { results: ids.map((id) => ({ id, last_active_at: null, household_id: null })) };
              }
              if (sql.includes("FROM subscriptions")) return { results: [] };
              if (sql.includes("FROM session_notes")) return { results: [] };
              return { results: [] };
            },
            async first() {
              if (sql.includes("session_notes")) return { n: 0 };
              return null;
            },
          };
        },
      };
    },
  };
  return {
    env: { DB_CORE: db, DB_LEDGER: db, DB_SESSIONS: db } as unknown as import("@/lib/db/env").CompoundEnv,
    spendQueryCalls,
  };
}

jest.mock("@/lib/cf-context", () => ({
  getEnvAsync: () => (globalThis as unknown as { __rosterTestEnv: unknown }).__rosterTestEnv,
}));
jest.mock("@/lib/db/ledger", () => ({
  ledgerForUser: (_userId: string, env: unknown) => (env as { DB_LEDGER: unknown }).DB_LEDGER,
}));

beforeEach(() => {
  jest.clearAllMocks();
  jest.mocked(buildClientBudgetSummaries).mockResolvedValue(new Map());
});

describe("buildCoachRoster — household spend attribution survives the CHUNK/SPEND_SUBCHUNK split", () => {
  it("sums a household member's spend back onto the owning client's card", async () => {
    const OWNER = "client-owner";
    const PARTNER = "client-owner-partner"; // shares OWNER's household; not a coach client themselves
    jest.mocked(listConnectedCustomers).mockResolvedValue([customer(OWNER)]);
    jest.mocked(getHouseholdMembersForUsers).mockResolvedValue(new Map([[OWNER, [OWNER, PARTNER]]]));

    const { env, spendQueryCalls } = fakeEnv({
      txnsByUser: new Map([[OWNER, 3_000], [PARTNER, 2_000]]),
    });
    (globalThis as unknown as { __rosterTestEnv: unknown }).__rosterTestEnv = env;

    const roster = await buildCoachRoster(COACH);
    expect(roster.clients).toHaveLength(1);
    expect(roster.clients[0]!.spentCents).toBe(5_000); // 3_000 (owner) + 2_000 (partner)

    // Exactly one spend sub-batch for a 2-member expansion, carrying both ids.
    expect(spendQueryCalls).toHaveLength(1);
    expect(new Set(spendQueryCalls[0])).toEqual(new Set([OWNER, PARTNER]));
  });
});

describe("buildCoachRoster — SPEND_SUBCHUNK boundary", () => {
  it("returns every client's correct spend across multiple spend sub-batches, none dropped", async () => {
    // 25 solo clients (no households) — one more than SPEND_SUBCHUNK(20), so
    // the spend fan-out must split into 2 sub-batches to stay under D1's
    // bind ceiling, while all 25 still fit in ONE outer CHUNK(30) group.
    const ids = Array.from({ length: 25 }, (_, i) => `client-${i}`);
    jest.mocked(listConnectedCustomers).mockResolvedValue(ids.map((id) => customer(id)));
    jest.mocked(getHouseholdMembersForUsers).mockResolvedValue(
      new Map(ids.map((id) => [id, [id]])),
    );

    const txnsByUser = new Map(ids.map((id, i) => [id, (i + 1) * 100]));
    const { env, spendQueryCalls } = fakeEnv({ txnsByUser });
    (globalThis as unknown as { __rosterTestEnv: unknown }).__rosterTestEnv = env;

    const roster = await buildCoachRoster(COACH);
    expect(roster.clients).toHaveLength(25);
    for (const c of roster.clients) {
      const i = ids.indexOf(c.clientId);
      expect(c.spentCents).toBe((i + 1) * 100);
    }

    // Split into 2 spend sub-batches (20 + 5), each safely under the bind cap.
    expect(spendQueryCalls).toHaveLength(2);
    const sizes = spendQueryCalls.map((c) => c.length).sort((a, b) => b - a);
    expect(sizes).toEqual([20, 5]);
    for (const call of spendQueryCalls) expect(call.length).toBeLessThanOrEqual(22);
  });
});
