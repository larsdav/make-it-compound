/**
 * Tests for lib/coach/cadence.ts. Covers input validation + the upsert
 * SQL path (single ON CONFLICT statement, no SELECT-then-INSERT race).
 */

import { createMockEnv } from "../../../__mocks__/cfEnvMock";

const env = createMockEnv();

jest.mock("@/lib/cf-context", () => ({
  getEnv:      () => env,
  getEnvAsync: () => Promise.resolve(env),
}));

import { upsertCadence, isValidCadence } from "@/lib/coach/cadence";

beforeEach(() => {
  jest.clearAllMocks();
  env.DB_SESSIONS._stmt.run.mockResolvedValue({ success: true, meta: { changes: 1 } });
});

describe("isValidCadence", () => {
  it.each(["weekly", "biweekly", "monthly", "quarterly", "off"])("accepts %s", (c) => {
    expect(isValidCadence(c)).toBe(true);
  });
  it.each(["daily", "yearly", "", "DROP TABLE", null, undefined, 42])("rejects %p", (c) => {
    expect(isValidCadence(c)).toBe(false);
  });
});

describe("upsertCadence", () => {
  it("rejects invalid cadence at runtime", async () => {
    // Cast through unknown so the runtime check is what's exercised.
    const res = await upsertCadence({
      coachId: "c", clientId: "u",
      cadence: "yearly" as unknown as "weekly",
      nextSessionAt: null,
    });
    expect(res.ok).toBe(false);
    expect(env.DB_SESSIONS._stmt.run).not.toHaveBeenCalled();
  });

  it("rejects an unparseable next_session_at", async () => {
    const res = await upsertCadence({
      coachId: "c", clientId: "u",
      cadence: "weekly",
      nextSessionAt: "not-a-date",
    });
    expect(res.ok).toBe(false);
  });

  it("issues a single ON CONFLICT upsert (not SELECT-then-INSERT)", async () => {
    await upsertCadence({
      coachId: "c", clientId: "u",
      cadence: "biweekly",
      nextSessionAt: "2026-06-01T15:00:00Z",
    });
    // Only one prepare call — the old impl did SELECT first then INSERT/UPDATE.
    expect(env.DB_SESSIONS.prepare).toHaveBeenCalledTimes(1);
    const sql = (env.DB_SESSIONS.prepare as jest.Mock).mock.calls[0][0] as string;
    expect(sql).toMatch(/ON CONFLICT/i);
  });
});
