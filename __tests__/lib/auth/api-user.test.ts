/**
 * Unit tests for lib/auth/api-user.ts — getApiUser(), the canonical auth
 * resolution for every /api/* route.
 *
 * The contract under test:
 *   1. A valid Bearer header wins (mobile path) — verified locally, no
 *      Supabase round-trip.
 *   2. A PRESENT-but-INVALID Bearer token must NOT fall through to the
 *      cookie: refusing forces the client to refresh cleanly. Falling
 *      through would let an expired mobile session silently ride a stale
 *      browser cookie — the 2026-06-02 401-bug class.
 *   3. No Bearer header → cookie path via supabase.auth.getUser().
 *   4. headers() throwing (outside request context) degrades to the cookie
 *      path rather than crashing.
 */

const mockVerifyAccessTokenString = jest.fn();
jest.mock("@/lib/auth/jwt-fast", () => ({
  verifyAccessTokenString: (...a: unknown[]) => mockVerifyAccessTokenString(...a),
}));

const mockGetUser = jest.fn();
jest.mock("@/lib/auth/server", () => ({
  createClient: jest.fn().mockResolvedValue({
    auth: { getUser: (...a: unknown[]) => mockGetUser(...a) },
  }),
}));

let headerMap: Map<string, string>;
let headersThrows = false;
jest.mock("next/headers", () => ({
  headers: async () => {
    if (headersThrows) throw new Error("headers called outside request scope");
    return { get: (k: string) => headerMap.get(k.toLowerCase()) ?? null };
  },
}));

import { getApiUser } from "@/lib/auth/api-user";

const USER_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";

beforeEach(() => {
  jest.clearAllMocks();
  headerMap = new Map();
  headersThrows = false;
  mockGetUser.mockResolvedValue({ data: { user: null } });
  mockVerifyAccessTokenString.mockResolvedValue(null);
});

describe("Bearer path", () => {
  it("returns the locally-verified user for a valid Bearer token", async () => {
    headerMap.set("authorization", "Bearer good.jwt.token");
    mockVerifyAccessTokenString.mockResolvedValue({ id: USER_ID, email: "m@test.com" });

    const user = await getApiUser();

    expect(user).toEqual({ id: USER_ID, email: "m@test.com" });
    expect(mockVerifyAccessTokenString).toHaveBeenCalledWith("good.jwt.token");
    // Local verification means no Supabase cookie round-trip.
    expect(mockGetUser).not.toHaveBeenCalled();
  });

  it("refuses (null) on an invalid Bearer token instead of falling back to the cookie", async () => {
    headerMap.set("authorization", "Bearer expired.jwt.token");
    mockVerifyAccessTokenString.mockResolvedValue(null);
    // Even with a VALID cookie session present, the bad bearer must win.
    mockGetUser.mockResolvedValue({ data: { user: { id: USER_ID, email: "c@test.com" } } });

    const user = await getApiUser();

    expect(user).toBeNull();
    expect(mockGetUser).not.toHaveBeenCalled();
  });

  it("ignores a Bearer header with an empty token and uses the cookie path", async () => {
    headerMap.set("authorization", "Bearer ");
    mockGetUser.mockResolvedValue({ data: { user: { id: USER_ID, email: "c@test.com" } } });

    const user = await getApiUser();

    expect(user).toEqual({ id: USER_ID, email: "c@test.com" });
    expect(mockVerifyAccessTokenString).not.toHaveBeenCalled();
  });

  it("ignores non-Bearer Authorization schemes", async () => {
    headerMap.set("authorization", "Basic dXNlcjpwYXNz");
    mockGetUser.mockResolvedValue({ data: { user: { id: USER_ID, email: "c@test.com" } } });

    const user = await getApiUser();

    expect(user).toEqual({ id: USER_ID, email: "c@test.com" });
    expect(mockVerifyAccessTokenString).not.toHaveBeenCalled();
  });
});

describe("cookie path", () => {
  it("returns the Supabase cookie user when no Bearer header is present", async () => {
    mockGetUser.mockResolvedValue({ data: { user: { id: USER_ID, email: "web@test.com" } } });
    expect(await getApiUser()).toEqual({ id: USER_ID, email: "web@test.com" });
  });

  it("returns null when neither transport authenticates", async () => {
    expect(await getApiUser()).toBeNull();
  });

  it("coerces a missing email to empty string (shape contract)", async () => {
    mockGetUser.mockResolvedValue({ data: { user: { id: USER_ID, email: undefined } } });
    expect(await getApiUser()).toEqual({ id: USER_ID, email: "" });
  });

  it("falls through to the cookie path when headers() throws outside a request context", async () => {
    headersThrows = true;
    mockGetUser.mockResolvedValue({ data: { user: { id: USER_ID, email: "c@test.com" } } });
    expect(await getApiUser()).toEqual({ id: USER_ID, email: "c@test.com" });
  });
});
