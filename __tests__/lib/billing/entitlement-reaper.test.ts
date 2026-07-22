/**
 * Entitlement reaper contract tests (lib/billing/entitlement-reaper.ts):
 *   • per-status grace: cancelled 3d / trialing 5d / past_due & paused 21d;
 *   • revoke fires only past grace; warn fires in the lead window; neither
 *     before that;
 *   • a candidate still entitled via another bundle is skipped (never revoked);
 *   • warns are KV-deduped (one per cycle).
 *
 * The candidate-finding SQL and the coach/household/seat coverage re-check are
 * mocked — those are exercised by the gate's own tests — so this isolates the
 * reaper's timing/decision logic.
 */

import { runEntitlementReaper } from "@/lib/billing/entitlement-reaper";
import { entitlementLostAt, type OwnSubRow } from "@/lib/billing/entitlement";

const revokeMock = jest.fn().mockResolvedValue({ attempted: 1, revoked: 1, failed: 0, skippedDev: 0 });
jest.mock("@/lib/plaid/revoke", () => ({
  revokeAllUserPlaidItems: (...args: unknown[]) => revokeMock(...args),
}));

const isEntitledMock = jest.fn().mockResolvedValue(false);
jest.mock("@/lib/billing/entitlement", () => {
  const actual = jest.requireActual("@/lib/billing/entitlement");
  return {
    ...actual,
    isEntitledToApp: (...args: unknown[]) => isEntitledMock(...args),
  };
});

const DAY_MS = 24 * 60 * 60 * 1000;
function daysAgo(n: number): string {
  return new Date(Date.now() - n * DAY_MS).toISOString();
}

type Candidate = OwnSubRow & { user_id: string };

/** Fake env: one page of candidates, KV map, captured email sends. */
function fakeEnv(candidates: Candidate[]) {
  const kv = new Map<string, string>();
  const sent: Array<Record<string, unknown>> = [];
  let served = false;
  const env = {
    DB_CORE: {
      prepare() {
        return {
          bind() {
            return {
              async all() {
                // First call returns the page; subsequent calls (keyset
                // continuation) return empty to end the loop.
                if (served) return { results: [] };
                served = true;
                return { results: candidates };
              },
            };
          },
        };
      },
    },
    KV_CACHE: {
      async get(k: string) { return kv.get(k) ?? null; },
      async put(k: string, v: string) { kv.set(k, v); },
    },
    EMAIL_QUEUE: {
      async send(msg: Record<string, unknown>) { sent.push(msg); },
    },
  };
  return { env: env as never, sent, kv };
}

beforeEach(() => {
  revokeMock.mockClear();
  isEntitledMock.mockClear();
  isEntitledMock.mockResolvedValue(false);
});

function candidate(over: Partial<Candidate>): Candidate {
  return {
    user_id: "u1",
    status: "past_due",
    trial_ends_at: null,
    current_period_ends_at: null,
    entitlement_lost_at: null,
    ...over,
  };
}

describe("runEntitlementReaper", () => {
  it("revokes a past_due user past the 21-day grace", async () => {
    const { env } = fakeEnv([candidate({ status: "past_due", entitlement_lost_at: daysAgo(22) })]);
    const res = await runEntitlementReaper(env);
    expect(revokeMock).toHaveBeenCalledWith("u1", "entitlement_lapsed_reaper");
    expect(res.revoked).toBe(1);
  });

  it("does NOT revoke a past_due user still inside the 21-day grace — warns in the lead window", async () => {
    const { env, sent } = fakeEnv([candidate({ status: "past_due", entitlement_lost_at: daysAgo(18) })]);
    const res = await runEntitlementReaper(env);
    expect(revokeMock).not.toHaveBeenCalled();
    expect(res.warned).toBe(1);
    // reason selects the lapsed-subscription copy branch in renderEmail — the
    // default "reconnect" copy is wrong advice for a churned user.
    expect(sent[0]).toMatchObject({ type: "bank_disconnect_warning", userId: "u1", reason: "entitlement_lapsed" });
  });

  it("neither warns nor revokes early in the grace window", async () => {
    const { env } = fakeEnv([candidate({ status: "past_due", entitlement_lost_at: daysAgo(5) })]);
    const res = await runEntitlementReaper(env);
    expect(revokeMock).not.toHaveBeenCalled();
    expect(res.warned).toBe(0);
  });

  it("uses the shorter cancelled grace (3d)", async () => {
    const { env } = fakeEnv([candidate({ status: "cancelled", entitlement_lost_at: daysAgo(4) })]);
    await runEntitlementReaper(env);
    expect(revokeMock).toHaveBeenCalledWith("u1", "entitlement_lapsed_reaper");
  });

  it("dates an expired trial from trial_ends_at (NULL stamp) and reaps past the 5d grace", async () => {
    const { env } = fakeEnv([
      candidate({ status: "trialing", entitlement_lost_at: null, trial_ends_at: daysAgo(6) }),
    ]);
    await runEntitlementReaper(env);
    expect(revokeMock).toHaveBeenCalledWith("u1", "entitlement_lapsed_reaper");
  });

  it("skips a candidate still entitled via another bundle", async () => {
    isEntitledMock.mockResolvedValue(true);
    const { env } = fakeEnv([candidate({ status: "past_due", entitlement_lost_at: daysAgo(99) })]);
    const res = await runEntitlementReaper(env);
    expect(revokeMock).not.toHaveBeenCalled();
    expect(res.skipped).toBe(1);
  });

  it("dedups the warning email across runs", async () => {
    const { env, sent } = fakeEnv([candidate({ status: "past_due", entitlement_lost_at: daysAgo(18) })]);
    await runEntitlementReaper(env);
    // Same KV is reused; re-running should not re-send.
    const { env: env2, sent: sent2, kv: kv2 } = fakeEnv([
      candidate({ status: "past_due", entitlement_lost_at: daysAgo(18) }),
    ]);
    // Seed the dedup key as if the first run set it.
    kv2.set("reap-warn:u1", "1");
    await runEntitlementReaper(env2);
    expect(sent).toHaveLength(1);
    expect(sent2).toHaveLength(0);
  });
});

describe("entitlementLostAt", () => {
  const base: OwnSubRow = { status: "past_due", trial_ends_at: null, current_period_ends_at: null, entitlement_lost_at: null };

  it("returns the stamp when present", () => {
    expect(entitlementLostAt({ ...base, entitlement_lost_at: "2026-01-01T00:00:00Z" })).toBe("2026-01-01T00:00:00Z");
  });

  it("falls back to trial_ends_at for an expired trial with no stamp", () => {
    const t = daysAgo(2);
    expect(entitlementLostAt({ ...base, status: "trialing", trial_ends_at: t })).toBe(t);
  });

  it("returns null for a non-expired trial", () => {
    const future = new Date(Date.now() + 5 * DAY_MS).toISOString();
    expect(entitlementLostAt({ ...base, status: "trialing", trial_ends_at: future })).toBeNull();
  });

  it("returns null when it can't date the loss", () => {
    expect(entitlementLostAt(base)).toBeNull();
  });
});
