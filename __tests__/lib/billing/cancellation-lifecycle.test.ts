/**
 * Cancellation/reactivation lifecycle contract tests (Gap 5) for
 * lib/billing/cancellation-lifecycle.ts:
 *   • cancellation stamps budget_setup.cancelled_at on the active row only,
 *     snapshots the method to profiles.last_active_method, soft-pauses the
 *     coach connection, and notifies coach + household members — never a
 *     DELETE anywhere;
 *   • reactivation inside 12 months clears cancelled_at (pure un-cancel);
 *     past 12 months it archives the row as 'expired' and clears the
 *     snapshot;
 *   • the coach connection is restored (inactive_at cleared) and the
 *     restored/needs-Plaid-reconnect state is reported.
 *
 * Runs against an in-memory fake that pattern-matches the module's SQL.
 */

import {
  applyCancellationLifecycle,
  applyReactivationLifecycle,
  RESTORE_WINDOW_DAYS,
} from "@/lib/billing/cancellation-lifecycle";

jest.mock("@/lib/audit", () => ({
  writeAuditLog: jest.fn().mockResolvedValue(undefined),
}));
jest.mock("@/lib/subscription", () => ({
  invalidateProfileCache: jest.fn().mockResolvedValue(undefined),
}));

import { writeAuditLog } from "@/lib/audit";

const USER = "00000000-0000-0000-0000-000000000001";
const COACH = "00000000-0000-0000-0000-0000000000c0";
const MEMBER = "00000000-0000-0000-0000-0000000000fe";

interface FakeState {
  setup: {
    id: string;
    budget_method: string;
    cancelled_at: string | null;
    archived_at: string | null;
    archived_reason: string | null;
  } | null;
  profile: {
    full_name: string | null;
    last_active_method: string | null;
    reactivated_at: string | null;
    reactivation_count: number;
  };
  coachConn: { coach_id: string; status: string; inactive_at: string | null } | null;
  ownsHousehold: boolean;
  householdMemberIds: string[];
  hasLivePlaidItem: boolean;
}

interface FakeEnv {
  state: FakeState;
  sent: Array<Record<string, unknown>>;
  env: {
    DB_CORE: unknown;
    KV_CACHE: unknown;
    EMAIL_QUEUE: { send: (msg: unknown) => Promise<void> };
  };
}

function fakeEnv(partial: Partial<FakeState> = {}): FakeEnv {
  const state: FakeState = {
    setup: {
      id: "setup-1",
      budget_method: "zero_based",
      cancelled_at: null,
      archived_at: null,
      archived_reason: null,
    },
    profile: { full_name: "Dana Smith", last_active_method: null, reactivated_at: null, reactivation_count: 0 },
    coachConn: { coach_id: COACH, status: "active", inactive_at: null },
    ownsHousehold: false,
    householdMemberIds: [],
    hasLivePlaidItem: true,
    ...partial,
  };
  const sent: Array<Record<string, unknown>> = [];

  function exec(sql: string, binds: unknown[]): unknown {
    const s = state;
    // ── budget_setup ──
    if (sql.includes("SELECT budget_method FROM budget_setup")) {
      return s.setup ? { budget_method: s.setup.budget_method } : null;
    }
    if (sql.includes("SELECT id, budget_method, cancelled_at FROM budget_setup")) {
      return s.setup && s.setup.archived_at === null && s.setup.cancelled_at !== null
        ? { id: s.setup.id, budget_method: s.setup.budget_method, cancelled_at: s.setup.cancelled_at }
        : null;
    }
    if (sql.includes("UPDATE budget_setup") && sql.includes("SET cancelled_at") && !sql.includes("= NULL")) {
      if (s.setup && s.setup.archived_at === null && s.setup.cancelled_at === null) {
        s.setup.cancelled_at = new Date().toISOString();
      }
      return null;
    }
    if (sql.includes("UPDATE budget_setup") && sql.includes("cancelled_at = NULL")) {
      if (s.setup && s.setup.id === binds[0]) s.setup.cancelled_at = null;
      return null;
    }
    if (sql.includes("UPDATE budget_setup") && sql.includes("archived_reason = 'expired'")) {
      if (s.setup && s.setup.id === binds[0]) {
        s.setup.archived_at = new Date().toISOString();
        s.setup.archived_reason = "expired";
      }
      return null;
    }
    // ── profiles ──
    if (sql.includes("SELECT full_name FROM profiles")) {
      return { full_name: s.profile.full_name };
    }
    if (sql.includes("UPDATE profiles SET last_active_method = NULL")) {
      s.profile.last_active_method = null;
      return null;
    }
    if (sql.includes("UPDATE profiles SET last_active_method")) {
      s.profile.last_active_method = binds[0] as string | null;
      return null;
    }
    if (sql.includes("SET reactivated_at") && sql.includes("reactivation_count + 1")) {
      s.profile.reactivated_at = new Date().toISOString();
      s.profile.reactivation_count += 1;
      return null;
    }
    if (sql.includes("SELECT reactivation_count FROM profiles")) {
      return { reactivation_count: s.profile.reactivation_count };
    }
    if (sql.includes("SELECT id FROM profiles WHERE household_id")) {
      return s.householdMemberIds.map((id) => ({ id }));
    }
    // ── coach_connections ──
    if (sql.includes("SELECT coach_id FROM coach_connections") && sql.includes("inactive_at IS NOT NULL")) {
      return s.coachConn?.status === "active" && s.coachConn.inactive_at !== null
        ? { coach_id: s.coachConn.coach_id }
        : null;
    }
    if (sql.includes("SELECT coach_id FROM coach_connections")) {
      return s.coachConn?.status === "active" ? { coach_id: s.coachConn.coach_id } : null;
    }
    if (sql.includes("UPDATE coach_connections") && sql.includes("SET inactive_at") && !sql.includes("= NULL")) {
      if (s.coachConn?.status === "active" && s.coachConn.inactive_at === null) {
        s.coachConn.inactive_at = new Date().toISOString();
      }
      return null;
    }
    if (sql.includes("UPDATE coach_connections") && sql.includes("inactive_at = NULL")) {
      if (s.coachConn?.status === "active") s.coachConn.inactive_at = null;
      return null;
    }
    // ── households / plaid ──
    if (sql.includes("SELECT id FROM households WHERE owner_id")) {
      return s.ownsHousehold ? { id: "hh-1" } : null;
    }
    if (sql.includes("FROM plaid_items")) {
      return s.hasLivePlaidItem ? { hit: 1 } : null;
    }
    // ── subscriptions (entitlement-loss stamp clear on reactivation) ──
    if (sql.includes("UPDATE subscriptions") && sql.includes("entitlement_lost_at = NULL")) {
      return null; // no entitlement_lost_at field tracked in this fake
    }
    throw new Error(`fakeDb: unhandled SQL: ${sql}`);
  }

  function stmt(sql: string, binds: unknown[] = []) {
    return {
      bind: (...args: unknown[]) => stmt(sql, args),
      first: async () => exec(sql, binds),
      run: async () => {
        exec(sql, binds);
        return {};
      },
      all: async () => ({ results: exec(sql, binds) as unknown[] }),
      __sql: sql,
      __binds: binds,
    };
  }

  const DB_CORE = {
    prepare: (sql: string) => stmt(sql),
    batch: async (stmts: Array<{ __sql: string; __binds: unknown[] }>) => {
      for (const st of stmts) exec(st.__sql, st.__binds);
      return [];
    },
  };

  return {
    state,
    sent,
    env: {
      DB_CORE,
      KV_CACHE: {},
      EMAIL_QUEUE: {
        send: async (msg: unknown) => {
          sent.push(msg as Record<string, unknown>);
        },
      },
    },
  };
}

type LifecycleEnv = Parameters<typeof applyCancellationLifecycle>[0];

beforeEach(() => {
  jest.clearAllMocks();
});

describe("applyCancellationLifecycle", () => {
  it("stamps cancelled_at, snapshots the method, pauses the coach connection, and notifies", async () => {
    const f = fakeEnv({ ownsHousehold: true, householdMemberIds: [MEMBER] });
    await applyCancellationLifecycle(f.env as unknown as LifecycleEnv, USER);

    expect(f.state.setup?.cancelled_at).not.toBeNull();
    // Never archived/deleted by cancellation — only the stamp.
    expect(f.state.setup?.archived_at).toBeNull();
    expect(f.state.profile.last_active_method).toBe("zero_based");
    expect(f.state.coachConn?.inactive_at).not.toBeNull();
    expect(f.state.coachConn?.status).toBe("active");

    expect(f.sent).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ type: "client_cancelled", userId: COACH, clientName: "Dana" }),
        expect.objectContaining({ type: "household_owner_cancelled", userId: MEMBER, ownerName: "Dana" }),
      ]),
    );
    expect(writeAuditLog).toHaveBeenCalledWith(
      null,
      expect.objectContaining({ action: "subscription.cancelled", userId: USER }),
    );
  });

  it("is a no-op for users without a coach or household", async () => {
    const f = fakeEnv({ coachConn: null, ownsHousehold: false });
    await applyCancellationLifecycle(f.env as unknown as LifecycleEnv, USER);
    expect(f.state.setup?.cancelled_at).not.toBeNull();
    expect(f.sent).toHaveLength(0);
  });
});

describe("applyReactivationLifecycle", () => {
  it("clears cancelled_at inside the restore window and restores the coach connection", async () => {
    const cancelledAt = new Date(Date.now() - 30 * 86_400_000).toISOString();
    const f = fakeEnv({
      setup: { id: "setup-1", budget_method: "plan_ahead", cancelled_at: cancelledAt, archived_at: null, archived_reason: null },
      coachConn: { coach_id: COACH, status: "active", inactive_at: cancelledAt },
      ownsHousehold: true,
      householdMemberIds: [MEMBER],
      hasLivePlaidItem: false,
    });

    const result = await applyReactivationLifecycle(f.env as unknown as LifecycleEnv, USER);

    expect(result).toEqual({ expired: false, method: "plan_ahead", needsPlaidReconnect: true });
    expect(f.state.setup?.cancelled_at).toBeNull();
    expect(f.state.setup?.archived_at).toBeNull();
    expect(f.state.profile.reactivation_count).toBe(1);
    expect(f.state.coachConn?.inactive_at).toBeNull();
    expect(f.sent).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ type: "client_reactivated", userId: COACH }),
        expect.objectContaining({ type: "household_access_restored", userId: MEMBER }),
      ]),
    );
    expect(writeAuditLog).toHaveBeenCalledWith(
      null,
      expect.objectContaining({ action: "subscription.reactivated", userId: USER }),
    );
  });

  it("archives an expired setup as 'expired' and clears the snapshot — fresh start", async () => {
    const cancelledAt = new Date(Date.now() - (RESTORE_WINDOW_DAYS + 5) * 86_400_000).toISOString();
    const f = fakeEnv({
      setup: { id: "setup-1", budget_method: "plan_ahead", cancelled_at: cancelledAt, archived_at: null, archived_reason: null },
      profile: { full_name: "Dana Smith", last_active_method: "plan_ahead", reactivated_at: null, reactivation_count: 0 },
      coachConn: null,
    });

    const result = await applyReactivationLifecycle(f.env as unknown as LifecycleEnv, USER);

    expect(result.expired).toBe(true);
    expect(result.method).toBeNull();
    // Archived, never deleted.
    expect(f.state.setup?.archived_at).not.toBeNull();
    expect(f.state.setup?.archived_reason).toBe("expired");
    expect(f.state.profile.last_active_method).toBeNull();
    expect(f.state.profile.reactivation_count).toBe(1);
  });

  it("handles a reactivation with no cancelled setup row (trial lapse)", async () => {
    const f = fakeEnv({ setup: null, coachConn: null });
    const result = await applyReactivationLifecycle(f.env as unknown as LifecycleEnv, USER);
    expect(result.expired).toBe(false);
    expect(result.method).toBeNull();
    expect(f.state.profile.reactivation_count).toBe(1);
  });
});
