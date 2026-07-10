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
 *   3. No Bearer header → cookie path, LOCAL-VERIFIED first (2026-07-10 —
 *      reads the sb-*-auth-token cookie and verifies it the same way the
 *      bearer path does), falling back to supabase.auth.getUser() only when
 *      local verification can't produce a user (missing/malformed cookie,
 *      unverifiable token).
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
// Cookie jar for the local-verify fast path — defaults to empty so every
// pre-existing (non-cookie-fast-path) test falls straight through to the
// getUser()-based path below, exactly as when `cookies` was unmocked.
const mockCookiesGetAll = jest.fn<Array<{ name: string; value: string }>, []>();
jest.mock("next/headers", () => ({
  headers: async () => {
    if (headersThrows) throw new Error("headers called outside request scope");
    return { get: (k: string) => headerMap.get(k.toLowerCase()) ?? null };
  },
  cookies: async () => ({ getAll: () => mockCookiesGetAll() }),
}));

import { getApiUser } from "@/lib/auth/api-user";

const USER_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";

/** Builds a `{name, value}` cookie pair matching the sb-*-auth-token shape
 *  readAccessTokenFromCookieList reassembles (plain JSON, URI-encoded —
 *  the non-"base64-" branch). */
function authTokenCookie(accessToken: string) {
  return {
    name:  "sb-test-project-auth-token",
    value: encodeURIComponent(JSON.stringify({ access_token: accessToken })),
  };
}

beforeEach(() => {
  jest.clearAllMocks();
  headerMap = new Map();
  headersThrows = false;
  mockCookiesGetAll.mockReturnValue([]);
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

describe("cookie fast path (local JWT verification, 2026-07-10)", () => {
  it("verifies a valid auth-token cookie locally — no getUser() round trip", async () => {
    mockCookiesGetAll.mockReturnValue([authTokenCookie("good.cookie.jwt")]);
    mockVerifyAccessTokenString.mockResolvedValue({
      id: USER_ID, email: "fast@test.com", aal: "aal2", sid: "s1", amr: [],
    });

    const user = await getApiUser();

    expect(user).toEqual({ id: USER_ID, email: "fast@test.com" });
    expect(mockVerifyAccessTokenString).toHaveBeenCalledWith("good.cookie.jwt");
    // The whole point: local verification means no Supabase network round-trip.
    expect(mockGetUser).not.toHaveBeenCalled();
  });

  it("falls back to getUser() when the cookie fails local verification (expired/bad signature)", async () => {
    mockCookiesGetAll.mockReturnValue([authTokenCookie("expired.cookie.jwt")]);
    mockVerifyAccessTokenString.mockResolvedValue(null); // local verify misses
    mockGetUser.mockResolvedValue({ data: { user: { id: USER_ID, email: "web@test.com" } } });

    const user = await getApiUser();

    expect(user).toEqual({ id: USER_ID, email: "web@test.com" });
    expect(mockVerifyAccessTokenString).toHaveBeenCalledWith("expired.cookie.jwt");
    expect(mockGetUser).toHaveBeenCalled();
  });

  it("falls back to getUser() when no auth-token cookie is present (never calls verifyAccessTokenString)", async () => {
    mockCookiesGetAll.mockReturnValue([]);
    mockGetUser.mockResolvedValue({ data: { user: { id: USER_ID, email: "web@test.com" } } });

    const user = await getApiUser();

    expect(user).toEqual({ id: USER_ID, email: "web@test.com" });
    expect(mockVerifyAccessTokenString).not.toHaveBeenCalled();
    expect(mockGetUser).toHaveBeenCalled();
  });

  it("falls back to getUser() when the cookie value is malformed JSON", async () => {
    mockCookiesGetAll.mockReturnValue([{ name: "sb-test-project-auth-token", value: "%not-json%" }]);
    mockGetUser.mockResolvedValue({ data: { user: { id: USER_ID, email: "web@test.com" } } });

    const user = await getApiUser();

    expect(user).toEqual({ id: USER_ID, email: "web@test.com" });
    expect(mockVerifyAccessTokenString).not.toHaveBeenCalled();
  });

  it("reassembles a chunked auth-token cookie (.0/.1 suffix) before verifying", async () => {
    const full = encodeURIComponent(JSON.stringify({ access_token: "chunked.jwt.token" }));
    mockCookiesGetAll.mockReturnValue([
      { name: "sb-test-project-auth-token.1", value: full.slice(Math.ceil(full.length / 2)) },
      { name: "sb-test-project-auth-token.0", value: full.slice(0, Math.ceil(full.length / 2)) },
    ]);
    mockVerifyAccessTokenString.mockResolvedValue({ id: USER_ID, email: "chunked@test.com", aal: "aal1", sid: null, amr: [] });

    const user = await getApiUser();

    expect(user).toEqual({ id: USER_ID, email: "chunked@test.com" });
    expect(mockVerifyAccessTokenString).toHaveBeenCalledWith("chunked.jwt.token");
    expect(mockGetUser).not.toHaveBeenCalled();
  });

  it("bearer header still wins over a present, valid auth-token cookie", async () => {
    headerMap.set("authorization", "Bearer bearer.wins.token");
    mockCookiesGetAll.mockReturnValue([authTokenCookie("cookie.loses.token")]);
    mockVerifyAccessTokenString.mockImplementation(async (token: string) =>
      token === "bearer.wins.token"
        ? { id: USER_ID, email: "bearer@test.com", aal: "aal2", sid: "s1", amr: [] }
        : { id: "someone-else", email: "cookie@test.com", aal: "aal2", sid: "s2", amr: [] },
    );

    const user = await getApiUser();

    expect(user).toEqual({ id: USER_ID, email: "bearer@test.com" });
    expect(mockGetUser).not.toHaveBeenCalled();
  });
});
