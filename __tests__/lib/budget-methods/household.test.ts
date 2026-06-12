/**
 * Gap 2 — household budget-view resolution rules (lib/budget-methods/household.ts):
 *   1. solo / owner → own budget
 *   2. member with own active setup → own budget
 *   3. member without setup, owner has one → partner view of the owner's
 *   4. neither has a setup → own
 */

import { getBudgetView, getBudgetOwnerId } from "@/lib/budget-methods/household";
import type { CompoundEnv } from "@/lib/db/env";

const USER  = "00000000-0000-0000-0000-000000000002";
const OWNER = "00000000-0000-0000-0000-000000000009";

interface Fake {
  /** Caller's household (null = solo). */
  household?: { householdId: string; ownerId: string } | null;
  /** user_ids with an ACTIVE budget_setup row. */
  setupOwnerIds?: string[];
  ownerName?: string | null;
}

function fakeEnv(rows: Fake): CompoundEnv {
  const db = {
    prepare(sql: string) {
      return {
        bind() {
          return {
            async first() {
              if (sql.includes("households h")) {
                return rows.household
                  ? { household_id: rows.household.householdId, owner_id: rows.household.ownerId }
                  : null;
              }
              if (sql.includes("full_name")) return { full_name: rows.ownerName ?? "Alex Owner" };
              return null;
            },
            async all() {
              if (sql.includes("SELECT user_id FROM budget_setup")) {
                return { results: (rows.setupOwnerIds ?? []).map((user_id) => ({ user_id })) };
              }
              if (sql.includes("FROM profiles WHERE household_id")) {
                const ids = rows.household ? [rows.household.ownerId, USER] : [USER];
                return { results: ids.map((id) => ({ id })) };
              }
              return { results: [] };
            },
          };
        },
      };
    },
  };
  const kv = { get: async () => null, put: async () => undefined, delete: async () => undefined };
  return { DB_CORE: db, KV_CACHE: kv } as unknown as CompoundEnv;
}

describe("getBudgetView", () => {
  it("solo user views their own budget", async () => {
    const v = await getBudgetView(fakeEnv({}), USER);
    expect(v).toEqual({ budgetOwnerId: USER, isPartnerView: false, ownerName: null });
  });

  it("the household owner views their own budget", async () => {
    const v = await getBudgetView(
      fakeEnv({ household: { householdId: "hh-1", ownerId: USER }, setupOwnerIds: [USER] }),
      USER,
    );
    expect(v.budgetOwnerId).toBe(USER);
    expect(v.isPartnerView).toBe(false);
  });

  it("a member with their own active setup keeps their own budget", async () => {
    const v = await getBudgetView(
      fakeEnv({ household: { householdId: "hh-1", ownerId: OWNER }, setupOwnerIds: [USER, OWNER] }),
      USER,
    );
    expect(v.budgetOwnerId).toBe(USER);
    expect(v.isPartnerView).toBe(false);
  });

  it("a member without a setup follows the owner's budget (partner view)", async () => {
    const v = await getBudgetView(
      fakeEnv({
        household:     { householdId: "hh-1", ownerId: OWNER },
        setupOwnerIds: [OWNER],
        ownerName:     "Dana Larsen",
      }),
      USER,
    );
    expect(v).toEqual({ budgetOwnerId: OWNER, isPartnerView: true, ownerName: "Dana Larsen" });
    expect(await getBudgetOwnerId(
      fakeEnv({ household: { householdId: "hh-1", ownerId: OWNER }, setupOwnerIds: [OWNER] }),
      USER,
    )).toBe(OWNER);
  });

  it("a member views their own budget when the owner has no setup either", async () => {
    const v = await getBudgetView(
      fakeEnv({ household: { householdId: "hh-1", ownerId: OWNER }, setupOwnerIds: [] }),
      USER,
    );
    expect(v.budgetOwnerId).toBe(USER);
    expect(v.isPartnerView).toBe(false);
  });
});
