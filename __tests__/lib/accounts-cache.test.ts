/**
 * Tests for lib/accounts-cache.ts
 *
 * Contracts:
 *   - getAccountsLiteForUser: cache HIT returns parsed data without querying D1
 *   - getAccountsLiteForUser: cache MISS queries D1, decrypts mask, stores in KV
 *   - getAccountsLiteForUser: handles corrupted KV JSON gracefully (falls through to D1)
 *   - invalidateAccountsForUser: deletes the KV key
 *   - getAccountsLiteForScope: merges multiple users' lists
 */

import { getAccountsLiteForUser, getAccountsLiteForScope, invalidateAccountsForUser } from "@/lib/accounts-cache";
import { createMockEnv } from "../../__mocks__/cfEnvMock";

// Mock encryption so tests are deterministic
jest.mock("@/lib/encryption", () => ({
  decryptAccountMask: jest.fn((mask: string) => `decrypted:${mask}`),
}));

const env = createMockEnv();
const USER_A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const USER_B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";

beforeEach(() => {
  jest.clearAllMocks();
  const stmt = env.DB_CORE._stmt;
  env.DB_CORE.prepare.mockReturnValue(stmt);
  stmt.bind.mockReturnValue(stmt);
  env.KV_CACHE.get.mockResolvedValue(null);
  env.KV_CACHE.put.mockResolvedValue(undefined);
  env.KV_CACHE.delete.mockResolvedValue(undefined);
});

describe("getAccountsLiteForUser", () => {
  it("returns cached data without hitting D1 on a cache HIT", async () => {
    const cached = JSON.stringify([{ id: "a1", name: "Checking", mask: "1234" }]);
    env.KV_CACHE.get.mockResolvedValue(cached);

    const result = await getAccountsLiteForUser(USER_A, env as never);

    expect(result).toHaveLength(1);
    expect(result[0]!.name).toBe("Checking");
    // D1 should NOT have been queried
    expect(env.DB_CORE.prepare).not.toHaveBeenCalled();
  });

  it("queries D1 on a cache MISS and stores result in KV", async () => {
    env.KV_CACHE.get.mockResolvedValue(null);
    env.DB_CORE._stmt.all.mockResolvedValue({
      success: true, meta: {},
      results: [
        { id: "a1", name: "Checking", mask: "encrypted-4321" },
        { id: "a2", name: "Savings",  mask: null },
      ],
    });

    const result = await getAccountsLiteForUser(USER_A, env as never);

    expect(result).toHaveLength(2);
    expect(result[0]!.mask).toBe("decrypted:encrypted-4321");
    expect(result[1]!.mask).toBeNull();
    // Must store result in KV for future reads
    expect(env.KV_CACHE.put).toHaveBeenCalledWith(
      `accounts-lite:${USER_A}:v1`,
      expect.any(String),
      expect.objectContaining({ expirationTtl: expect.any(Number) }),
    );
  });

  it("falls through to D1 when cached JSON is corrupted", async () => {
    env.KV_CACHE.get.mockResolvedValue("not-valid-json{{");
    env.DB_CORE._stmt.all.mockResolvedValue({ success: true, meta: {}, results: [] });

    const result = await getAccountsLiteForUser(USER_A, env as never);
    expect(result).toEqual([]);
    // D1 WAS queried despite the cache entry existing
    expect(env.DB_CORE.prepare).toHaveBeenCalled();
  });

  it("returns empty list when D1 has no accounts", async () => {
    env.DB_CORE._stmt.all.mockResolvedValue({ success: true, meta: {}, results: [] });
    const result = await getAccountsLiteForUser(USER_A, env as never);
    expect(result).toEqual([]);
  });

  it("uses the correct KV key format (accounts-lite:userId:v1)", async () => {
    env.DB_CORE._stmt.all.mockResolvedValue({ success: true, meta: {}, results: [] });
    await getAccountsLiteForUser(USER_A, env as never);
    expect(env.KV_CACHE.get).toHaveBeenCalledWith(`accounts-lite:${USER_A}:v1`);
  });
});

describe("invalidateAccountsForUser", () => {
  it("deletes the correct KV key", async () => {
    await invalidateAccountsForUser(USER_A, env as never);
    expect(env.KV_CACHE.delete).toHaveBeenCalledWith(`accounts-lite:${USER_A}:v1`);
  });
});

describe("getAccountsLiteForScope", () => {
  it("returns combined list from multiple users", async () => {
    env.KV_CACHE.get
      .mockResolvedValueOnce(JSON.stringify([{ id: "a1", name: "User A Checking", mask: null }]))
      .mockResolvedValueOnce(JSON.stringify([{ id: "b1", name: "User B Savings", mask: null }]));

    const result = await getAccountsLiteForScope([USER_A, USER_B], env as never);

    expect(result).toHaveLength(2);
    const names = result.map((a) => a.name);
    expect(names).toContain("User A Checking");
    expect(names).toContain("User B Savings");
  });

  it("returns empty list for an empty userIds array", async () => {
    const result = await getAccountsLiteForScope([], env as never);
    expect(result).toEqual([]);
    expect(env.KV_CACHE.get).not.toHaveBeenCalled();
  });

  it("single user scope returns only that user's accounts (no duplicates)", async () => {
    env.KV_CACHE.get.mockResolvedValue(
      JSON.stringify([
        { id: "a1", name: "Checking", mask: null },
        { id: "a2", name: "Savings",  mask: null },
      ]),
    );
    const result = await getAccountsLiteForScope([USER_A], env as never);
    expect(result).toHaveLength(2);
  });
});
