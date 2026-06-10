/**
 * Unit tests for lib/middleware/auth.ts — the Bearer-token auth wrappers
 * (withAuth / withCoachAuth / withAdminAuth) and their building blocks.
 *
 * These wrappers are the security boundary for any handler mounted on them:
 *   - withAuth      → any authenticated user; 401 JSON on failure
 *   - withCoachAuth → role coach|admin; bare 404 on wrong role (no enumeration)
 *   - withAdminAuth → role admin AND email === ADMIN_EMAIL; 404 on ANY failure
 *
 * jose is ESM-only and can't be imported in Jest's CJS environment, so we
 * mock jwtVerify at the module boundary (same pattern as jwt-fast.test.ts)
 * and drive every acceptance/rejection path through the mock. The DB
 * classes are mocked so we can assert exactly what the wrapper constructs
 * (user id, bookmark routing) without a D1 harness.
 */

// ── jose mock ─────────────────────────────────────────────────────────────────

type MockVerifyResult = { payload: Record<string, unknown> };
let mockJwtVerify: jest.Mock<Promise<MockVerifyResult>, unknown[]>;

jest.mock("jose", () => ({
  jwtVerify: (...args: unknown[]) => mockJwtVerify(...args),
}));

// ── @/lib/db mock ─────────────────────────────────────────────────────────────
// Record constructor args so tests can assert the wrapper passed the JWT sub
// (never anything request-supplied) and the right bookmark mode.

interface CtorRecord { args: unknown[]; kind: string }
const ctorCalls: CtorRecord[] = [];
let nextBookmark: string | null = null;
let adminCtorThrows = false;

jest.mock("@/lib/db", () => {
  class FakeDB {
    constructor(kind: string, args: unknown[]) {
      ctorCalls.push({ kind, args });
    }
    bookmark() { return nextBookmark; }
  }
  return {
    D1_BOOKMARK_COOKIE: "cf-d1-bookmark",
    CustomerDB: class extends FakeDB {
      constructor(...args: unknown[]) { super("customer", args); }
    },
    CoachDB: class extends FakeDB {
      constructor(...args: unknown[]) { super("coach", args); }
    },
    AdminDB: class extends FakeDB {
      constructor(...args: unknown[]) {
        super("admin", args);
        if (adminCtorThrows) throw new Error("not admin");
      }
    },
  };
});

import {
  validateSupabaseJWT,
  readBookmarkCookie,
  bookmarkCookieHeader,
  withAuth,
  withCoachAuth,
  withAdminAuth,
  AuthError,
  type AuthContext,
} from "@/lib/middleware/auth";
import type { CompoundEnv } from "@/lib/db/env";

const USER_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";

function makeEnv(overrides: Record<string, unknown> = {}): CompoundEnv {
  return {
    SUPABASE_JWT_SECRET: "test-secret-at-least-32-chars-long!!!",
    ADMIN_EMAIL:         "admin@example.com",
    DB_CORE:             {},
    ...overrides,
  } as unknown as CompoundEnv;
}

function req(opts: { method?: string; headers?: Record<string, string> } = {}): Request {
  return new Request("http://localhost/api/test", {
    method:  opts.method ?? "GET",
    headers: opts.headers ?? {},
  });
}

function bearer(extra: Record<string, string> = {}): Record<string, string> {
  return { authorization: "Bearer header.payload.sig", ...extra };
}

/** Configure the jose mock to resolve with this payload. */
function verifyResolves(payload: Record<string, unknown>) {
  mockJwtVerify.mockResolvedValue({ payload });
}

beforeEach(() => {
  jest.clearAllMocks();
  ctorCalls.length = 0;
  nextBookmark = null;
  adminCtorThrows = false;
  mockJwtVerify = jest.fn();
});

// ── validateSupabaseJWT ───────────────────────────────────────────────────────

describe("validateSupabaseJWT", () => {
  it("throws AuthError 401 when the Authorization header is absent", async () => {
    await expect(validateSupabaseJWT(req(), makeEnv())).rejects.toMatchObject({
      name: "AuthError",
      status: 401,
    });
    expect(mockJwtVerify).not.toHaveBeenCalled();
  });

  it("throws AuthError 401 for a non-Bearer scheme", async () => {
    const r = req({ headers: { authorization: "Basic dXNlcjpwYXNz" } });
    await expect(validateSupabaseJWT(r, makeEnv())).rejects.toBeInstanceOf(AuthError);
    expect(mockJwtVerify).not.toHaveBeenCalled();
  });

  it("accepts a case-insensitive bearer prefix", async () => {
    verifyResolves({ sub: USER_ID, iat: 1, exp: 2 });
    const r = req({ headers: { authorization: "bearer some.jwt.token" } });
    const payload = await validateSupabaseJWT(r, makeEnv());
    expect(payload.sub).toBe(USER_ID);
  });

  it("throws AuthError 500 when SUPABASE_JWT_SECRET is not configured", async () => {
    const r = req({ headers: bearer() });
    await expect(
      validateSupabaseJWT(r, makeEnv({ SUPABASE_JWT_SECRET: undefined })),
    ).rejects.toMatchObject({ status: 500 });
    // Misconfiguration must never reach signature verification.
    expect(mockJwtVerify).not.toHaveBeenCalled();
  });

  it("pins verification to HS256 (alg-confusion guard)", async () => {
    verifyResolves({ sub: USER_ID, iat: 1, exp: 2 });
    await validateSupabaseJWT(req({ headers: bearer() }), makeEnv());
    const options = mockJwtVerify.mock.calls[0]![2] as { algorithms: string[] };
    expect(options.algorithms).toEqual(["HS256"]);
  });

  it("maps an expired/invalid token (jose rejection) to AuthError 401", async () => {
    mockJwtVerify.mockRejectedValue(new Error('"exp" claim timestamp check failed'));
    await expect(
      validateSupabaseJWT(req({ headers: bearer() }), makeEnv()),
    ).rejects.toMatchObject({ status: 401, message: "invalid or expired token" });
  });

  it("rejects a verified token whose sub claim is missing or non-string", async () => {
    verifyResolves({ iat: 1, exp: 2 }); // no sub
    await expect(
      validateSupabaseJWT(req({ headers: bearer() }), makeEnv()),
    ).rejects.toMatchObject({ status: 401 });
  });
});

// ── bookmark cookie helpers ───────────────────────────────────────────────────

describe("bookmark cookie helpers", () => {
  it("readBookmarkCookie extracts + url-decodes the bookmark among other cookies", () => {
    const r = req({
      headers: { cookie: "theme=dark; cf-d1-bookmark=abc%3D%3D; sid=x" },
    });
    expect(readBookmarkCookie(r)).toBe("abc==");
  });

  it("readBookmarkCookie returns null when the cookie is absent", () => {
    expect(readBookmarkCookie(req())).toBeNull();
    expect(readBookmarkCookie(req({ headers: { cookie: "other=1" } }))).toBeNull();
  });

  it("bookmarkCookieHeader emits HttpOnly/Secure/SameSite=Strict and encodes the value", () => {
    const header = bookmarkCookieHeader("a b==");
    expect(header).toContain("cf-d1-bookmark=a%20b%3D%3D");
    expect(header).toContain("HttpOnly");
    expect(header).toContain("Secure");
    expect(header).toContain("SameSite=Strict");
  });

  it("bookmarkCookieHeader returns null for a null bookmark", () => {
    expect(bookmarkCookieHeader(null)).toBeNull();
  });
});

// ── withAuth ──────────────────────────────────────────────────────────────────

describe("withAuth", () => {
  const okHandler = jest.fn(async (_req: Request, _ctx: AuthContext) =>
    new Response(JSON.stringify({ ok: true }), { status: 200 }),
  );

  it("returns 401 JSON when the token is missing", async () => {
    const res = await withAuth(okHandler)(req(), makeEnv());
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ error: "missing bearer token" });
    expect(okHandler).not.toHaveBeenCalled();
  });

  it("returns 401 JSON when the token is expired/invalid", async () => {
    mockJwtVerify.mockRejectedValue(new Error("expired"));
    const res = await withAuth(okHandler)(req({ headers: bearer() }), makeEnv());
    expect(res.status).toBe(401);
    expect(okHandler).not.toHaveBeenCalled();
  });

  it("surfaces the 500 misconfiguration status (not a generic 401)", async () => {
    const res = await withAuth(okHandler)(
      req({ headers: bearer() }),
      makeEnv({ SUPABASE_JWT_SECRET: undefined }),
    );
    expect(res.status).toBe(500);
  });

  it("passes userId from the verified JWT sub — never from the request", async () => {
    verifyResolves({ sub: USER_ID, iat: 1, exp: 2 });
    const r = req({ headers: bearer({ "x-user-id": "attacker-chosen" }) });
    const res = await withAuth(okHandler)(r, makeEnv());
    expect(res.status).toBe(200);
    const ctx = okHandler.mock.calls[0]![1];
    expect(ctx.userId).toBe(USER_ID);
    // CustomerDB constructed with the same verified sub.
    expect(ctorCalls[0]).toMatchObject({ kind: "customer" });
    expect(ctorCalls[0]!.args[0]).toBe(USER_ID);
  });

  it("routes GET reads through the prior bookmark cookie", async () => {
    verifyResolves({ sub: USER_ID, iat: 1, exp: 2 });
    const r = req({ headers: bearer({ cookie: "cf-d1-bookmark=bm-123" }) });
    await withAuth(okHandler)(r, makeEnv());
    expect(ctorCalls[0]!.args[2]).toBe("bm-123");
  });

  it("forces first-primary for writes (POST) so the user reads their write", async () => {
    verifyResolves({ sub: USER_ID, iat: 1, exp: 2 });
    const r = req({ method: "POST", headers: bearer({ cookie: "cf-d1-bookmark=bm-stale" }) });
    await withAuth(okHandler)(r, makeEnv());
    expect(ctorCalls[0]!.args[2]).toBe("first-primary");
  });

  it("persists the updated bookmark as a Set-Cookie on the response", async () => {
    verifyResolves({ sub: USER_ID, iat: 1, exp: 2 });
    nextBookmark = "bm-after";
    const res = await withAuth(okHandler)(req({ headers: bearer() }), makeEnv());
    expect(res.headers.get("set-cookie")).toContain("cf-d1-bookmark=bm-after");
  });

  it("adds no Set-Cookie when the session produced no bookmark", async () => {
    verifyResolves({ sub: USER_ID, iat: 1, exp: 2 });
    nextBookmark = null;
    const res = await withAuth(okHandler)(req({ headers: bearer() }), makeEnv());
    expect(res.headers.get("set-cookie")).toBeNull();
  });
});

// ── withCoachAuth ─────────────────────────────────────────────────────────────

describe("withCoachAuth", () => {
  const okHandler = jest.fn(async () => new Response("coach-ok", { status: 200 }));

  it("returns a bare 401 (no body) for an invalid token — no enumeration", async () => {
    mockJwtVerify.mockRejectedValue(new Error("bad sig"));
    const res = await withCoachAuth(okHandler)(req({ headers: bearer() }), makeEnv());
    expect(res.status).toBe(401);
    expect(await res.text()).toBe("");
    expect(okHandler).not.toHaveBeenCalled();
  });

  it.each(["user", "customer", undefined])(
    "returns 404 for role %p — coach routes can't be confirmed to exist",
    async (role) => {
      verifyResolves({ sub: USER_ID, role, iat: 1, exp: 2 });
      const res = await withCoachAuth(okHandler)(req({ headers: bearer() }), makeEnv());
      expect(res.status).toBe(404);
      expect(okHandler).not.toHaveBeenCalled();
    },
  );

  it.each(["coach", "admin"])("allows role %p and constructs CoachDB with the JWT sub", async (role) => {
    verifyResolves({ sub: USER_ID, role, iat: 1, exp: 2 });
    const res = await withCoachAuth(okHandler)(req({ headers: bearer() }), makeEnv());
    expect(res.status).toBe(200);
    expect(ctorCalls[0]).toMatchObject({ kind: "coach" });
    expect(ctorCalls[0]!.args[0]).toBe(USER_ID);
  });
});

// ── withAdminAuth ─────────────────────────────────────────────────────────────

describe("withAdminAuth", () => {
  const okHandler = jest.fn(async () => new Response("admin-ok", { status: 200 }));

  it("returns 404 (not 401) for an invalid token", async () => {
    mockJwtVerify.mockRejectedValue(new Error("bad sig"));
    const res = await withAdminAuth(okHandler)(req({ headers: bearer() }), makeEnv());
    expect(res.status).toBe(404);
  });

  it("returns 404 for a valid token with a non-admin role", async () => {
    verifyResolves({ sub: USER_ID, role: "coach", email: "admin@example.com", iat: 1, exp: 2 });
    const res = await withAdminAuth(okHandler)(req({ headers: bearer() }), makeEnv());
    expect(res.status).toBe(404);
    expect(okHandler).not.toHaveBeenCalled();
  });

  it("returns 404 when role is admin but the email does not match ADMIN_EMAIL", async () => {
    verifyResolves({ sub: USER_ID, role: "admin", email: "other@example.com", iat: 1, exp: 2 });
    const res = await withAdminAuth(okHandler)(req({ headers: bearer() }), makeEnv());
    expect(res.status).toBe(404);
  });

  it("returns 404 when the JWT carries no email claim at all", async () => {
    verifyResolves({ sub: USER_ID, role: "admin", iat: 1, exp: 2 });
    const res = await withAdminAuth(okHandler)(req({ headers: bearer() }), makeEnv());
    expect(res.status).toBe(404);
  });

  it("returns 404 when ADMIN_EMAIL is not configured (fail closed)", async () => {
    verifyResolves({ sub: USER_ID, role: "admin", email: "admin@example.com", iat: 1, exp: 2 });
    const res = await withAdminAuth(okHandler)(
      req({ headers: bearer() }),
      makeEnv({ ADMIN_EMAIL: undefined }),
    );
    expect(res.status).toBe(404);
  });

  it("matches ADMIN_EMAIL case-insensitively and runs the handler", async () => {
    verifyResolves({ sub: USER_ID, role: "admin", email: "ADMIN@Example.COM", iat: 1, exp: 2 });
    const res = await withAdminAuth(okHandler)(req({ headers: bearer() }), makeEnv());
    expect(res.status).toBe(200);
    expect(ctorCalls[0]).toMatchObject({ kind: "admin" });
  });

  it("returns 404 when AdminDB itself rejects the caller", async () => {
    verifyResolves({ sub: USER_ID, role: "admin", email: "admin@example.com", iat: 1, exp: 2 });
    adminCtorThrows = true;
    const res = await withAdminAuth(okHandler)(req({ headers: bearer() }), makeEnv());
    expect(res.status).toBe(404);
    expect(okHandler).not.toHaveBeenCalled();
  });
});
