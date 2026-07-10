/**
 * Tests for lib/billing/tier.ts — Compound Plus feature-tier resolution.
 *
 * Rules under test:
 *   • Own access-granting (active/trialing) Plus sub → 'plus'.
 *   • A non-granting (cancelled/past_due) Plus sub does NOT confer Plus.
 *   • Household member inherits the OWNER's tier ("partner included").
 *   • Everything else → 'base'.
 *   • Fast path = the warmed gate KV cache (no D1); cold path = D1 reads.
 */

import { resolvePlanTier, isPlusTier } from "@/lib/billing/tier";
import type { GateCacheShape } from "@/lib/subscription";

// ── KV gate-cache mock ────────────────────────────────────────────────────────
function kvWith(shape: GateCacheShape | null) {
  return {
    get: jest.fn().mockResolvedValue(shape ? JSON.stringify(shape) : null),
    put: jest.fn(),
    delete: jest.fn(),
  };
}

// ── D1 mock that returns a queued sequence of .first() results ────────────────
interface MockStmt { bind: jest.Mock; first: jest.Mock }
function dbReturning(...firsts: unknown[]) {
  let i = 0;
  const stmt: MockStmt = {
    bind: jest.fn(),
    first: jest.fn(() => Promise.resolve(firsts[i++] ?? null)),
  };
  stmt.bind.mockReturnValue(stmt);
  return { prepare: jest.fn(() => stmt), _stmt: stmt };
}

function gate(over: Partial<GateCacheShape> = {}): GateCacheShape {
  return { sub: null, coachSub: null, ...over };
}

describe("resolvePlanTier — fast path (gate cache)", () => {
  const DB = dbReturning(); // should never be touched on a cache hit

  it("own active Plus sub → plus", async () => {
    const env = { DB_CORE: DB as never, KV_CACHE: kvWith(gate({ sub: { status: "active", trial_ends_at: null, plan_tier: "plus" } })) as never };
    expect(await resolvePlanTier("u1", env)).toBe("plus");
    expect(DB.prepare).not.toHaveBeenCalled(); // no D1 hit
  });

  it("own trialing Plus sub → plus (trial counts)", async () => {
    const env = { DB_CORE: DB as never, KV_CACHE: kvWith(gate({ sub: { status: "trialing", trial_ends_at: "2026-07-01", plan_tier: "plus" } })) as never };
    expect(await resolvePlanTier("u1", env)).toBe("plus");
  });

  it("own CANCELLED Plus sub → base (non-granting tier doesn't count)", async () => {
    const env = { DB_CORE: DB as never, KV_CACHE: kvWith(gate({ sub: { status: "cancelled", trial_ends_at: null, plan_tier: "plus" } })) as never };
    expect(await resolvePlanTier("u1", env)).toBe("base");
  });

  it("household member inherits the owner's Plus", async () => {
    const env = { DB_CORE: DB as never, KV_CACHE: kvWith(gate({
      sub: { status: "active", trial_ends_at: null, plan_tier: "base" }, // own is base
      isHouseholdMember: true,
      householdOwnerSub: { status: "active", trial_ends_at: null, plan_tier: "plus" },
    })) as never };
    expect(await resolvePlanTier("u1", env)).toBe("plus");
  });

  it("member of a BASE owner → base", async () => {
    const env = { DB_CORE: DB as never, KV_CACHE: kvWith(gate({
      sub: null, isHouseholdMember: true,
      householdOwnerSub: { status: "active", trial_ends_at: null, plan_tier: "base" },
    })) as never };
    expect(await resolvePlanTier("u1", env)).toBe("base");
  });

  it("legacy cache entry without plan_tier → base (undefined reads as base)", async () => {
    const env = { DB_CORE: DB as never, KV_CACHE: kvWith(gate({ sub: { status: "active", trial_ends_at: null } })) as never };
    expect(await resolvePlanTier("u1", env)).toBe("base");
  });
});

describe("resolvePlanTier — cold path (D1, cache miss / no KV)", () => {
  it("own active Plus sub → plus (first D1 read)", async () => {
    const env = { DB_CORE: dbReturning({ status: "active", plan_tier: "plus" }) as never };
    expect(await resolvePlanTier("u1", env)).toBe("plus");
  });

  it("own base, member inherits owner Plus (second D1 read)", async () => {
    const env = { DB_CORE: dbReturning(
      { status: "active", plan_tier: "base" },   // own sub
      { status: "active", plan_tier: "plus" },   // household owner sub
    ) as never };
    expect(await resolvePlanTier("u1", env)).toBe("plus");
  });

  it("no sub + not a member → base", async () => {
    const env = { DB_CORE: dbReturning(null, null) as never };
    expect(await resolvePlanTier("u1", env)).toBe("base");
  });

  it("cache miss falls through to D1 even when KV is present", async () => {
    const env = { DB_CORE: dbReturning({ status: "active", plan_tier: "plus" }) as never, KV_CACHE: kvWith(null) as never };
    expect(await resolvePlanTier("u1", env)).toBe("plus");
  });

  it("isPlusTier mirrors resolvePlanTier", async () => {
    const env = { DB_CORE: dbReturning({ status: "active", plan_tier: "base" }, null) as never };
    expect(await isPlusTier("u1", env)).toBe(false);
  });
});

describe("resolvePlanTier — prefetched-row fast path (2026-07-10)", () => {
  it("own active Plus row provided → plus, with ZERO D1/KV reads", async () => {
    const DB = dbReturning(); // nothing queued — any unexpected read surfaces as null, not a false positive
    const kv = kvWith(null);
    const env = { DB_CORE: DB as never, KV_CACHE: kv as never };
    const result = await resolvePlanTier("u1", env, { ownSub: { status: "active", plan_tier: "plus" } });
    expect(result).toBe("plus");
    expect(DB.prepare).not.toHaveBeenCalled();
    expect(kv.get).not.toHaveBeenCalled();
  });

  it("own base + prefetched household-owner Plus row → plus", async () => {
    const DB = dbReturning();
    const env = { DB_CORE: DB as never };
    const result = await resolvePlanTier("u1", env, {
      ownSub:            { status: "active", plan_tier: "base" },
      householdOwnerSub: { status: "trialing", plan_tier: "plus" },
    });
    expect(result).toBe("plus");
    expect(DB.prepare).not.toHaveBeenCalled();
  });

  it("ownSub explicitly null (fetched this request, no row) + no household → base, still zero D1", async () => {
    const DB = dbReturning();
    const env = { DB_CORE: DB as never };
    const result = await resolvePlanTier("u1", env, { ownSub: null });
    expect(result).toBe("base");
    expect(DB.prepare).not.toHaveBeenCalled();
  });

  it("own CANCELLED Plus row provided → base (non-granting status doesn't count, matches cold path rule)", async () => {
    const DB = dbReturning();
    const env = { DB_CORE: DB as never };
    const result = await resolvePlanTier("u1", env, { ownSub: { status: "cancelled", plan_tier: "plus" } });
    expect(result).toBe("base");
  });

  it("omitting ownSub (opts present with only callerEmail) still falls through to the normal KV/D1 path", async () => {
    const env = { DB_CORE: dbReturning({ status: "active", plan_tier: "plus" }) as never };
    const result = await resolvePlanTier("u1", env, { callerEmail: "someone@test.com" });
    expect(result).toBe("plus"); // resolved via the cold D1 path, not the prefetch
  });
});
