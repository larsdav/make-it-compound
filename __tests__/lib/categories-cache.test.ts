/**
 * Tests for lib/categories-cache.ts
 *
 * Contracts:
 *   - getCategoriesForUser: cache HIT returns parsed data without querying D1
 *   - getCategoriesForUser: cache MISS queries D1, INCLUDES archived rows
 *     (v4 — resolve-vs-offer rule), stores in KV
 *   - getCategoriesForUser: handles corrupted KV JSON gracefully
 *   - invalidateCategoriesForUser: deletes the KV key
 *   - getCategoriesForScope: full un-deduped union (resolution list)
 *   - getActiveCategoriesForScope: active only, deduplicated by
 *     case-insensitive name (picker list)
 *   - getCategoriesForScope: empty userIds returns empty list
 */

import {
  getCategoriesForUser,
  getCategoriesForScope,
  getActiveCategoriesForScope,
  activeCategories,
  pickerCategories,
  invalidateCategoriesForUser,
} from "@/lib/categories-cache";
import { createMockEnv } from "../../__mocks__/cfEnvMock";

const env = createMockEnv();
const USER_A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const USER_B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";

function makeRow(overrides = {}) {
  return {
    id:          "cat-001",
    name:        "Groceries",
    icon:        "🛒",
    color:       "#4CAF50",
    is_income:   0,
    is_archived: 0,
    sort_order:  10,
    flow_role:   null,
    ...overrides,
  };
}

beforeEach(() => {
  jest.clearAllMocks();
  const stmt = env.DB_CORE._stmt;
  env.DB_CORE.prepare.mockReturnValue(stmt);
  stmt.bind.mockReturnValue(stmt);
  env.KV_CACHE.get.mockResolvedValue(null);
  env.KV_CACHE.put.mockResolvedValue(undefined);
  env.KV_CACHE.delete.mockResolvedValue(undefined);
});

describe("getCategoriesForUser", () => {
  it("returns cached data without hitting D1 on a cache HIT", async () => {
    const cached = JSON.stringify([{ id: "cat-001", name: "Groceries", icon: "🛒", color: "#4CAF50", is_income: false }]);
    env.KV_CACHE.get.mockResolvedValue(cached);

    const result = await getCategoriesForUser(USER_A, env as never);

    expect(result).toHaveLength(1);
    expect(result[0]!.name).toBe("Groceries");
    expect(env.DB_CORE.prepare).not.toHaveBeenCalled();
  });

  it("queries D1 on cache MISS, INCLUDES archived rows (flagged), and caches result", async () => {
    env.DB_CORE._stmt.all.mockResolvedValue({
      success: true, meta: {},
      results: [
        makeRow({ id: "cat-001", name: "Groceries", is_archived: 0 }),
        makeRow({ id: "cat-002", name: "Old Category", is_archived: 1 }),
      ],
    });

    const result = await getCategoriesForUser(USER_A, env as never);

    // Archived rows are INCLUDED (v4): historical transactions must still
    // resolve their category name/icon after an archive. Offering surfaces
    // filter via activeCategories/pickerCategories instead.
    expect(result).toHaveLength(2);
    const archived = result.find((c) => c.id === "cat-002")!;
    expect(archived.is_archived).toBe(true);
    const active = result.find((c) => c.id === "cat-001")!;
    expect(active.is_archived).toBe(false);
    // KV must have been populated
    expect(env.KV_CACHE.put).toHaveBeenCalledWith(
      `categories:${USER_A}:v4`,
      expect.any(String),
      expect.objectContaining({ expirationTtl: expect.any(Number) }),
    );
  });

  it("serializes is_income=1 as is_income:true boolean", async () => {
    env.DB_CORE._stmt.all.mockResolvedValue({
      success: true, meta: {},
      results: [makeRow({ is_income: 1, name: "Salary", id: "inc-1" })],
    });

    const result = await getCategoriesForUser(USER_A, env as never);
    expect(result[0]!.is_income).toBe(true);
  });

  it("serializes valid flow_role values", async () => {
    env.DB_CORE._stmt.all.mockResolvedValue({
      success: true, meta: {},
      results: [makeRow({ flow_role: "saving" })],
    });
    const result = await getCategoriesForUser(USER_A, env as never);
    expect(result[0]!.flow_role).toBe("saving");
  });

  it("treats invalid flow_role as null", async () => {
    env.DB_CORE._stmt.all.mockResolvedValue({
      success: true, meta: {},
      results: [makeRow({ flow_role: "not_a_valid_role" })],
    });
    const result = await getCategoriesForUser(USER_A, env as never);
    expect(result[0]!.flow_role).toBeNull();
  });

  it("falls through to D1 when cached JSON is corrupted", async () => {
    env.KV_CACHE.get.mockResolvedValue("{broken-json");
    env.DB_CORE._stmt.all.mockResolvedValue({ success: true, meta: {}, results: [] });
    const result = await getCategoriesForUser(USER_A, env as never);
    expect(result).toEqual([]);
    expect(env.DB_CORE.prepare).toHaveBeenCalled();
  });

  it("uses the correct KV key (categories:userId:v4)", async () => {
    env.DB_CORE._stmt.all.mockResolvedValue({ success: true, meta: {}, results: [] });
    await getCategoriesForUser(USER_A, env as never);
    expect(env.KV_CACHE.get).toHaveBeenCalledWith(`categories:${USER_A}:v4`);
  });
});

describe("invalidateCategoriesForUser", () => {
  it("deletes the correct KV key", async () => {
    await invalidateCategoriesForUser(USER_A, env as never);
    expect(env.KV_CACHE.delete).toHaveBeenCalledWith(`categories:${USER_A}:v4`);
  });
});

describe("activeCategories / pickerCategories", () => {
  const list = [
    { id: "a-1", name: "Groceries", icon: "", color: "", is_income: false, is_archived: false },
    { id: "a-2", name: "Old",       icon: "", color: "", is_income: false, is_archived: true },
    { id: "b-1", name: "groceries", icon: "", color: "", is_income: false, is_archived: false },
  ];

  it("activeCategories drops archived rows only", () => {
    const out = activeCategories(list);
    expect(out.map((c) => c.id)).toEqual(["a-1", "b-1"]);
  });

  it("pickerCategories drops archived AND dedups by case-insensitive name", () => {
    const out = pickerCategories(list);
    expect(out.map((c) => c.id)).toEqual(["a-1"]);
  });
});

describe("getCategoriesForScope", () => {
  it("returns empty array for empty userIds", async () => {
    const result = await getCategoriesForScope([], env as never);
    expect(result).toEqual([]);
  });

  it("returns the FULL un-deduped union — same-named categories from both members keep their ids", async () => {
    // Resolution contract: a household member's transactions reference THEIR
    // category ids — dropping a same-named duplicate from the lookup list
    // would render that member's rows "Uncategorized".
    const userACats = JSON.stringify([
      { id: "a-groceries", name: "Groceries", icon: "🛒", color: "#green", is_income: false, is_archived: false },
    ]);
    const userBCats = JSON.stringify([
      { id: "b-groceries", name: "Groceries", icon: "🛒", color: "#blue", is_income: false, is_archived: false },
      { id: "b-dining",    name: "Dining",    icon: "🍽", color: "#red",  is_income: false, is_archived: true },
    ]);
    env.KV_CACHE.get
      .mockResolvedValueOnce(userACats)  // USER_A
      .mockResolvedValueOnce(userBCats); // USER_B

    const result = await getCategoriesForScope([USER_A, USER_B], env as never);

    // No dedup, archived included — all three rows resolve by id.
    expect(result.map((c) => c.id)).toEqual(["a-groceries", "b-groceries", "b-dining"]);
  });
});

describe("getActiveCategoriesForScope", () => {
  it("dedups by case-insensitive name and drops archived (picker list)", async () => {
    const userACats = JSON.stringify([
      { id: "a-1", name: "GROCERIES", icon: "", color: "", is_income: false, is_archived: false },
      { id: "a-2", name: "Old",       icon: "", color: "", is_income: false, is_archived: true },
    ]);
    const userBCats = JSON.stringify([
      { id: "b-1", name: "groceries", icon: "", color: "", is_income: false, is_archived: false },
      { id: "b-2", name: "Dining",    icon: "", color: "", is_income: false, is_archived: false },
    ]);
    env.KV_CACHE.get
      .mockResolvedValueOnce(userACats)
      .mockResolvedValueOnce(userBCats);

    const result = await getActiveCategoriesForScope([USER_A, USER_B], env as never);

    // GROCERIES/groceries collapse to USER_A's copy (first-wins); the
    // archived "Old" is never offered.
    expect(result.map((c) => c.id)).toEqual(["a-1", "b-2"]);
  });
});
