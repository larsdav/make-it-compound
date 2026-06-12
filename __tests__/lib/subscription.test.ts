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
  ensureSubscription,
  getSubscription,
  invalidateHouseholdGateCaches,
} from "@/lib/subscription";
import { TRIAL_DAYS } from "@/schemas/domain/subscription";

const dbCore = env.DB_CORE as unknown as MockD1;
const kv = env.KV_CACHE as unknown as { delete: jest.Mock };

const NOW_ISH = Date.now();
// Derived from the canonical constant so a trial-length change can't
// silently break these assertions.
const TRIAL_LENGTH_MS = TRIAL_DAYS * 24 * 60 * 60 * 1000;

beforeEach(() => {
  jest.clearAllMocks();
  // Reset the chainable stmt so each test starts fresh.
  dbCore._stmt.first.mockResolvedValue(null);
  dbCore._stmt.run.mockResolvedValue({ success: true, meta: { changes: 1 } });
  dbCore.prepare.mockReturnValue(dbCore._stmt);
});

describe("ensureSubscription", () => {
  it("returns the existing row without inserting when one exists", async () => {
    const existing = {
      id: "sub-1",
      user_id: "user-1",
      plan: "legacy_free",
      status: "active",
    };
    // First call (SELECT) returns the existing row → no insert needed.
    dbCore._stmt.first.mockResolvedValueOnce(existing);

    const r = await ensureSubscription("user-1");
    expect(r.created).toBe(false);
    expect(r.subscription).toEqual(existing);
    expect(dbCore._stmt.run).not.toHaveBeenCalled();
  });

  it("creates a free_trial row when none exists", async () => {
    const inserted = {
      id: "sub-new",
      user_id: "user-1",
      plan: "free_trial",
      status: "trialing",
      trial_ends_at: new Date(NOW_ISH + TRIAL_LENGTH_MS).toISOString(),
    };
    // First SELECT → null (no row), INSERT succeeds, second SELECT → inserted.
    dbCore._stmt.first
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(inserted);

    const r = await ensureSubscription("user-1");
    expect(r.subscription.plan).toBe("free_trial");
    expect(r.subscription.status).toBe("trialing");
    expect(dbCore._stmt.run).toHaveBeenCalledTimes(1);
  });

  it("sets trial_ends_at ~TRIAL_DAYS in the future", async () => {
    const before = Date.now();
    dbCore._stmt.first
      .mockResolvedValueOnce(null) // no existing
      .mockResolvedValueOnce({     // re-fetch after insert
        id: "x", user_id: "user-1", plan: "free_trial", status: "trialing",
        trial_ends_at: new Date(before + TRIAL_LENGTH_MS).toISOString(),
      });

    await ensureSubscription("user-1");

    // The bind() call for the INSERT carries trial_ends_at as a string.
    const bindCall = dbCore._stmt.bind.mock.calls.find((c: unknown[]) =>
      c.some((arg: unknown) => typeof arg === "string" && /^\d{4}-\d{2}-\d{2}T/.test(arg)),
    );
    expect(bindCall).toBeTruthy();
    const trialEnds = new Date(
      (bindCall ?? []).find(
        (a: unknown) => typeof a === "string" && /^\d{4}-\d{2}-\d{2}T/.test(a),
      ) as string,
    ).getTime();
    expect(trialEnds).toBeGreaterThan(before + TRIAL_LENGTH_MS - 5_000);
    expect(trialEnds).toBeLessThan(before + TRIAL_LENGTH_MS + 5_000);
  });

  it("handles race condition — duplicate insert returns existing row", async () => {
    const winner = {
      id: "sub-racewinner",
      user_id: "user-1",
      plan: "free_trial",
      status: "trialing",
    };
    dbCore._stmt.first
      .mockResolvedValueOnce(null)     // initial SELECT
      .mockResolvedValueOnce(winner);  // re-fetch after constraint error
    dbCore._stmt.run.mockRejectedValueOnce(new Error("UNIQUE constraint failed: subscriptions.user_id"));

    const r = await ensureSubscription("user-1");
    expect(r.created).toBe(false);
    expect(r.subscription.id).toBe("sub-racewinner");
  });

  it("rethrows non-constraint errors from the insert", async () => {
    dbCore._stmt.first.mockResolvedValueOnce(null);
    dbCore._stmt.run.mockRejectedValueOnce(new Error("DB unreachable"));

    await expect(ensureSubscription("user-1")).rejects.toThrow(/DB unreachable/);
  });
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
