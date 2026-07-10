/**
 * Tests for lib/billing/entitlement.ts — isEntitledToApp's platform-admin
 * override (the 2026-07-06 incident fix).
 *
 * The founder's cancelled personal sub must never trigger the churn teardown
 * (Paddle-webhook Plaid revoke, entitlement reaper) that keys off this check.
 * Rules under test:
 *   • Gate-denied user whose profiles row matches ADMIN_EMAIL + role='admin'
 *     → entitled.
 *   • Either signal missing (email mismatch, role mismatch, ADMIN_EMAIL
 *     unset) → NOT entitled (fails closed).
 *   • Admin-lookup D1 error → NOT entitled (fails closed).
 *   • Gate-allowed user → entitled WITHOUT the admin lookup (no extra read).
 */

import { isEntitledToApp } from "@/lib/billing/entitlement";

const ADMIN_ID = "admin-user-1";
const ADMIN_EMAIL = "founder@example.com";

// ── D1 mock ───────────────────────────────────────────────────────────────────
// isEntitledToApp issues .first() reads in a fixed order for a caller passing
// ownSub explicitly: coach_subscriptions → profiles(household_id) →
// sponsored_seats → [admin override: profiles(role,email)]. Queue results in
// that order; an Error entry makes that read reject.
function dbReturning(...firsts: unknown[]) {
  let i = 0;
  const stmt = {
    bind: jest.fn(),
    first: jest.fn(() => {
      const v = firsts[i++] ?? null;
      return v instanceof Error ? Promise.reject(v) : Promise.resolve(v);
    }),
  };
  stmt.bind.mockReturnValue(stmt);
  return { prepare: jest.fn(() => stmt), _stmt: stmt };
}

/** Cancelled own sub — gateForApp denies, so only the override can entitle. */
const CANCELLED_SUB = {
  status: "cancelled" as const,
  trial_ends_at: null,
  current_period_ends_at: null,
  entitlement_lost_at: "2026-07-06T13:03:59Z",
};

const NOW = new Date("2026-07-07T12:00:00Z");

describe("isEntitledToApp — platform-admin override", () => {
  const savedAdminEmail = process.env.ADMIN_EMAIL;
  afterEach(() => {
    if (savedAdminEmail === undefined) delete process.env.ADMIN_EMAIL;
    else process.env.ADMIN_EMAIL = savedAdminEmail;
  });

  it("entitles the gate-denied founder (role='admin' + ADMIN_EMAIL match)", async () => {
    process.env.ADMIN_EMAIL = ADMIN_EMAIL;
    const DB = dbReturning(
      null, // coach_subscriptions
      null, // profiles household_id
      null, // sponsored_seats
      { role: "admin", email: ADMIN_EMAIL }, // admin override lookup
    );
    expect(await isEntitledToApp({ DB_CORE: DB as never }, ADMIN_ID, CANCELLED_SUB, NOW)).toBe(true);
  });

  it("matches ADMIN_EMAIL case-insensitively", async () => {
    process.env.ADMIN_EMAIL = ADMIN_EMAIL.toUpperCase();
    const DB = dbReturning(null, null, null, { role: "admin", email: ADMIN_EMAIL });
    expect(await isEntitledToApp({ DB_CORE: DB as never }, ADMIN_ID, CANCELLED_SUB, NOW)).toBe(true);
  });

  it("fails closed when ADMIN_EMAIL is unset — role='admin' alone never widens the gate", async () => {
    delete process.env.ADMIN_EMAIL;
    const DB = dbReturning(null, null, null, { role: "admin", email: ADMIN_EMAIL });
    expect(await isEntitledToApp({ DB_CORE: DB as never }, ADMIN_ID, CANCELLED_SUB, NOW)).toBe(false);
  });

  it("fails closed on email mismatch (two-signal: env value alone never entitles)", async () => {
    process.env.ADMIN_EMAIL = ADMIN_EMAIL;
    const DB = dbReturning(null, null, null, { role: "admin", email: "other@example.com" });
    expect(await isEntitledToApp({ DB_CORE: DB as never }, "u-2", CANCELLED_SUB, NOW)).toBe(false);
  });

  it("fails closed on role mismatch (a role downgrade closes the override)", async () => {
    process.env.ADMIN_EMAIL = ADMIN_EMAIL;
    const DB = dbReturning(null, null, null, { role: "user", email: ADMIN_EMAIL });
    expect(await isEntitledToApp({ DB_CORE: DB as never }, ADMIN_ID, CANCELLED_SUB, NOW)).toBe(false);
  });

  it("fails closed when the admin lookup itself errors", async () => {
    process.env.ADMIN_EMAIL = ADMIN_EMAIL;
    const DB = dbReturning(null, null, null, new Error("d1 blip"));
    expect(await isEntitledToApp({ DB_CORE: DB as never }, ADMIN_ID, CANCELLED_SUB, NOW)).toBe(false);
  });

  it("skips the admin lookup entirely when the gate already allows", async () => {
    process.env.ADMIN_EMAIL = ADMIN_EMAIL;
    const DB = dbReturning(null, null, null); // no 4th read queued
    const activeSub = {
      status: "active" as const,
      trial_ends_at: null,
      current_period_ends_at: null,
      entitlement_lost_at: null,
    };
    expect(await isEntitledToApp({ DB_CORE: DB as never }, "u-3", activeSub, NOW)).toBe(true);
    // coach + household + seat reads only — no profiles(role,email) read.
    expect(DB._stmt.first).toHaveBeenCalledTimes(3);
  });
});

describe("isEntitledToApp — read shape (2026-07-10 perf fix: parallel reads + started_at ordering)", () => {
  it("orders sponsored_seats by started_at, not created_at (matches the recency index + middleware's identical query)", async () => {
    const DB = dbReturning(null, null, null); // coachSub, profile(household_id), seat
    await isEntitledToApp({ DB_CORE: DB as never }, "u1", CANCELLED_SUB, NOW);
    const seatCall = (DB.prepare as jest.Mock).mock.calls.find(([sql]: [string]) => sql.includes("sponsored_seats"));
    expect(seatCall?.[0]).toContain("ORDER BY started_at DESC");
    expect(seatCall?.[0]).not.toMatch(/ORDER BY created_at/);
  });

  it("still resolves household-owner coverage correctly now that it runs after the parallel batch (previously untested path)", async () => {
    const DB = dbReturning(
      null,                                            // coach_subscriptions
      { household_id: "hh-1" },                        // profiles household_id
      null,                                             // sponsored_seats
      { owner_status: "active", owner_trial: null },    // households/owner sub — dependent read, after the batch
    );
    const noOwnSub = {
      status: "cancelled" as const, trial_ends_at: null,
      current_period_ends_at: null, entitlement_lost_at: "2026-01-01T00:00:00Z",
    };
    // Member's own sub is cancelled/denied, but the household owner's active
    // sub covers them — gateForApp's household-bundle branch allows without
    // ever touching the admin override.
    expect(await isEntitledToApp({ DB_CORE: DB as never }, "member-1", noOwnSub, NOW)).toBe(true);
  });

  it("a thrown own-sub read (ownSub undefined) propagates instead of resolving false (fail-closed, matches prior sequential behavior)", async () => {
    const DB = dbReturning(new Error("d1 blip")); // the own-sub read itself throws
    await expect(isEntitledToApp({ DB_CORE: DB as never }, "u1")).rejects.toThrow("d1 blip");
  });
});
