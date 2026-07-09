/**
 * Tests for lib/coach/limits.ts — client-limit enforcement against D1.
 *
 *   approved status REQUIRED → otherwise blocked
 *   active subscription REQUIRED → otherwise blocked
 *   active client count < limit → otherwise blocked
 *   founder admin (isPlatformAdminById) bypasses all three
 */

import { createMockEnv } from "../../../__mocks__/cfEnvMock";

const env = createMockEnv();

jest.mock("@/lib/cf-context", () => ({
  getEnv:      () => env,
  getEnvAsync: () => Promise.resolve(env),
}));

// Drive D1 first() responses by inspecting the SQL passed to prepare().
type SubRow     = { plan: string; status: string; client_limit: number } | null;
type ProfileRow = { client_limit: number; application_status: string } | null;
type CountRow   = { n: number };
type AdminRow   = { role: string; email: string } | null;

let subRow:     SubRow     = null;
let profileRow: ProfileRow = { client_limit: 30, application_status: "approved" };
let countRow:   CountRow   = { n: 0 };
let adminRow:   AdminRow   = null;

const ADMIN_EMAIL = "founder@test.com";
const ORIGINAL_ADMIN_EMAIL = process.env.ADMIN_EMAIL;

beforeEach(() => {
  jest.clearAllMocks();
  subRow     = null;
  profileRow = { client_limit: 30, application_status: "approved" };
  countRow   = { n: 0 };
  adminRow   = null;
  process.env.ADMIN_EMAIL = ADMIN_EMAIL;

  // Single statement object whose .first() resolves based on the last SQL.
  const stmt = env.DB_CORE._stmt;
  let lastSql = "";
  env.DB_CORE.prepare.mockImplementation((sql: string) => {
    lastSql = sql;
    return stmt;
  });
  stmt.first.mockImplementation(async () => {
    if (lastSql.includes("coach_subscriptions")) return subRow;
    if (lastSql.includes("coach_profiles"))      return profileRow;
    if (lastSql.includes("coach_connections"))   return countRow;
    if (lastSql.includes("FROM profiles"))       return adminRow;
    return null;
  });
});

afterAll(() => {
  process.env.ADMIN_EMAIL = ORIGINAL_ADMIN_EMAIL;
});

import { enforceClientLimit, clientLimitForPlan } from "@/lib/coach/limits";

describe("clientLimitForPlan", () => {
  it("maps the three plans to their published caps", () => {
    expect(clientLimitForPlan("starter")).toBe(10);
    expect(clientLimitForPlan("growth")).toBe(30);
    expect(clientLimitForPlan("pro")).toBeGreaterThan(1000);
  });
});

describe("enforceClientLimit", () => {
  it("blocks unapproved coaches even if they have a subscription", async () => {
    profileRow = { client_limit: 30, application_status: "pending" };
    subRow = { plan: "growth", status: "active", client_limit: 30 };
    const res = await enforceClientLimit("coach-1");
    expect(res.ok).toBe(false);
    expect(res.reason).toBe("coach_application_not_approved");
  });

  it("blocks approved coaches without an active subscription", async () => {
    subRow = null;
    const res = await enforceClientLimit("coach-1");
    expect(res.ok).toBe(false);
    expect(res.reason).toBe("no_active_coach_subscription");
    expect(res.pendingPlan).toBe(true);
  });

  it("blocks coaches at their plan limit", async () => {
    subRow = { plan: "growth", status: "active", client_limit: 30 };
    countRow = { n: 30 };
    const res = await enforceClientLimit("coach-1");
    expect(res.ok).toBe(false);
    expect(res.reason).toBe("client_limit_reached");
    expect(res.limit).toBe(30);
    expect(res.active).toBe(30);
  });

  it("allows when active subscription + room available", async () => {
    subRow = { plan: "growth", status: "active", client_limit: 30 };
    countRow = { n: 15 };
    const res = await enforceClientLimit("coach-1");
    expect(res.ok).toBe(true);
    expect(res.limit).toBe(30);
    expect(res.active).toBe(15);
    expect(res.plan).toBe("growth");
  });

  it("treats 'trialing' subscriptions as active", async () => {
    subRow = { plan: "starter", status: "trialing", client_limit: 10 };
    countRow = { n: 9 };
    const res = await enforceClientLimit("coach-1");
    expect(res.ok).toBe(true);
    expect(res.limit).toBe(10);
  });

  it("uses the SUBSCRIPTION's limit even when profile.client_limit differs", async () => {
    profileRow = { client_limit: 1000, application_status: "approved" };
    subRow = { plan: "starter", status: "active", client_limit: 10 };
    countRow = { n: 10 };
    const res = await enforceClientLimit("coach-1");
    expect(res.ok).toBe(false);
    expect(res.limit).toBe(10);
  });

  it("founder admin bypasses a missing coach_profiles row entirely", async () => {
    profileRow = null;
    subRow = null;
    adminRow = { role: "admin", email: ADMIN_EMAIL };
    const res = await enforceClientLimit("admin-1");
    expect(res.ok).toBe(true);
  });

  it("founder admin bypasses an unapproved application", async () => {
    profileRow = { client_limit: 30, application_status: "pending" };
    subRow = null;
    adminRow = { role: "admin", email: ADMIN_EMAIL };
    const res = await enforceClientLimit("admin-1");
    expect(res.ok).toBe(true);
  });

  it("founder admin bypasses the missing-subscription gate", async () => {
    profileRow = { client_limit: 30, application_status: "approved" };
    subRow = null;
    adminRow = { role: "admin", email: ADMIN_EMAIL };
    const res = await enforceClientLimit("admin-1");
    expect(res.ok).toBe(true);
  });

  it("founder admin bypasses the client-limit-reached gate", async () => {
    profileRow = { client_limit: 30, application_status: "approved" };
    subRow = { plan: "growth", status: "active", client_limit: 30 };
    countRow = { n: 30 };
    adminRow = { role: "admin", email: ADMIN_EMAIL };
    const res = await enforceClientLimit("admin-1");
    expect(res.ok).toBe(true);
  });

  it("does NOT bypass for a non-admin, non-approved coach even with a profiles row present", async () => {
    profileRow = { client_limit: 30, application_status: "pending" };
    subRow = null;
    adminRow = { role: "user", email: "someone@else.com" };
    const res = await enforceClientLimit("coach-1");
    expect(res.ok).toBe(false);
    expect(res.reason).toBe("coach_application_not_approved");
  });

  it("fails CLOSED when ADMIN_EMAIL is unset, even with an admin-shaped profiles row", async () => {
    delete process.env.ADMIN_EMAIL;
    profileRow = null;
    subRow = null;
    adminRow = { role: "admin", email: ADMIN_EMAIL };
    const res = await enforceClientLimit("admin-1");
    expect(res.ok).toBe(false);
    expect(res.reason).toBe("coach_application_not_approved");
  });
});
