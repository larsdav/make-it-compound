/**
 * GET/POST/DELETE /api/wrapped/share — the Wrapped share-link REST mirror.
 *
 *   1. Bearer/cookie auth required → 401 on all three verbs, no helper touched
 *   2. Invalid year → 400
 *   3. GET returns { share: null } / the active share
 *   4. POST maps helper `not_ready` → 409 `wrapped_not_ready`
 *   5. POST happy path returns the share URL
 *   6. DELETE returns { revoked }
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

const mockGetActive = jest.fn();
const mockCreate    = jest.fn();
const mockRevoke    = jest.fn();
jest.mock("@/lib/mutations", () => ({
  getActiveWrappedShare: (...args: unknown[]) => mockGetActive(...args),
  createWrappedShare:    (...args: unknown[]) => mockCreate(...args),
  revokeWrappedShare:    (...args: unknown[]) => mockRevoke(...args),
}));

const USER = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const TOKEN = "a".repeat(64);
const SHARE = {
  token:     TOKEN,
  year:      2026,
  url:       `https://makeitcompound.com/wrapped/share/${TOKEN}`,
  createdAt: "2026-12-27T00:00:00Z",
};

beforeEach(() => {
  jest.clearAllMocks();
  mockGetUser.mockResolvedValue({ data: { user: { id: USER, email: "a@test.com" } } });
  mockGetActive.mockResolvedValue(null);
  mockCreate.mockResolvedValue({ status: "created", share: SHARE });
  mockRevoke.mockResolvedValue(true);
});

function makeReq(method: string, opts: { year?: string; body?: unknown } = {}): NextRequest {
  const url = `http://localhost/api/wrapped/share${opts.year ? `?year=${opts.year}` : ""}`;
  return new NextRequest(url, {
    method,
    headers: { "content-type": "application/json" },
    ...(opts.body !== undefined ? { body: JSON.stringify(opts.body) } : {}),
  });
}

describe("GET /api/wrapped/share", () => {
  it("returns 401 when unauthenticated", async () => {
    mockGetUser.mockResolvedValue({ data: { user: null } });
    const { GET } = await import("@/app/api/wrapped/share/route");
    const res = await GET(makeReq("GET"));
    expect(res.status).toBe(401);
    expect(mockGetActive).not.toHaveBeenCalled();
  });

  it("returns 400 on an invalid year", async () => {
    const { GET } = await import("@/app/api/wrapped/share/route");
    expect((await GET(makeReq("GET", { year: "banana" }))).status).toBe(400);
    expect((await GET(makeReq("GET", { year: "1999" }))).status).toBe(400);
    expect((await GET(makeReq("GET", { year: String(new Date().getUTCFullYear() + 1) }))).status).toBe(400);
  });

  it("returns { share: null } when no active link", async () => {
    const { GET } = await import("@/app/api/wrapped/share/route");
    const res = await GET(makeReq("GET", { year: "2026" }));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ share: null });
    expect(mockGetActive).toHaveBeenCalledWith(env, USER, 2026);
  });

  it("returns the active share (token never serialized separately from url)", async () => {
    mockGetActive.mockResolvedValue(SHARE);
    const { GET } = await import("@/app/api/wrapped/share/route");
    const res = await GET(makeReq("GET", { year: "2026" }));
    const body = await res.json();
    expect(body).toEqual({
      share: { url: SHARE.url, year: 2026, createdAt: SHARE.createdAt },
    });
  });
});

describe("POST /api/wrapped/share", () => {
  it("returns 401 when unauthenticated", async () => {
    mockGetUser.mockResolvedValue({ data: { user: null } });
    const { POST } = await import("@/app/api/wrapped/share/route");
    const res = await POST(makeReq("POST", { body: {} }));
    expect(res.status).toBe(401);
    expect(mockCreate).not.toHaveBeenCalled();
  });

  it("returns 400 on an invalid year in the body", async () => {
    const { POST } = await import("@/app/api/wrapped/share/route");
    const res = await POST(makeReq("POST", { body: { year: 1999 } }));
    expect(res.status).toBe(400);
  });

  it("maps not_ready to a stable 409 wrapped_not_ready", async () => {
    mockCreate.mockResolvedValue({ status: "not_ready" });
    const { POST } = await import("@/app/api/wrapped/share/route");
    const res = await POST(makeReq("POST", { body: { year: 2026 } }));
    expect(res.status).toBe(409);
    const body = (await res.json()) as { code?: string };
    expect(body.code).toBe("wrapped_not_ready");
  });

  it("creates and returns the share for the verified caller", async () => {
    const { POST } = await import("@/app/api/wrapped/share/route");
    const res = await POST(makeReq("POST", { body: { year: 2026 } }));
    expect(res.status).toBe(200);
    const body = (await res.json()) as { share: { url: string } };
    expect(body.share.url).toBe(SHARE.url);
    expect(mockCreate).toHaveBeenCalledWith(env, USER, 2026);
  });
});

describe("DELETE /api/wrapped/share", () => {
  it("returns 401 when unauthenticated", async () => {
    mockGetUser.mockResolvedValue({ data: { user: null } });
    const { DELETE } = await import("@/app/api/wrapped/share/route");
    const res = await DELETE(makeReq("DELETE", { year: "2026" }));
    expect(res.status).toBe(401);
    expect(mockRevoke).not.toHaveBeenCalled();
  });

  it("revokes the caller's link and returns { revoked: true }", async () => {
    const { DELETE } = await import("@/app/api/wrapped/share/route");
    const res = await DELETE(makeReq("DELETE", { year: "2026" }));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ revoked: true });
    expect(mockRevoke).toHaveBeenCalledWith(env, USER, 2026);
  });

  it("is idempotent — { revoked: false } when nothing was active", async () => {
    mockRevoke.mockResolvedValue(false);
    const { DELETE } = await import("@/app/api/wrapped/share/route");
    const res = await DELETE(makeReq("DELETE"));
    expect(await res.json()).toEqual({ revoked: false });
  });
});
