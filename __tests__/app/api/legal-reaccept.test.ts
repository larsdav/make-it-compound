/**
 * POST /api/legal/reaccept — mobile mirror of the web reacceptLegal action.
 * The durable write is shared (lib/legal/reaccept-write.ts); these tests
 * pin the route contract: literal accepted:true required, idempotent when
 * nothing is stale, re-stamps exactly the stale documents.
 */

import { NextRequest } from "next/server";
import { createMockEnv } from "../../../__mocks__/cfEnvMock";
import { TERMS_VERSION, PRIVACY_VERSION } from "@/lib/legal/versions";

const env = createMockEnv();
jest.mock("@/lib/cf-context", () => ({
  getEnv:      () => env,
  getEnvAsync: () => Promise.resolve(env),
}));

const mockGetApiUser = jest.fn();
jest.mock("@/lib/auth/api-user", () => ({
  getApiUser: () => mockGetApiUser(),
}));

const auditMock = jest.fn().mockResolvedValue(undefined);
jest.mock("@/lib/audit", () => ({
  auditAction: (...args: unknown[]) => auditMock(...args),
}));

const invalidateProfileCacheMock = jest.fn().mockResolvedValue(undefined);
jest.mock("@/lib/subscription", () => ({
  invalidateProfileCache: (...args: unknown[]) => invalidateProfileCacheMock(...args),
}));

const USER = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";

function post(body: unknown): NextRequest {
  return new NextRequest("http://localhost/api/legal/reaccept", {
    method: "POST",
    body: JSON.stringify(body),
    headers: { "Content-Type": "application/json", "user-agent": "jest" },
  });
}

type SqlCall = { sql: string; bindings: unknown[] };
const calls: SqlCall[] = [];

beforeEach(() => {
  jest.clearAllMocks();
  calls.length = 0;
  mockGetApiUser.mockResolvedValue({ id: USER, email: "a@test.com" });
  const stmt = env.DB_CORE._stmt;
  let lastCall: SqlCall = { sql: "", bindings: [] };
  env.DB_CORE.prepare.mockImplementation((sql: string) => {
    lastCall = { sql, bindings: [] };
    return stmt;
  });
  stmt.bind.mockImplementation((...args: unknown[]) => {
    lastCall.bindings = args;
    calls.push({ ...lastCall });
    return stmt;
  });
  stmt.run.mockResolvedValue({ success: true, meta: {} });
});

describe("POST /api/legal/reaccept", () => {
  it("401 unauthenticated", async () => {
    mockGetApiUser.mockResolvedValue(null);
    const { POST } = await import("@/app/api/legal/reaccept/route");
    const res = await POST(post({ accepted: true }));
    expect(res.status).toBe(401);
  });

  it("400 without the literal accepted:true (checkbox enforcement)", async () => {
    const { POST } = await import("@/app/api/legal/reaccept/route");
    expect((await POST(post({}))).status).toBe(400);
    expect((await POST(post({ accepted: false }))).status).toBe(400);
    expect((await POST(post({ accepted: "true" }))).status).toBe(400);
  });

  it("idempotent no-op when nothing is stale", async () => {
    env.DB_CORE._stmt.first.mockResolvedValue({
      terms_version:           TERMS_VERSION,
      privacy_version:         PRIVACY_VERSION,
      coach_agreement_version: null,
    });
    const { POST } = await import("@/app/api/legal/reaccept/route");
    const res = await POST(post({ accepted: true }));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, reaccepted: [] });
    // No UPDATE ran, no audit events.
    expect(calls.some((c) => c.sql.includes("UPDATE profiles"))).toBe(false);
    expect(auditMock).not.toHaveBeenCalled();
  });

  it("re-stamps exactly the stale docs, busts the profile cache, audits", async () => {
    env.DB_CORE._stmt.first.mockResolvedValue({
      terms_version:           "1999-01-01", // stale
      privacy_version:         PRIVACY_VERSION, // current
      coach_agreement_version: null, // never accepted → not re-prompted
    });
    const { POST } = await import("@/app/api/legal/reaccept/route");
    const res = await POST(post({ accepted: true }));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, reaccepted: ["terms"] });

    const update = calls.find((c) => c.sql.includes("UPDATE profiles"));
    expect(update).toBeDefined();
    expect(update!.sql).toContain("terms_accepted_at = ?");
    expect(update!.sql).not.toContain("privacy_accepted_at");
    expect(update!.bindings).toContain(TERMS_VERSION);
    expect(update!.bindings).toContain(USER);

    expect(invalidateProfileCacheMock).toHaveBeenCalledTimes(1);
    expect(auditMock).toHaveBeenCalledTimes(1);
    expect(auditMock.mock.calls[0]![0]).toMatchObject({
      userId: USER,
      action: "legal.terms_accepted",
      metadata: expect.objectContaining({ surface: "mobile" }),
    });
  });
});
