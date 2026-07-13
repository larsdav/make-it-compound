/**
 * Unit tests for lib/auth/jwt-fast.ts
 *
 * verifyAccessTokenString() is the hot path for every authenticated request —
 * it replaces the Supabase HTTP round-trip with a local JWT verify. Getting
 * the failure modes wrong (accepting expired tokens, missing claims, wrong
 * audience) is a security regression, so we test them explicitly.
 *
 * jose is ESM-only and can't be imported in Jest's CJS environment, so we:
 *   - Mock jose's jwtVerify / createRemoteJWKSet at the module boundary.
 *   - Build test tokens with Node's built-in crypto (HMAC-SHA256) so the
 *     token structure is real but jose verification is controlled by our mock.
 *   - Test the claim-extraction logic (sub, aal, session_id, exp, aud) and
 *     all rejection paths independently of the jose signature implementation,
 *     which is covered by jose's own test suite.
 */

import { createHmac } from "node:crypto";

// ── jose mock ─────────────────────────────────────────────────────────────────
// Must come before any import that pulls jwt-fast (which imports jose).

type MockVerifyResult = {
  payload: Record<string, unknown>;
};

let mockJwtVerify = jest.fn<Promise<MockVerifyResult>, [string, unknown, unknown]>();

jest.mock("jose", () => ({
  jwtVerify:           (...args: unknown[]) => mockJwtVerify(...(args as Parameters<typeof mockJwtVerify>)),
  createRemoteJWKSet: jest.fn(() => "mock-jwks-resolver"),
}));

// ── Token helpers ─────────────────────────────────────────────────────────────

// Frozen clock. NOW_S used to be Date.now() at module LOAD, while jwt-fast's
// near-expiry check reads Date.now() at VERIFY time — in a full-suite run
// enough wall-clock seconds elapsed between the two that the "exactly 30s
// remaining" boundary token decayed to 29s and flipped the assertion (passed
// in isolation, flaked under load). Fake timers pin both sides to the same
// instant so the boundary is exact and deterministic.
const FIXED_NOW_MS = Date.parse("2026-07-13T12:00:00Z");
const NOW_S = Math.floor(FIXED_NOW_MS / 1000);
const HS256_SECRET = "test-hs256-secret-at-least-32-chars-long!!";

beforeAll(() => {
  jest.useFakeTimers({
    now: FIXED_NOW_MS,
    // Keep the async machinery real — dynamic import() and awaited promises
    // must still resolve without manual timer advancement.
    doNotFake: [
      "setTimeout", "setInterval", "setImmediate",
      "clearTimeout", "clearInterval", "clearImmediate",
      "nextTick", "queueMicrotask", "performance",
    ],
  });
});
afterAll(() => jest.useRealTimers());

function b64url(input: string | Buffer): string {
  const buf = typeof input === "string" ? Buffer.from(input) : input;
  return buf.toString("base64url");
}

/** Build a minimal JWT-shaped string (header.payload.sig). Not cryptographically
 *  valid — we never let the real jose verify it; the mock controls the outcome.
 *  The token content is only used to exercise the string/cookie parsing paths. */
function makeTestToken(payload: Record<string, unknown>): string {
  const header  = b64url(JSON.stringify({ alg: "HS256", typ: "JWT" }));
  const body    = b64url(JSON.stringify(payload));
  const sig     = createHmac("sha256", HS256_SECRET)
    .update(`${header}.${body}`)
    .digest("base64url");
  return `${header}.${body}.${sig}`;
}

// ── Setup / teardown ──────────────────────────────────────────────────────────

const originalEnv = process.env;

beforeEach(() => {
  jest.resetModules();
  mockJwtVerify = jest.fn();
  process.env = {
    ...originalEnv,
    SUPABASE_JWT_SECRET:      HS256_SECRET,
    NEXT_PUBLIC_SUPABASE_URL: "https://fake.supabase.co",
  };
});

afterEach(() => {
  process.env = originalEnv;
});

// ── Helper: import after env is set + modules reset ───────────────────────────

async function getVerify() {
  const mod = await import("@/lib/auth/jwt-fast");
  return mod.verifyAccessTokenString;
}

// ── Happy path ────────────────────────────────────────────────────────────────

describe("happy path — valid token with all claims", () => {
  it("returns a FastUser with id, email, aal, and sid from the token payload", async () => {
    mockJwtVerify.mockResolvedValueOnce({
      payload: { sub: "u-1", email: "a@b.com", aal: "aal2", session_id: "sess-1", exp: NOW_S + 3600 },
    });
    const token = makeTestToken({ sub: "u-1", email: "a@b.com", aal: "aal2", session_id: "sess-1", aud: "authenticated", exp: NOW_S + 3600 });
    const verify = await getVerify();
    const user = await verify(token);
    expect(user).not.toBeNull();
    expect(user!.id).toBe("u-1");
    expect(user!.email).toBe("a@b.com");
    expect(user!.aal).toBe("aal2");
    expect(user!.sid).toBe("sess-1");
  });

  it("defaults aal to aal1 when the claim is absent", async () => {
    mockJwtVerify.mockResolvedValueOnce({
      payload: { sub: "u-2", email: "b@b.com", exp: NOW_S + 3600 },
    });
    const token = makeTestToken({ sub: "u-2", email: "b@b.com", exp: NOW_S + 3600 });
    const verify = await getVerify();
    const user = await verify(token);
    expect(user!.aal).toBe("aal1");
  });

  it("defaults sid to null when session_id claim is absent", async () => {
    mockJwtVerify.mockResolvedValueOnce({
      payload: { sub: "u-3", email: "c@b.com", exp: NOW_S + 3600 },
    });
    const token = makeTestToken({ sub: "u-3", email: "c@b.com", exp: NOW_S + 3600 });
    const verify = await getVerify();
    const user = await verify(token);
    expect(user!.sid).toBeNull();
  });

  it("defaults email to empty string when claim is absent", async () => {
    mockJwtVerify.mockResolvedValueOnce({
      payload: { sub: "u-4", exp: NOW_S + 3600 },
    });
    const token = makeTestToken({ sub: "u-4", exp: NOW_S + 3600 });
    const verify = await getVerify();
    const user = await verify(token);
    expect(user!.email).toBe("");
  });
});

// ── Near-expiry ───────────────────────────────────────────────────────────────

describe("near-expiry rejection (<30s remaining)", () => {
  it("returns null when exp is <30s away, even if jose accepts the token", async () => {
    // jose mock says valid — but the near-expiry check in jwt-fast should reject it.
    mockJwtVerify.mockResolvedValueOnce({
      payload: { sub: "u-5", email: "e@b.com", exp: NOW_S + 20 },
    });
    const token = makeTestToken({ sub: "u-5", exp: NOW_S + 20 });
    const verify = await getVerify();
    expect(await verify(token)).toBeNull();
  });

  it("returns null for exactly 30s remaining (boundary: <30 is rejected)", async () => {
    mockJwtVerify.mockResolvedValueOnce({
      payload: { sub: "u-6", email: "f@b.com", exp: NOW_S + 30 },
    });
    const token = makeTestToken({ sub: "u-6", exp: NOW_S + 30 });
    const verify = await getVerify();
    // diff = exp - now = 30, which is NOT < 30, so this should pass.
    // NEAR_EXPIRY_SECONDS = 30, check is `< 30`, so 30s remaining is allowed.
    expect(await verify(token)).not.toBeNull();
  });

  it("returns null for 29s remaining (strictly < 30)", async () => {
    mockJwtVerify.mockResolvedValueOnce({
      payload: { sub: "u-7", email: "g@b.com", exp: NOW_S + 29 },
    });
    const token = makeTestToken({ sub: "u-7", exp: NOW_S + 29 });
    const verify = await getVerify();
    expect(await verify(token)).toBeNull();
  });
});

// ── Missing sub ───────────────────────────────────────────────────────────────

describe("missing sub claim", () => {
  it("returns null when jose succeeds but sub is absent", async () => {
    mockJwtVerify.mockResolvedValueOnce({
      payload: { email: "no-sub@b.com", exp: NOW_S + 3600 },
    });
    const token = makeTestToken({ email: "no-sub@b.com", exp: NOW_S + 3600 });
    const verify = await getVerify();
    expect(await verify(token)).toBeNull();
  });
});

// ── jose rejects the token ────────────────────────────────────────────────────

describe("jose signature / audience / expiry rejection", () => {
  it("returns null when both JWKS and HS256 verify throw (wrong signature)", async () => {
    // Both jwtVerify calls throw — simulates wrong key or bad signature.
    mockJwtVerify.mockRejectedValue(new Error("JWSSignatureVerificationFailed"));
    const token = makeTestToken({ sub: "u-bad", exp: NOW_S + 3600 });
    const verify = await getVerify();
    expect(await verify(token)).toBeNull();
  });

  it("returns null when jose throws JWTExpired (expired token)", async () => {
    mockJwtVerify.mockRejectedValue(Object.assign(new Error("JWTExpired"), { code: "ERR_JWT_EXPIRED" }));
    const token = makeTestToken({ sub: "u-exp", exp: NOW_S - 10 });
    const verify = await getVerify();
    expect(await verify(token)).toBeNull();
  });

  it("returns null when jose throws JWTClaimValidationFailed (wrong audience)", async () => {
    mockJwtVerify.mockRejectedValue(Object.assign(new Error("JWTClaimValidationFailed"), { code: "ERR_JWT_CLAIM_VALIDATION_FAILED" }));
    const token = makeTestToken({ sub: "u-aud", aud: "service_role", exp: NOW_S + 3600 });
    const verify = await getVerify();
    expect(await verify(token)).toBeNull();
  });
});

// ── Empty / malformed input ───────────────────────────────────────────────────

describe("empty or malformed token", () => {
  it("returns null for an empty string without calling jose", async () => {
    const verify = await getVerify();
    expect(await verify("")).toBeNull();
    expect(mockJwtVerify).not.toHaveBeenCalled();
  });

  it("returns null for a non-JWT string", async () => {
    mockJwtVerify.mockRejectedValue(new Error("JWSInvalid"));
    const verify = await getVerify();
    expect(await verify("not-a-jwt")).toBeNull();
  });
});

// ── No secrets configured ─────────────────────────────────────────────────────

describe("no secrets configured", () => {
  it("returns null when neither JWKS URL nor HS256 secret is set", async () => {
    process.env.NEXT_PUBLIC_SUPABASE_URL = undefined as unknown as string;
    process.env.SUPABASE_JWT_SECRET      = undefined as unknown as string;
    const token = makeTestToken({ sub: "u-nosec", exp: NOW_S + 3600 });
    const verify = await getVerify();
    expect(await verify(token)).toBeNull();
  });
});

// ── JWKS path: first verify succeeds, HS256 not attempted ────────────────────

describe("JWKS success skips HS256 fallback", () => {
  it("does not call jwtVerify a second time when JWKS path succeeds", async () => {
    mockJwtVerify.mockResolvedValueOnce({
      payload: { sub: "u-jwks", email: "jwks@b.com", exp: NOW_S + 3600 },
    });
    const token = makeTestToken({ sub: "u-jwks", exp: NOW_S + 3600 });
    const verify = await getVerify();
    await verify(token);
    // Called once for JWKS (ES256/RS256), not again for HS256.
    expect(mockJwtVerify).toHaveBeenCalledTimes(1);
  });
});
