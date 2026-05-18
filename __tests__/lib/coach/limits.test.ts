/**
 * Tests for lib/coach/limits.ts — client-limit enforcement.
 *
 * The limit module is the single source of truth for "can this coach add
 * another client?" — used by invitations AND by the future admin override
 * path. Covering it locks in the precedence rules:
 *
 *   approved status REQUIRED → otherwise blocked
 *   active subscription REQUIRED → otherwise blocked
 *   active client count < limit → otherwise blocked
 */

/* eslint-disable @typescript-eslint/no-explicit-any */

const state = {
  sub:     { data: null as unknown, error: null as { message: string } | null },
  profile: { data: null as unknown, error: null as { message: string } | null },
  countActiveConnections: 0,
};

function makeQueryChain(_table: string, mode: "single" | "count") {
  const promise = mode === "count"
    ? Promise.resolve({ count: state.countActiveConnections, error: null })
    : Promise.resolve({ data: (_table === "coach_subscriptions" ? state.sub.data : state.profile.data), error: null });

  const chain: any = {
    select:    jest.fn(() => chain),
    eq:        jest.fn(() => chain),
    maybeSingle: jest.fn(() => promise),
    then:      (resolve: any) => promise.then(resolve),
  };
  return chain;
}

const mockFrom = jest.fn((table: string) => {
  if (table === "coach_subscriptions") return makeQueryChain(table, "single");
  if (table === "coach_profiles")      return makeQueryChain(table, "single");
  // coach_connections — head-count
  return {
    select: jest.fn(() => ({
      eq: jest.fn(() => ({
        eq: jest.fn(() => Promise.resolve({ count: state.countActiveConnections, error: null })),
      })),
    })),
  };
});

jest.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({ from: mockFrom }),
}));

import { enforceClientLimit, clientLimitForPlan } from "@/lib/coach/limits";

beforeEach(() => {
  jest.clearAllMocks();
  state.sub.data = null;
  state.profile.data = { client_limit: 30, application_status: "approved" };
  state.countActiveConnections = 0;
});

describe("clientLimitForPlan", () => {
  it("maps the three plans to their published caps", () => {
    expect(clientLimitForPlan("starter")).toBe(10);
    expect(clientLimitForPlan("growth")).toBe(30);
    // Pro is encoded as a finite-but-large value so index types still cope.
    expect(clientLimitForPlan("pro")).toBeGreaterThan(1000);
  });
});

describe("enforceClientLimit", () => {
  it("blocks unapproved coaches even if they have a subscription", async () => {
    state.profile.data = { client_limit: 30, application_status: "pending" };
    state.sub.data = { plan: "growth", status: "active", client_limit: 30 };
    const res = await enforceClientLimit("coach-1");
    expect(res.ok).toBe(false);
    expect(res.reason).toBe("coach_application_not_approved");
  });

  it("blocks approved coaches without an active subscription", async () => {
    state.profile.data = { client_limit: 30, application_status: "approved" };
    state.sub.data = null;
    const res = await enforceClientLimit("coach-1");
    expect(res.ok).toBe(false);
    expect(res.reason).toBe("no_active_coach_subscription");
    expect(res.pendingPlan).toBe(true);
  });

  it("blocks coaches at their plan limit", async () => {
    state.profile.data = { client_limit: 30, application_status: "approved" };
    state.sub.data = { plan: "growth", status: "active", client_limit: 30 };
    state.countActiveConnections = 30;
    const res = await enforceClientLimit("coach-1");
    expect(res.ok).toBe(false);
    expect(res.reason).toBe("client_limit_reached");
    expect(res.limit).toBe(30);
    expect(res.active).toBe(30);
  });

  it("allows when active subscription + room available", async () => {
    state.profile.data = { client_limit: 30, application_status: "approved" };
    state.sub.data = { plan: "growth", status: "active", client_limit: 30 };
    state.countActiveConnections = 15;
    const res = await enforceClientLimit("coach-1");
    expect(res.ok).toBe(true);
    expect(res.limit).toBe(30);
    expect(res.active).toBe(15);
    expect(res.plan).toBe("growth");
  });

  it("treats 'trialing' subscriptions as active", async () => {
    state.profile.data = { client_limit: 30, application_status: "approved" };
    state.sub.data = { plan: "starter", status: "trialing", client_limit: 10 };
    state.countActiveConnections = 9;
    const res = await enforceClientLimit("coach-1");
    expect(res.ok).toBe(true);
    expect(res.limit).toBe(10);
  });

  it("uses the SUBSCRIPTION's limit even when profile.client_limit differs", async () => {
    // Subscription is authoritative when active — covers the "admin manually
    // bumped client_limit on coach_profiles" edge case.
    state.profile.data = { client_limit: 1000, application_status: "approved" };
    state.sub.data = { plan: "starter", status: "active", client_limit: 10 };
    state.countActiveConnections = 10;
    const res = await enforceClientLimit("coach-1");
    expect(res.ok).toBe(false);
    expect(res.limit).toBe(10);
  });
});
