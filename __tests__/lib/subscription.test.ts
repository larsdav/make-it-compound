/**
 * Tests for lib/subscription.ts — D1 edition.
 *
 * After the Supabase → Cloudflare migration, the helper writes to
 * compound-core.subscriptions via env.DB_CORE. Race-condition handling
 * now keys off the SQLite UNIQUE-constraint error string rather than the
 * Postgres 23505 code.
 */

import { createMockEnv, type MockD1 } from "../../__mocks__/cfEnvMock";

const env = createMockEnv();
jest.mock("@/lib/cf-context", () => ({
  getEnv:      () => env,
  getEnvAsync: () => Promise.resolve(env),
}));

import {
  getSubscription,
  invalidateHouseholdGateCaches,
} from "@/lib/subscription";

const dbCore = env.DB_CORE as unknown as MockD1;
const kv = env.KV_CACHE as unknown as { delete: jest.Mock };

beforeEach(() => {
  jest.clearAllMocks();
  // Reset the chainable stmt so each test starts fresh.
  dbCore._stmt.first.mockResolvedValue(null);
  dbCore._stmt.run.mockResolvedValue({ success: true, meta: { changes: 1 } });
  dbCore.prepare.mockReturnValue(dbCore._stmt);
});

describe("getSubscription", () => {
  it("returns the row when present", async () => {
    const row = { id: "sub-1", user_id: "user-1", plan: "active", status: "active" };
    dbCore._stmt.first.mockResolvedValueOnce(row);
    expect(await getSubscription("user-1")).toEqual(row);
  });

  it("returns null when no row", async () => {
    dbCore._stmt.first.mockResolvedValueOnce(null);
    expect(await getSubscription("user-1")).toBeNull();
  });
});

describe("invalidateHouseholdGateCaches", () => {
  it("busts only the user's own gate cache when they own no household", async () => {
    // households lookup → null (not an owner).
    dbCore._stmt.first.mockResolvedValueOnce(null);

    await invalidateHouseholdGateCaches(env as never, "solo-user");

    expect(kv.delete).toHaveBeenCalledTimes(1);
    expect(kv.delete).toHaveBeenCalledWith("sub-gate:solo-user");
  });

  it("busts the owner + every member when the user owns a household", async () => {
    // households lookup → owned household; member list → owner + 2 members.
    dbCore._stmt.first.mockResolvedValueOnce({ id: "hh-1" });
    dbCore._stmt.all.mockResolvedValueOnce({
      results: [{ id: "owner-1" }, { id: "member-1" }, { id: "member-2" }],
      meta: {}, success: true,
    });

    await invalidateHouseholdGateCaches(env as never, "owner-1");

    const keys = kv.delete.mock.calls.map((c) => c[0]).sort();
    expect(keys).toEqual([
      "sub-gate:member-1",
      "sub-gate:member-2",
      "sub-gate:owner-1",
    ]);
  });

  it("never double-deletes the owner's own key", async () => {
    dbCore._stmt.first.mockResolvedValueOnce({ id: "hh-1" });
    dbCore._stmt.all.mockResolvedValueOnce({
      results: [{ id: "owner-1" }, { id: "member-1" }],
      meta: {}, success: true,
    });

    await invalidateHouseholdGateCaches(env as never, "owner-1");

    const ownerDeletes = kv.delete.mock.calls.filter((c) => c[0] === "sub-gate:owner-1");
    expect(ownerDeletes).toHaveLength(1);
  });
});
