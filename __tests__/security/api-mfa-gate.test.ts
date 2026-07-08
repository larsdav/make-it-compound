/**
 * Server-side MFA gate for the /api surface (2026-07-08 — closes the
 * bearer-surface MFA gap).
 *
 * Two concerns:
 *   1. getApiUser()'s gate logic: an ENROLLED caller presenting an aal1 token
 *      on a data route is denied in enforce mode (returns null → the route's
 *      own `if (!user) return unauthorized()` 401s), observed-only in log mode,
 *      and untouched in off mode. A FACTORLESS aal1 caller, an aal2 caller, and
 *      a carve-out route (allowAal1) always pass. Lookup failure fails OPEN.
 *   2. The allowAal1 carve-out allowlist is frozen: only routes explicitly
 *      listed here may pass { allowAal1: true } to getApiUser, so a data route
 *      can't silently exempt itself from the gate.
 */

import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";

// ── mocks (mirror __tests__/lib/auth/api-user.test.ts) ─────────────────────
const mockVerifyAccessTokenString = jest.fn();
jest.mock("@/lib/auth/jwt-fast", () => ({
  verifyAccessTokenString: (...a: unknown[]) => mockVerifyAccessTokenString(...a),
}));

const mockGetUser = jest.fn();
const mockGetSession = jest.fn();
jest.mock("@/lib/auth/server", () => ({
  createClient: jest.fn().mockResolvedValue({
    auth: {
      getUser:    (...a: unknown[]) => mockGetUser(...a),
      getSession: (...a: unknown[]) => mockGetSession(...a),
    },
  }),
}));

const mockIsMfaEnrolled = jest.fn();
jest.mock("@/lib/auth/mfa-enrollment-cache", () => ({
  isMfaEnrolled: (...a: unknown[]) => mockIsMfaEnrolled(...a),
}));

const mockGetEnvAsync = jest.fn();
jest.mock("@/lib/cf-context", () => ({
  getEnvAsync: (...a: unknown[]) => mockGetEnvAsync(...a),
}));

let headerMap: Map<string, string>;
jest.mock("next/headers", () => ({
  headers: async () => ({ get: (k: string) => headerMap.get(k.toLowerCase()) ?? null }),
}));

import { getApiUser } from "@/lib/auth/api-user";

const USER_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";

/** Build a JWT whose payload carries the given aal (header + sig are ignored —
 *  getApiUser only base64-decodes the claim; upstream already verified it). */
function tokenWithAal(aal: "aal1" | "aal2"): string {
  const b64 = Buffer.from(JSON.stringify({ aal })).toString("base64url");
  return `h.${b64}.s`;
}

const ORIGINAL_MODE = process.env.MFA_API_ENFORCEMENT;

beforeEach(() => {
  jest.clearAllMocks();
  headerMap = new Map();
  mockGetUser.mockResolvedValue({ data: { user: null } });
  mockGetSession.mockResolvedValue({ data: { session: null } });
  mockVerifyAccessTokenString.mockResolvedValue(null);
  mockGetEnvAsync.mockResolvedValue({ KV_CACHE: {} });
  mockIsMfaEnrolled.mockResolvedValue(false);
});
afterAll(() => { process.env.MFA_API_ENFORCEMENT = ORIGINAL_MODE; });

function bearer(aal: "aal1" | "aal2") {
  headerMap.set("authorization", "Bearer x.y.z");
  mockVerifyAccessTokenString.mockResolvedValue({ id: USER_ID, email: "m@test.com", aal, sid: "s1", amr: [] });
}
function cookie(aal: "aal1" | "aal2", factors: Array<{ factor_type: string; status: string }>) {
  mockGetUser.mockResolvedValue({ data: { user: { id: USER_ID, email: "web@test.com", factors } } });
  mockGetSession.mockResolvedValue({ data: { session: { access_token: tokenWithAal(aal) } } });
}

describe("enforce mode", () => {
  beforeEach(() => { process.env.MFA_API_ENFORCEMENT = "enforce"; });

  it("BLOCKS an enrolled bearer caller presenting aal1 (the closed gap)", async () => {
    bearer("aal1");
    mockIsMfaEnrolled.mockResolvedValue(true);
    expect(await getApiUser()).toBeNull();
    expect(mockIsMfaEnrolled).toHaveBeenCalledWith(expect.anything(), USER_ID);
  });

  it("BLOCKS an enrolled cookie caller presenting aal1 (enrolled read free off getUser factors)", async () => {
    cookie("aal1", [{ factor_type: "totp", status: "verified" }]);
    expect(await getApiUser()).toBeNull();
    // Cookie path never needs the KV/admin lookup.
    expect(mockIsMfaEnrolled).not.toHaveBeenCalled();
  });

  it("ALLOWS a factorless aal1 caller (legitimately aal1 — no factor to challenge)", async () => {
    bearer("aal1");
    mockIsMfaEnrolled.mockResolvedValue(false);
    expect(await getApiUser()).toEqual({ id: USER_ID, email: "m@test.com" });
  });

  it("ALLOWS an aal2 caller without ever looking up enrollment (hot path)", async () => {
    bearer("aal2");
    expect(await getApiUser()).toEqual({ id: USER_ID, email: "m@test.com" });
    expect(mockIsMfaEnrolled).not.toHaveBeenCalled();
  });

  it("ALLOWS an enrolled aal1 caller on a carve-out route (allowAal1)", async () => {
    bearer("aal1");
    mockIsMfaEnrolled.mockResolvedValue(true);
    expect(await getApiUser({ allowAal1: true })).toEqual({ id: USER_ID, email: "m@test.com" });
    expect(mockIsMfaEnrolled).not.toHaveBeenCalled();
  });

  it("FAILS OPEN when the enrollment lookup throws (never deny on an availability blip)", async () => {
    bearer("aal1");
    mockIsMfaEnrolled.mockRejectedValue(new Error("admin API 503"));
    expect(await getApiUser()).toEqual({ id: USER_ID, email: "m@test.com" });
  });

  it("still returns null for an unauthenticated request (no identity → no gate)", async () => {
    expect(await getApiUser()).toBeNull();
  });
});

describe("log mode (Phase 0 — observe, never deny)", () => {
  beforeEach(() => { process.env.MFA_API_ENFORCEMENT = "log"; });

  it("does NOT block an enrolled aal1 caller — returns the user (would-block only logged)", async () => {
    bearer("aal1");
    mockIsMfaEnrolled.mockResolvedValue(true);
    expect(await getApiUser()).toEqual({ id: USER_ID, email: "m@test.com" });
  });
});

describe("off mode (default — fully inert)", () => {
  beforeEach(() => { process.env.MFA_API_ENFORCEMENT = "off"; });

  it("never runs the enrollment lookup, even for an aal1 caller", async () => {
    bearer("aal1");
    mockIsMfaEnrolled.mockResolvedValue(true);
    expect(await getApiUser()).toEqual({ id: USER_ID, email: "m@test.com" });
    expect(mockIsMfaEnrolled).not.toHaveBeenCalled();
  });

  it("treats an unrecognized value as off (fail-safe on a typo)", async () => {
    process.env.MFA_API_ENFORCEMENT = "ENFORCE_TYPO";
    bearer("aal1");
    mockIsMfaEnrolled.mockResolvedValue(true);
    expect(await getApiUser()).toEqual({ id: USER_ID, email: "m@test.com" });
    expect(mockIsMfaEnrolled).not.toHaveBeenCalled();
  });
});

// ── carve-out allowlist freeze ─────────────────────────────────────────────
/**
 * Routes permitted to pass { allowAal1: true } to getApiUser — i.e. the MFA
 * challenge/enroll/step-up/recovery surfaces that legitimately serve a
 * pre-aal2 caller. EMPTY today: every current /api/auth/mfa route is itself
 * aal2-gated, so none needs the carve-out. A new entry here is a deliberate
 * decision that this route must remain reachable at aal1.
 */
const ALLOW_AAL1_ROUTES = new Set<string>([]);

describe("allowAal1 carve-out allowlist is frozen", () => {
  const API_DIR = join(process.cwd(), "app", "api");
  function routeFiles(dir: string): string[] {
    const out: string[] = [];
    for (const entry of readdirSync(dir)) {
      const full = join(dir, entry);
      if (statSync(full).isDirectory()) out.push(...routeFiles(full));
      else if (entry === "route.ts") out.push(full);
    }
    return out;
  }

  it("no route sets allowAal1 unless it is in ALLOW_AAL1_ROUTES", () => {
    const offenders: string[] = [];
    for (const file of routeFiles(API_DIR)) {
      const key = relative(API_DIR, file).split(sep).join("/").replace(/\/route\.ts$/, "");
      const src = readFileSync(file, "utf8");
      if (/allowAal1\s*:\s*true/.test(src) && !ALLOW_AAL1_ROUTES.has(key)) offenders.push(key);
    }
    // A non-empty array means a data route exempted itself from the MFA gate.
    // If the exemption is legitimate, add the route to ALLOW_AAL1_ROUTES above.
    expect(offenders).toEqual([]);
  });
});
