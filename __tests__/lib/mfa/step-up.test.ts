/**
 * Tests for lib/mfa/step-up.ts — requireRecentMfa
 *
 * Contracts:
 *   - No secret → ok=true (dev bypass)
 *   - Missing cookie → ok=false, reason=missing, redirectTo=/auth/mfa?...
 *   - Malformed cookie (no dot, non-numeric ts) → ok=false, reason=malformed
 *   - Bad HMAC signature → ok=false, reason=bad_signature
 *   - Expired (ts older than maxAgeMs) → ok=false, reason=expired
 *   - Valid recent cookie (signed for THIS user) → ok=true
 *   - Cookie bound to a DIFFERENT user → ok=false (shared-browser binding)
 *   - Cookie present but no userId supplied → fail closed (reason=missing)
 *   - redirectTo encodes the returnTo path
 *   - Default maxAge is 5 minutes; custom maxAge is respected
 */

import { requireRecentMfa, STEP_UP_COOKIE_NAME } from "@/lib/mfa/step-up";

// ── Cookie mock ───────────────────────────────────────────────────────────────
// jest.mock is hoisted; we can't reference a const declared below the factory.
// Use a module-factory that captures nothing from outer scope, then wire it
// up via mockImplementation in beforeEach.

jest.mock("next/headers", () => ({
  cookies: jest.fn(),
  headers: jest.fn(),
}));

import { cookies as mockCookies, headers as mockHeaders } from "next/headers";
const _cookies = mockCookies as jest.Mock;
const _headers = mockHeaders as jest.Mock;

// Per-test cookie store — reconfigured in each describe's beforeEach
const getCookie = jest.fn();
beforeEach(() => {
  _cookies.mockResolvedValue({ get: getCookie });
  // No x-mic-step-up bearer header in these tests — exercise the cookie path.
  _headers.mockResolvedValue({ get: () => null });
  getCookie.mockReset();
});

// ── Secret env helpers ────────────────────────────────────────────────────────

const origStepUp   = process.env.STEP_UP_SECRET;
const origSession  = process.env.SESSION_TIMEOUT_SECRET;

afterEach(() => {
  if (origStepUp  === undefined) delete process.env.STEP_UP_SECRET;
  else process.env.STEP_UP_SECRET = origStepUp;
  if (origSession === undefined) delete process.env.SESSION_TIMEOUT_SECRET;
  else process.env.SESSION_TIMEOUT_SECRET = origSession;
  jest.clearAllMocks();
});

const SECRET = "test-step-up-secret-32chars-long!";
const USER_A = "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa";
const USER_B = "bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb";

/** Build a valid user-bound signed cookie value (signed `${ts}:${userId}`). */
async function buildValidCookie(tsMs: number, userId: string, secret = SECRET): Promise<string> {
  const ts  = String(tsMs);
  const key = await crypto.subtle.importKey(
    "raw", new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" }, false, ["sign"],
  );
  const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`${ts}:${userId}`));
  const hex = Array.from(new Uint8Array(sig)).map((b) => b.toString(16).padStart(2, "0")).join("");
  return `${ts}.${hex}`;
}

// ── No secret → bypass ────────────────────────────────────────────────────────

describe("requireRecentMfa — no secret configured", () => {
  it("returns ok=true without checking the cookie when no secret is set", async () => {
    delete process.env.STEP_UP_SECRET;
    delete process.env.SESSION_TIMEOUT_SECRET;
    const result = await requireRecentMfa({ returnTo: "/app/settings", userId: USER_A });
    expect(result.ok).toBe(true);
    expect(getCookie).not.toHaveBeenCalled();
  });
});

// ── Missing cookie ────────────────────────────────────────────────────────────

describe("requireRecentMfa — missing cookie", () => {
  beforeEach(() => { process.env.STEP_UP_SECRET = SECRET; });

  it("returns ok=false with reason=missing when cookie is absent", async () => {
    getCookie.mockReturnValue(undefined);
    const result = await requireRecentMfa({ returnTo: "/app/settings", userId: USER_A });
    expect(result.ok).toBe(false);
    expect(result.reason).toBe("missing");
  });

  it("redirectTo points to /auth/mfa with reason=stepup and next= the returnTo", async () => {
    getCookie.mockReturnValue(undefined);
    const result = await requireRecentMfa({ returnTo: "/app/settings", userId: USER_A });
    expect(result.redirectTo).toContain("/auth/mfa");
    expect(result.redirectTo).toContain("reason=stepup");
    expect(result.redirectTo).toContain(encodeURIComponent("/app/settings"));
  });
});

// ── Malformed cookie ──────────────────────────────────────────────────────────

describe("requireRecentMfa — malformed cookie", () => {
  beforeEach(() => { process.env.STEP_UP_SECRET = SECRET; });

  it("no dot at all → reason=malformed", async () => {
    getCookie.mockReturnValue({ value: "nodotinhere" });
    const result = await requireRecentMfa({ returnTo: "/app/settings", userId: USER_A });
    expect(result.ok).toBe(false);
    expect(result.reason).toBe("malformed");
  });

  it("non-numeric timestamp → reason=malformed", async () => {
    getCookie.mockReturnValue({ value: "notanumber.somesig" });
    const result = await requireRecentMfa({ returnTo: "/app/settings", userId: USER_A });
    expect(result.ok).toBe(false);
    expect(result.reason).toBe("malformed");
  });
});

// ── Bad signature ─────────────────────────────────────────────────────────────

describe("requireRecentMfa — bad signature", () => {
  beforeEach(() => { process.env.STEP_UP_SECRET = SECRET; });

  it("tampered sig → reason=bad_signature", async () => {
    const ts = String(Date.now());
    getCookie.mockReturnValue({ value: `${ts}.deadbeefdeadbeef` });
    const result = await requireRecentMfa({ returnTo: "/app/settings", userId: USER_A });
    expect(result.ok).toBe(false);
    expect(result.reason).toBe("bad_signature");
  });

  it("cookie signed with a different secret → reason=bad_signature", async () => {
    const cookie = await buildValidCookie(Date.now(), USER_A, "wrong-secret-entirely-different!");
    getCookie.mockReturnValue({ value: cookie });
    const result = await requireRecentMfa({ returnTo: "/app/settings", userId: USER_A });
    expect(result.ok).toBe(false);
    expect(result.reason).toBe("bad_signature");
  });
});

// ── User binding (shared-browser step-up bypass regression) ────────────────────

describe("requireRecentMfa — user binding", () => {
  beforeEach(() => { process.env.STEP_UP_SECRET = SECRET; });

  it("a cookie minted for user A does NOT authorise user B", async () => {
    const cookie = await buildValidCookie(Date.now() - 30_000, USER_A);
    getCookie.mockReturnValue({ value: cookie });
    const result = await requireRecentMfa({ returnTo: "/app/settings", userId: USER_B });
    expect(result.ok).toBe(false);
    expect(result.reason).toBe("bad_signature");
  });

  it("fails closed (reason=missing) when a cookie is present but no userId is supplied", async () => {
    const cookie = await buildValidCookie(Date.now() - 30_000, USER_A);
    getCookie.mockReturnValue({ value: cookie });
    const result = await requireRecentMfa({ returnTo: "/app/settings" });
    expect(result.ok).toBe(false);
    expect(result.reason).toBe("missing");
  });
});

// ── Expired ───────────────────────────────────────────────────────────────────

describe("requireRecentMfa — expired", () => {
  beforeEach(() => { process.env.STEP_UP_SECRET = SECRET; });

  it("cookie older than default 5 min → reason=expired", async () => {
    const sixMinAgo = Date.now() - 6 * 60 * 1000;
    const cookie    = await buildValidCookie(sixMinAgo, USER_A);
    getCookie.mockReturnValue({ value: cookie });
    const result = await requireRecentMfa({ returnTo: "/app/settings", userId: USER_A });
    expect(result.ok).toBe(false);
    expect(result.reason).toBe("expired");
  });

  it("cookie older than custom maxAgeMs → reason=expired", async () => {
    const twoMinAgo = Date.now() - 2 * 60 * 1000;
    const cookie    = await buildValidCookie(twoMinAgo, USER_A);
    getCookie.mockReturnValue({ value: cookie });
    // maxAgeMs = 1 min → 2 min old cookie is expired
    const result = await requireRecentMfa({ returnTo: "/app/settings", maxAgeMs: 60_000, userId: USER_A });
    expect(result.ok).toBe(false);
    expect(result.reason).toBe("expired");
  });
});

// ── Valid cookie ──────────────────────────────────────────────────────────────

describe("requireRecentMfa — valid recent cookie", () => {
  beforeEach(() => { process.env.STEP_UP_SECRET = SECRET; });

  it("freshly signed cookie within default window → ok=true", async () => {
    const cookie = await buildValidCookie(Date.now() - 30_000, USER_A); // 30s ago
    getCookie.mockReturnValue({ value: cookie });
    const result = await requireRecentMfa({ returnTo: "/app/settings", userId: USER_A });
    expect(result.ok).toBe(true);
    expect(result.reason).toBeUndefined();
    expect(result.redirectTo).toBeUndefined();
  });

  it("falls back to SESSION_TIMEOUT_SECRET when STEP_UP_SECRET is unset", async () => {
    delete process.env.STEP_UP_SECRET;
    process.env.SESSION_TIMEOUT_SECRET = SECRET;
    const cookie = await buildValidCookie(Date.now() - 10_000, USER_A);
    getCookie.mockReturnValue({ value: cookie });
    const result = await requireRecentMfa({ returnTo: "/app/dashboard", userId: USER_A });
    expect(result.ok).toBe(true);
  });

  it("STEP_UP_COOKIE_NAME constant is exported and equals mic-mfa-step", () => {
    expect(STEP_UP_COOKIE_NAME).toBe("mic-mfa-step");
  });
});
