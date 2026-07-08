/**
 * lib/referrals.ts — code-format trust boundary + pending-referral stamping
 * (growth WS-9). The reward-grant path is exercised end-to-end via the Paddle
 * webhook suite; here we pin the pure/format pieces and the self-referral
 * block that keeps the program honest.
 */
import { createMockEnv } from "../../__mocks__/cfEnvMock";
import type { CompoundEnv } from "@/lib/db/env";

jest.mock("@/lib/notifications", () => ({ notify: jest.fn() }));
const trackMock = jest.fn();
jest.mock("@/lib/analytics/track", () => ({ track: (...a: unknown[]) => trackMock(...a) }));

import {
  isValidReferralCodeFormat,
  recordPendingReferral,
  REFERRAL_ANNUAL_CAP,
} from "@/lib/referrals";

const mockEnv = createMockEnv();
const env = mockEnv as unknown as CompoundEnv;

beforeEach(() => {
  jest.clearAllMocks();
  const stmt = mockEnv.DB_CORE._stmt;
  mockEnv.DB_CORE.prepare.mockReturnValue(stmt);
  stmt.bind.mockReturnValue(stmt);
  stmt.run.mockResolvedValue({ success: true, meta: { changes: 1 } });
  stmt.first.mockResolvedValue(null);
});

describe("isValidReferralCodeFormat", () => {
  it("accepts 8-char codes from the unambiguous alphabet", () => {
    expect(isValidReferralCodeFormat("ABCDEFGH")).toBe(true);
    expect(isValidReferralCodeFormat("23456789")).toBe(true);
  });

  it("rejects wrong length, ambiguous chars, and injection junk", () => {
    expect(isValidReferralCodeFormat("")).toBe(false);
    expect(isValidReferralCodeFormat("SHORT")).toBe(false);
    expect(isValidReferralCodeFormat("ABCDEFGHI")).toBe(false); // 9 chars
    expect(isValidReferralCodeFormat("ABCDEFG0")).toBe(false);  // 0 excluded
    expect(isValidReferralCodeFormat("ABCDEFGO")).toBe(false);  // O excluded
    expect(isValidReferralCodeFormat("ABCDEFG1")).toBe(false);  // 1 excluded
    expect(isValidReferralCodeFormat("abcdefgh")).toBe(false);  // lowercase (callers uppercase first)
    expect(isValidReferralCodeFormat("AB'; -- H")).toBe(false);
  });
});

describe("recordPendingReferral", () => {
  const REFERRER = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
  const REFEREE  = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";

  it("stamps a pending row and fires referral_created", async () => {
    mockEnv.DB_CORE._stmt.first.mockResolvedValueOnce({ user_id: REFERRER }); // code lookup
    await recordPendingReferral(env, { code: "ABCDEFGH", refereeUserId: REFEREE });

    const inserts = mockEnv.DB_CORE.prepare.mock.calls
      .map((c: unknown[]) => c[0] as string)
      .filter((sql: string) => sql.includes("INSERT OR IGNORE INTO referrals"));
    expect(inserts).toHaveLength(1);
    expect(trackMock).toHaveBeenCalledWith(env, "referral_created", expect.objectContaining({ userId: REFERRER }));
  });

  it("blocks self-referral (code owner = referee)", async () => {
    mockEnv.DB_CORE._stmt.first.mockResolvedValueOnce({ user_id: REFEREE });
    await recordPendingReferral(env, { code: "ABCDEFGH", refereeUserId: REFEREE });

    const inserts = mockEnv.DB_CORE.prepare.mock.calls
      .map((c: unknown[]) => c[0] as string)
      .filter((sql: string) => sql.includes("INSERT OR IGNORE INTO referrals"));
    expect(inserts).toHaveLength(0);
    expect(trackMock).not.toHaveBeenCalled();
  });

  it("drops unknown and malformed codes silently", async () => {
    await recordPendingReferral(env, { code: "ABCDEFGH", refereeUserId: REFEREE }); // first() → null
    await recordPendingReferral(env, { code: "not a code", refereeUserId: REFEREE });
    const inserts = mockEnv.DB_CORE.prepare.mock.calls
      .map((c: unknown[]) => c[0] as string)
      .filter((sql: string) => sql.includes("INSERT OR IGNORE INTO referrals"));
    expect(inserts).toHaveLength(0);
  });

  it("does not double-fire analytics when the referee row already exists", async () => {
    mockEnv.DB_CORE._stmt.first.mockResolvedValueOnce({ user_id: REFERRER });
    mockEnv.DB_CORE._stmt.run.mockResolvedValueOnce({ success: true, meta: { changes: 0 } });
    await recordPendingReferral(env, { code: "ABCDEFGH", refereeUserId: REFEREE });
    expect(trackMock).not.toHaveBeenCalled();
  });
});

describe("cap constant", () => {
  it("matches the D2 decision (12/rolling year)", () => {
    expect(REFERRAL_ANNUAL_CAP).toBe(12);
  });
});
