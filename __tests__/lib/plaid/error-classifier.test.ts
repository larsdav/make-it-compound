/**
 * Tests for lib/plaid/error-classifier.ts
 *
 * classifyPlaidError:
 *   - non-retriable codes → shouldRetry=false, shouldNotifyUser=true, no DB query
 *   - retriable codes    → exponential backoff, capped at 48h
 *   - backoff counts only same-code errors
 *   - unknown codes with < 2 history → retry 4h
 *   - unknown codes repeated 3x     → stop retrying, notify user
 *   - unknown codes 2x              → conservative 12h retry
 *
 * recordPlaidError:
 *   - inserts audit row with correct binds
 *   - null errorMessage when omitted
 *   - never throws even when DB fails
 */

import { classifyPlaidError, recordPlaidError } from "@/lib/plaid/error-classifier";
import { createMockEnv } from "../../../__mocks__/cfEnvMock";

const env = createMockEnv();

jest.mock("@/lib/cf-context", () => ({
  getEnvAsync: () => Promise.resolve(env),
}));

const ITEM_ID = "item-abc-123";

function stubHistory(rows: Array<{ error_code: string; created_at: string }>) {
  env.DB_AUDIT._stmt.all.mockResolvedValue({ success: true, meta: {}, results: rows });
}

beforeEach(() => {
  jest.clearAllMocks();
  const stmt = env.DB_AUDIT._stmt;
  env.DB_AUDIT.prepare.mockReturnValue(stmt);
  stmt.bind.mockReturnValue(stmt);
  stmt.run.mockResolvedValue({ success: true, meta: { changes: 1 } });
  stubHistory([]);
});

// ── Non-retriable codes ───────────────────────────────────────────────────────

describe("classifyPlaidError — non-retriable codes", () => {
  const codes = [
    "ITEM_LOGIN_REQUIRED",
    "INVALID_CREDENTIALS",
    "INVALID_MFA",
    "INSTITUTION_NO_LONGER_SUPPORTED",
    "USER_PERMISSION_REVOKED",
    "ACCESS_NOT_GRANTED",
    "ITEM_NOT_FOUND",
  ];

  for (const code of codes) {
    it(`${code} → shouldRetry=false, shouldNotifyUser=true, no DB query`, async () => {
      const result = await classifyPlaidError({ error_code: code, error_message: "err" }, ITEM_ID);
      expect(result.shouldRetry).toBe(false);
      expect(result.shouldNotifyUser).toBe(true);
      expect(result.retryAfterHours).toBe(0);
      // Short-circuits before hitting the DB
      expect(env.DB_AUDIT.prepare).not.toHaveBeenCalled();
    });
  }
});

// ── Retriable-with-backoff codes ──────────────────────────────────────────────

describe("classifyPlaidError — retriable with exponential backoff", () => {
  it("first attempt (no history) → 1h (2^0)", async () => {
    const result = await classifyPlaidError(
      { error_code: "INSTITUTION_DOWN", error_message: "down" }, ITEM_ID,
    );
    expect(result.shouldRetry).toBe(true);
    expect(result.shouldNotifyUser).toBe(false);
    expect(result.retryAfterHours).toBe(1);
  });

  it("second attempt (1 prior same-code) → 2h (2^1)", async () => {
    stubHistory([{ error_code: "INSTITUTION_DOWN", created_at: "2026-06-01T00:00:00Z" }]);
    const result = await classifyPlaidError(
      { error_code: "INSTITUTION_DOWN", error_message: "" }, ITEM_ID,
    );
    expect(result.retryAfterHours).toBe(2);
  });

  it("third attempt (2 prior same-code) → 4h (2^2)", async () => {
    stubHistory([
      { error_code: "INSTITUTION_DOWN", created_at: "2026-06-01T01:00:00Z" },
      { error_code: "INSTITUTION_DOWN", created_at: "2026-06-01T00:00:00Z" },
    ]);
    const result = await classifyPlaidError(
      { error_code: "INSTITUTION_DOWN", error_message: "" }, ITEM_ID,
    );
    expect(result.retryAfterHours).toBe(4);
  });

  it("caps backoff at 48h regardless of attempt count", async () => {
    stubHistory(
      Array.from({ length: 10 }, (_, i) => ({
        error_code: "RATE_LIMIT_EXCEEDED",
        created_at: `2026-06-0${i + 1}T00:00:00Z`,
      })),
    );
    const result = await classifyPlaidError(
      { error_code: "RATE_LIMIT_EXCEEDED", error_message: "" }, ITEM_ID,
    );
    expect(result.retryAfterHours).toBe(48);
  });

  it("counts only same-code errors for backoff (different codes do not increase backoff)", async () => {
    stubHistory([
      { error_code: "INSTITUTION_NOT_RESPONDING", created_at: "2026-06-01T00:00:00Z" },
      { error_code: "SOME_OTHER_CODE",             created_at: "2026-06-01T01:00:00Z" },
    ]);
    const result = await classifyPlaidError(
      { error_code: "INSTITUTION_NOT_RESPONDING", error_message: "" }, ITEM_ID,
    );
    expect(result.retryAfterHours).toBe(2); // 2^1, 1 same-code hit
  });
});

// ── Unknown codes ─────────────────────────────────────────────────────────────

describe("classifyPlaidError — unknown error codes", () => {
  it("empty history → retry after 4h, no notification", async () => {
    const result = await classifyPlaidError(
      { error_code: "TOTALLY_UNKNOWN", error_message: "" }, ITEM_ID,
    );
    expect(result.shouldRetry).toBe(true);
    expect(result.retryAfterHours).toBe(4);
    expect(result.shouldNotifyUser).toBe(false);
  });

  it("1 prior error (insufficient history) → retry after 4h", async () => {
    stubHistory([{ error_code: "MYSTERY_CODE", created_at: "2026-06-01T00:00:00Z" }]);
    const result = await classifyPlaidError(
      { error_code: "MYSTERY_CODE", error_message: "" }, ITEM_ID,
    );
    expect(result.shouldRetry).toBe(true);
    expect(result.retryAfterHours).toBe(4);
  });

  it("2 repeated unknown errors → conservative 12h retry, no notification", async () => {
    stubHistory([
      { error_code: "WEIRD_CODE", created_at: "2026-06-02T00:00:00Z" },
      { error_code: "WEIRD_CODE", created_at: "2026-06-01T00:00:00Z" },
    ]);
    const result = await classifyPlaidError(
      { error_code: "WEIRD_CODE", error_message: "" }, ITEM_ID,
    );
    expect(result.shouldRetry).toBe(true);
    expect(result.retryAfterHours).toBe(12);
    expect(result.shouldNotifyUser).toBe(false);
  });

  it("3+ repeated unknown errors → stop retrying, notify user", async () => {
    stubHistory([
      { error_code: "WEIRD_CODE", created_at: "2026-06-03T00:00:00Z" },
      { error_code: "WEIRD_CODE", created_at: "2026-06-02T00:00:00Z" },
      { error_code: "WEIRD_CODE", created_at: "2026-06-01T00:00:00Z" },
    ]);
    const result = await classifyPlaidError(
      { error_code: "WEIRD_CODE", error_message: "" }, ITEM_ID,
    );
    expect(result.shouldRetry).toBe(false);
    expect(result.shouldNotifyUser).toBe(true);
  });
});

// ── recordPlaidError ──────────────────────────────────────────────────────────

describe("recordPlaidError", () => {
  it("inserts a row into plaid_item_errors", async () => {
    await recordPlaidError({
      itemId: ITEM_ID, userId: "user-abc",
      errorCode: "INSTITUTION_DOWN", errorMessage: "down", retryDecision: "retried",
    });
    expect(env.DB_AUDIT.prepare).toHaveBeenCalledWith(
      expect.stringContaining("INSERT INTO plaid_item_errors"),
    );
    expect(env.DB_AUDIT._stmt.run).toHaveBeenCalled();
  });

  it("binds itemId, userId, errorCode, retryDecision in the INSERT", async () => {
    await recordPlaidError({
      itemId: "item-xyz", userId: "user-xyz",
      errorCode: "INVALID_CREDENTIALS", retryDecision: "user_notified",
    });
    const args = (env.DB_AUDIT._stmt.bind as jest.Mock).mock.calls.flat();
    expect(args).toContain("item-xyz");
    expect(args).toContain("user-xyz");
    expect(args).toContain("INVALID_CREDENTIALS");
    expect(args).toContain("user_notified");
  });

  it("binds null for errorMessage when omitted", async () => {
    await recordPlaidError({
      itemId: "item-xyz", userId: "user-xyz",
      errorCode: "INSTITUTION_DOWN", retryDecision: "skipped",
    });
    const args = (env.DB_AUDIT._stmt.bind as jest.Mock).mock.calls.flat();
    expect(args).toContain(null);
  });

  it("never throws when the DB insert fails", async () => {
    env.DB_AUDIT._stmt.run.mockRejectedValue(new Error("DB exploded"));
    await expect(
      recordPlaidError({ itemId: ITEM_ID, userId: "u", errorCode: "X", retryDecision: "retried" }),
    ).resolves.toBeUndefined();
  });
});
