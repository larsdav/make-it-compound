/**
 * Unit tests for lib/auth/mfa-enrollment-cache.ts — the enrollment lookup the
 * /api MFA gate uses on the bearer aal1 path.
 *
 * Contract: KV hit short-circuits; KV miss falls back to the admin listFactors
 * API and caches the result; any error fails OPEN (returns false = not
 * enrolled = don't block).
 */

const mockListFactors = jest.fn();
jest.mock("@/lib/auth/admin", () => ({
  createAdminClient: () => ({ auth: { admin: { mfa: { listFactors: (...a: unknown[]) => mockListFactors(...a) } } } }),
}));

import { isMfaEnrolled, invalidateMfaEnrollment } from "@/lib/auth/mfa-enrollment-cache";

const USER_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";

function kvMock(initial?: string) {
  const store = new Map<string, string>();
  if (initial !== undefined) store.set(`mfa_enrolled:${USER_ID}`, initial);
  return {
    get:    jest.fn(async (k: string) => store.get(k) ?? null),
    put:    jest.fn(async (k: string, v: string) => { store.set(k, v); }),
    delete: jest.fn(async (k: string) => { store.delete(k); }),
    _store: store,
  };
}

beforeEach(() => jest.clearAllMocks());

it("returns true from a cached '1' without hitting the admin API", async () => {
  const kv = kvMock("1");
  expect(await isMfaEnrolled(kv as never, USER_ID)).toBe(true);
  expect(mockListFactors).not.toHaveBeenCalled();
});

it("returns false from a cached '0' without hitting the admin API", async () => {
  const kv = kvMock("0");
  expect(await isMfaEnrolled(kv as never, USER_ID)).toBe(false);
  expect(mockListFactors).not.toHaveBeenCalled();
});

it("on a miss, resolves via admin listFactors and caches the result", async () => {
  const kv = kvMock();
  mockListFactors.mockResolvedValue({ data: { factors: [{ factor_type: "totp", status: "verified" }] }, error: null });
  expect(await isMfaEnrolled(kv as never, USER_ID)).toBe(true);
  expect(kv.put).toHaveBeenCalledWith(`mfa_enrolled:${USER_ID}`, "1", { expirationTtl: 300 });
});

it("treats an unverified/non-totp factor as not enrolled", async () => {
  const kv = kvMock();
  mockListFactors.mockResolvedValue({ data: { factors: [{ factor_type: "totp", status: "unverified" }] }, error: null });
  expect(await isMfaEnrolled(kv as never, USER_ID)).toBe(false);
  expect(kv.put).toHaveBeenCalledWith(`mfa_enrolled:${USER_ID}`, "0", { expirationTtl: 300 });
});

it("fails OPEN (false) when the admin API errors", async () => {
  const kv = kvMock();
  mockListFactors.mockResolvedValue({ data: null, error: { message: "503" } });
  expect(await isMfaEnrolled(kv as never, USER_ID)).toBe(false);
  expect(kv.put).not.toHaveBeenCalled(); // don't cache an error verdict
});

it("fails OPEN (false) when the admin client throws", async () => {
  const kv = kvMock();
  mockListFactors.mockRejectedValue(new Error("network"));
  expect(await isMfaEnrolled(kv as never, USER_ID)).toBe(false);
});

it("invalidate deletes the cache key", async () => {
  const kv = kvMock("1");
  await invalidateMfaEnrollment(kv as never, USER_ID);
  expect(kv.delete).toHaveBeenCalledWith(`mfa_enrolled:${USER_ID}`);
});
