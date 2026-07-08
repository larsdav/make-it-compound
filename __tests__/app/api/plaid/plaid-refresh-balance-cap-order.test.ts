/**
 * Regression: POST /api/plaid/refresh-balance must consume the per-user daily
 * cap (PLAID_REFRESH_DAILY_PER_USER) ONLY on the path that actually calls Plaid.
 *
 * rateLimit(Kv) increments the counter on every invocation, so evaluating the
 * per-user cap before the cooldown short-circuit / global breaker burned a
 * user's whole daily quota on cache-hits that made zero billable calls. The cap
 * now runs LAST (after cooldown + breaker), tying the quota to real $0.12 calls.
 */

import { NextRequest } from "next/server";
import { createMockEnv } from "../../../../__mocks__/cfEnvMock";

const env = createMockEnv();

jest.mock("@/lib/cf-context", () => ({
  getEnv:      () => env,
  getEnvAsync: () => Promise.resolve(env),
}));

const mockGetApiUser = jest.fn();
jest.mock("@/lib/auth/api-user", () => ({
  getApiUser: (...a: unknown[]) => mockGetApiUser(...a),
}));

const mockRefreshAccountBalances = jest.fn();
jest.mock("@/lib/plaid/sync", () => ({
  refreshAccountBalances: (...a: unknown[]) => mockRefreshAccountBalances(...a),
}));

jest.mock("@/lib/plaid", () => ({
  classifyPlaidError: () => ({ category: "other", userMessage: "err", errorCode: "X" }),
}));

const USER = { id: "user-42", email: "u@test.com" };

function post(body: unknown) {
  return import("@/app/api/plaid/refresh-balance/route").then(({ POST }) =>
    POST(
      new NextRequest("http://localhost/api/plaid/refresh-balance", {
        method:  "POST",
        body:    JSON.stringify(body),
        headers: { "Content-Type": "application/json" },
      }),
    ),
  );
}

/** True iff the per-user rate-limit bucket (`plaid-refresh:user:*`) was read or
 *  written — i.e. the cap was consumed. */
function perUserCapTouched(): boolean {
  const reads  = env.KV_CACHE.get.mock.calls.some((c) => String(c[0]).includes("plaid-refresh:user"));
  const writes = env.KV_CACHE.put.mock.calls.some((c) => String(c[0]).includes("plaid-refresh:user"));
  return reads || writes;
}

beforeEach(() => {
  jest.clearAllMocks();
  mockGetApiUser.mockResolvedValue(USER);
  mockRefreshAccountBalances.mockResolvedValue({ accountsUpdated: 3 });
  env.KV_CACHE.get.mockReset().mockResolvedValue(null);
  env.KV_CACHE.put.mockReset().mockResolvedValue(undefined);
  env.DB_CORE._stmt.first.mockReset().mockResolvedValue(null);
});

describe("POST /api/plaid/refresh-balance — per-user cap ordering", () => {
  it("does NOT consume the per-user cap on a cooldown cache-hit (no Plaid call)", async () => {
    env.DB_CORE._stmt.first
      .mockResolvedValueOnce({ id: "row-1", user_id: USER.id }) // ownership
      .mockResolvedValueOnce({ n: 1 });                         // cooldown: still fresh

    const res  = await post({ itemId: "item-1" });
    const json = (await res.json()) as { skipped?: string };

    expect(json.skipped).toBe("cooldown");
    expect(mockRefreshAccountBalances).not.toHaveBeenCalled();
    expect(perUserCapTouched()).toBe(false);
  });

  it("consumes the per-user cap and calls Plaid on the billable path", async () => {
    env.DB_CORE._stmt.first
      .mockResolvedValueOnce({ id: "row-1", user_id: USER.id }) // ownership
      .mockResolvedValueOnce({ n: 0 });                         // cooldown: stale → call Plaid

    const res  = await post({ itemId: "item-1" });
    const json = (await res.json()) as { ok?: boolean; accountsUpdated?: number };

    expect(json.ok).toBe(true);
    expect(json.accountsUpdated).toBe(3);
    expect(mockRefreshAccountBalances).toHaveBeenCalledWith("item-1");
    expect(perUserCapTouched()).toBe(true);
  });

  it("returns 429 user_daily_cap when the per-user quota is exhausted on the billable path", async () => {
    env.DB_CORE._stmt.first
      .mockResolvedValueOnce({ id: "row-1", user_id: USER.id }) // ownership
      .mockResolvedValueOnce({ n: 0 });                         // cooldown: stale
    // Per-user KV window already at the default cap (10).
    env.KV_CACHE.get.mockImplementation(async (k: string) =>
      String(k).includes("plaid-refresh:user")
        ? JSON.stringify({ count: 10, resetAt: Date.now() + 60_000 })
        : null,
    );

    const res  = await post({ itemId: "item-1" });
    const json = (await res.json()) as { code?: string };

    expect(res.status).toBe(429);
    expect(json.code).toBe("user_daily_cap");
    expect(mockRefreshAccountBalances).not.toHaveBeenCalled();
  });
});
