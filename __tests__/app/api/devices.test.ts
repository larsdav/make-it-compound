/**
 * POST /api/devices/register
 * POST /api/devices/unregister
 *
 *   1. Bearer/cookie auth required → 401 unauthenticated
 *   2. Zod validation → 400 on missing / invalid fields
 *   3. Happy path → ok + correct SQL with caller's user_id bound first
 *   4. Cross-user safety: unregister scopes DELETE to (user_id, token), not token alone
 *   5. Upsert bumps last_seen_at on conflict
 *   6. Register reaps the same token from any OTHER user (exclusive ownership)
 */

import { NextRequest } from "next/server";
import { createMockEnv } from "../../../__mocks__/cfEnvMock";

const env = createMockEnv();
jest.mock("@/lib/cf-context", () => ({
  getEnv:      () => env,
  getEnvAsync: () => Promise.resolve(env),
}));

const mockGetUser = jest.fn();
jest.mock("@/lib/auth/server", () => ({
  createClient: jest.fn().mockResolvedValue({
    auth: { getUser: mockGetUser },
  }),
}));

const USER_A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const USER_B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";

type Call = { sql: string; bindings: unknown[] };
const calls: Call[] = [];

beforeEach(() => {
  jest.clearAllMocks();
  calls.length = 0;
  mockGetUser.mockResolvedValue({ data: { user: { id: USER_A, email: "a@test.com" } } });

  const stmt = env.DB_CORE._stmt;
  let lastCall: Call = { sql: "", bindings: [] };
  env.DB_CORE.prepare.mockImplementation((sql: string) => {
    lastCall = { sql, bindings: [] };
    return stmt;
  });
  stmt.bind.mockImplementation((...args: unknown[]) => {
    lastCall.bindings = args;
    calls.push(lastCall);
    return stmt;
  });
  stmt.run.mockResolvedValue({ success: true, meta: { changes: 1 } });
});

function makeReq(body: unknown): NextRequest {
  return new NextRequest("http://localhost/api/devices", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body:    JSON.stringify(body),
  });
}

describe("POST /api/devices/register", () => {
  it("returns 401 when unauthenticated", async () => {
    mockGetUser.mockResolvedValue({ data: { user: null } });
    const { POST } = await import("@/app/api/devices/register/route");
    const res = await POST(makeReq({ platform: "ios", token: "t".repeat(64) }));
    expect(res.status).toBe(401);
    expect(env.DB_CORE.prepare).not.toHaveBeenCalled();
  });

  it("returns 400 when platform is invalid", async () => {
    const { POST } = await import("@/app/api/devices/register/route");
    const res = await POST(makeReq({ platform: "windows", token: "t".repeat(64) }));
    expect(res.status).toBe(400);
    expect(env.DB_CORE.prepare).not.toHaveBeenCalled();
  });

  it("returns 400 when token is too short", async () => {
    const { POST } = await import("@/app/api/devices/register/route");
    const res = await POST(makeReq({ platform: "ios", token: "short" }));
    expect(res.status).toBe(400);
  });

  it("returns 400 when body is not JSON", async () => {
    const req = new NextRequest("http://localhost/api/devices/register", {
      method: "POST",
      body:   "not json",
    });
    const { POST } = await import("@/app/api/devices/register/route");
    const res = await POST(req);
    expect(res.status).toBe(400);
  });

  it("upserts on (user_id, platform, token) and bumps last_seen_at", async () => {
    const { POST } = await import("@/app/api/devices/register/route");
    const res = await POST(makeReq({
      platform:   "android",
      token:      "fcm-token-" + "x".repeat(60),
      appVersion: "1.0.0",
    }));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });

    // Two statements now run in one atomic batch: [0] the cross-user reap,
    // [1] the upsert (the reap is covered by its own test below).
    expect(calls).toHaveLength(2);
    const insert = calls[1]!;
    expect(insert.sql).toMatch(/INSERT INTO device_tokens/);
    expect(insert.sql).toMatch(/ON CONFLICT\(user_id, platform, token\)/);
    expect(insert.sql).toMatch(/last_seen_at = strftime/);
    // bindings: (id, user_id, platform, token, app_version)
    expect(insert.bindings[1]).toBe(USER_A);
    expect(insert.bindings[2]).toBe("android");
    expect(insert.bindings[4]).toBe("1.0.0");
  });

  it("accepts a null appVersion when omitted", async () => {
    const { POST } = await import("@/app/api/devices/register/route");
    const res = await POST(makeReq({ platform: "ios", token: "t".repeat(64) }));
    expect(res.status).toBe(200);
    // app_version is bound on the upsert (calls[1]), not the reap (calls[0]).
    expect(calls[1]!.bindings[4]).toBeNull();
  });

  it("binds the authenticated user_id, ignoring any user_id in the body", async () => {
    const { POST } = await import("@/app/api/devices/register/route");
    // Pass a forged user_id; the route must ignore it (Zod also strips it).
    await POST(makeReq({
      platform: "ios",
      token:    "t".repeat(64),
      user_id:  USER_B, // attempt to forge — must be ignored
    }));
    expect(calls[1]!.bindings[1]).toBe(USER_A);
    expect(calls[0]!.bindings).not.toContain(USER_B);
    expect(calls[1]!.bindings).not.toContain(USER_B);
  });

  it("reaps the same token from any OTHER user before upserting (exclusive ownership)", async () => {
    const { POST } = await import("@/app/api/devices/register/route");
    const token = "shared-token-" + "z".repeat(52);
    const res = await POST(makeReq({ platform: "ios", token }));
    expect(res.status).toBe(200);

    // Reap + claim run as ONE atomic batch: reap first, then upsert.
    expect(env.DB_CORE.batch).toHaveBeenCalledTimes(1);
    expect(calls).toHaveLength(2);

    const reap = calls[0]!;
    expect(reap.sql).toMatch(/DELETE FROM device_tokens/);
    // By token, excluding the caller — and deliberately NOT scoped by platform
    // (the leak is per physical token, so ownership is exclusive per token).
    expect(reap.sql).toMatch(/WHERE token = \? AND user_id <> \?/);
    expect(reap.sql).not.toMatch(/platform/);
    expect(reap.bindings).toEqual([token, USER_A]);

    // The claim keeps the caller as owner and stores the same token.
    const insert = calls[1]!;
    expect(insert.sql).toMatch(/INSERT INTO device_tokens/);
    expect(insert.bindings[1]).toBe(USER_A);
    expect(insert.bindings[3]).toBe(token);
  });
});

describe("POST /api/devices/unregister", () => {
  it("returns 401 when unauthenticated", async () => {
    mockGetUser.mockResolvedValue({ data: { user: null } });
    const { POST } = await import("@/app/api/devices/unregister/route");
    const res = await POST(makeReq({ token: "t".repeat(64) }));
    expect(res.status).toBe(401);
    expect(env.DB_CORE.prepare).not.toHaveBeenCalled();
  });

  it("returns 400 when token is missing", async () => {
    const { POST } = await import("@/app/api/devices/unregister/route");
    const res = await POST(makeReq({}));
    expect(res.status).toBe(400);
  });

  it("scopes DELETE to (user_id, token) — never just (token)", async () => {
    const { POST } = await import("@/app/api/devices/unregister/route");
    const res = await POST(makeReq({ token: "t".repeat(64) }));
    expect(res.status).toBe(200);

    expect(calls).toHaveLength(1);
    expect(calls[0]!.sql).toMatch(/DELETE FROM device_tokens/);
    expect(calls[0]!.sql).toMatch(/WHERE user_id = \? AND token = \?/);
    expect(calls[0]!.bindings[0]).toBe(USER_A);
    expect(calls[0]!.bindings[1]).toBe("t".repeat(64));
  });

  it("is idempotent — returns ok when no row matched", async () => {
    env.DB_CORE._stmt.run.mockResolvedValue({ success: true, meta: { changes: 0 } });
    const { POST } = await import("@/app/api/devices/unregister/route");
    const res = await POST(makeReq({ token: "t".repeat(64) }));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
  });
});
