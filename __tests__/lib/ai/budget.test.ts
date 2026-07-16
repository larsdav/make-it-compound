/**
 * Tests for lib/ai/budget.ts — AI call-count circuit breaker.
 *
 * The GLOBAL counter (`ai:calls:<date>`) moved off KV onto the atomic
 * `ops_counters` D1 table (2026-07-10 — see lib/ops-counters.ts); these
 * tests mock DB_CORE with the repo's shared D1 mock (__mocks__/cfEnvMock).
 * The PER-USER counter (`ai:user:<userId>:<date>`) is untouched and still
 * mocked as a plain KV_CACHE double.
 */

import {
  aiBudgetExhausted,
  aiDisabled,
  recordAiCalls,
  withAiBudget,
  userBudgetExhausted,
  recordUserCall,
  withUserBudget,
} from "@/lib/ai/budget";
import { mockD1Database, type MockD1 } from "../../../__mocks__/cfEnvMock";

const origCap = process.env.AI_DAILY_CALL_CAP;
const origUserCap = process.env.AI_USER_DAILY_CALL_CAP;
const origEnabled = process.env.AI_ENABLED;
afterEach(() => {
  if (origCap === undefined) delete process.env.AI_DAILY_CALL_CAP;
  else process.env.AI_DAILY_CALL_CAP = origCap;
  if (origUserCap === undefined) delete process.env.AI_USER_DAILY_CALL_CAP;
  else process.env.AI_USER_DAILY_CALL_CAP = origUserCap;
  if (origEnabled === undefined) delete process.env.AI_ENABLED;
  else process.env.AI_ENABLED = origEnabled;
});

function makeKv(stored: string | null = null) {
  return {
    get: jest.fn().mockResolvedValue(stored),
    put: jest.fn().mockResolvedValue(undefined),
  };
}

/** D1 mock standing in for DB_CORE's ops_counters row. `stored` seeds what
 *  `SELECT count FROM ops_counters WHERE counter_key = ?` (readOpsCounter)
 *  returns — null means no row yet (readOpsCounter reads that as 0). */
function makeDb(stored: number | null = null): MockD1 {
  const db = mockD1Database();
  db._stmt.first.mockResolvedValue(stored === null ? null : { count: stored });
  return db;
}

function makeEnv(opts: { db?: MockD1; kv?: ReturnType<typeof makeKv> } = {}) {
  const env: Record<string, unknown> = {};
  if (opts.db) env.DB_CORE = opts.db;
  if (opts.kv) env.KV_CACHE = opts.kv;
  return env;
}

describe("aiBudgetExhausted", () => {
  it("fails open when DB_CORE is absent from env", async () => {
    expect(await aiBudgetExhausted({})).toBe(false);
  });

  it("fails open when DB_CORE is null", async () => {
    expect(await aiBudgetExhausted({ DB_CORE: null })).toBe(false);
  });

  it("returns false when counter is below the cap", async () => {
    process.env.AI_DAILY_CALL_CAP = "1000";
    expect(await aiBudgetExhausted(makeEnv({ db: makeDb(100) }))).toBe(false);
  });

  it("returns true when counter equals the cap", async () => {
    process.env.AI_DAILY_CALL_CAP = "500";
    expect(await aiBudgetExhausted(makeEnv({ db: makeDb(500) }))).toBe(true);
  });

  it("returns true when counter exceeds the cap", async () => {
    process.env.AI_DAILY_CALL_CAP = "500";
    expect(await aiBudgetExhausted(makeEnv({ db: makeDb(9999) }))).toBe(true);
  });

  it("treats a missing counter row as 0 (no calls yet today)", async () => {
    expect(await aiBudgetExhausted(makeEnv({ db: makeDb(null) }))).toBe(false);
  });

  it("fails open when the D1 read throws", async () => {
    const db = mockD1Database();
    db._stmt.first.mockRejectedValue(new Error("D1 down"));
    expect(await aiBudgetExhausted(makeEnv({ db }))).toBe(false);
  });

  it("uses the default cap (10000) when AI_DAILY_CALL_CAP is unset", async () => {
    delete process.env.AI_DAILY_CALL_CAP;
    expect(await aiBudgetExhausted(makeEnv({ db: makeDb(9999) }))).toBe(false);
    expect(await aiBudgetExhausted(makeEnv({ db: makeDb(10000) }))).toBe(true);
  });

  it("falls back to default cap when AI_DAILY_CALL_CAP is non-numeric", async () => {
    process.env.AI_DAILY_CALL_CAP = "not-a-number";
    expect(await aiBudgetExhausted(makeEnv({ db: makeDb(10000) }))).toBe(true);
  });

  it("reads the ops_counters row keyed on today's UTC date", async () => {
    const db = makeDb(0);
    await aiBudgetExhausted(makeEnv({ db }));
    expect(db._stmt.bind).toHaveBeenCalledWith(expect.stringMatching(/^ai:calls:\d{4}-\d{2}-\d{2}$/));
  });
});

describe("AI_ENABLED kill switch (aiDisabled)", () => {
  it("is enabled by default (unset)", () => {
    delete process.env.AI_ENABLED;
    expect(aiDisabled({})).toBe(false);
  });

  it.each(["false", "0", "no", "off", " FALSE ", "Off"])(
    "disables on explicit falsey value %j (binding)",
    (v) => {
      expect(aiDisabled({ AI_ENABLED: v })).toBe(true);
    },
  );

  it.each(["true", "1", "yes", "on", "typo"])(
    "stays enabled on %j (default-on: only explicit falsey disables)",
    (v) => {
      expect(aiDisabled({ AI_ENABLED: v })).toBe(false);
    },
  );

  it("reads process.env when the binding is absent (main worker / local)", () => {
    process.env.AI_ENABLED = "false";
    expect(aiDisabled({})).toBe(true);
  });

  it("env binding wins over process.env (consumer worker has no process.env)", () => {
    process.env.AI_ENABLED = "false";
    expect(aiDisabled({ AI_ENABLED: "true" })).toBe(false);
  });

  it("makes aiBudgetExhausted report exhausted even with a zero counter", async () => {
    expect(await aiBudgetExhausted({ ...makeEnv({ db: makeDb(0) }), AI_ENABLED: "false" })).toBe(true);
  });

  it("wins even when DB_CORE is absent (where the breaker would fail open)", async () => {
    expect(await aiBudgetExhausted({ AI_ENABLED: "false" })).toBe(true);
  });

  it("withAiBudget serves the fallback and records nothing when disabled", async () => {
    const db = makeDb(0);
    const run      = jest.fn().mockResolvedValue("ai result");
    const fallback = jest.fn().mockReturnValue("fallback result");

    const result = await withAiBudget(
      { ...makeEnv({ db }), AI_ENABLED: "false" }, "test_feature", run, fallback,
    );

    expect(result).toBe("fallback result");
    expect(run).not.toHaveBeenCalled();
    expect(db._stmt.run).not.toHaveBeenCalled();
  });

  it("withUserBudget serves the fallback when disabled", async () => {
    const kv = makeKv();
    const run      = jest.fn().mockResolvedValue("ai result");
    const fallback = jest.fn().mockReturnValue("fallback result");

    const result = await withUserBudget(
      { ...makeEnv({ db: makeDb(0), kv }), AI_ENABLED: "false" }, "ask", "user-1", run, fallback,
    );

    expect(result).toBe("fallback result");
    expect(run).not.toHaveBeenCalled();
    expect(kv.put).not.toHaveBeenCalled();
  });
});

describe("recordAiCalls", () => {
  it("bumps the counter via a single atomic UPSERT — no get-then-put race", async () => {
    const db = makeDb();
    await recordAiCalls(makeEnv({ db }), 3);

    // The whole point of the fix: one write statement, no preceding SELECT.
    // A get-then-put implementation would call `.first()` (or equivalent
    // read) before `.run()`; bumpOpsCounter never does.
    expect(db._stmt.first).not.toHaveBeenCalled();
    expect(db.prepare).toHaveBeenCalledTimes(1);
    expect(db._stmt.run).toHaveBeenCalledTimes(1);

    const sql = (db.prepare as jest.Mock).mock.calls[0]?.[0] as string;
    expect(sql).toMatch(/INSERT INTO ops_counters/);
    expect(sql).toMatch(/ON CONFLICT\(counter_key\) DO UPDATE SET/);
    expect(sql).toMatch(/count = count \+ excluded\.count/);
    expect(db._stmt.bind).toHaveBeenCalledWith(
      expect.stringMatching(/^ai:calls:\d{4}-\d{2}-\d{2}$/),
      3,
      expect.any(String),
    );
  });

  it("defaults count=1 when not specified", async () => {
    const db = makeDb();
    await recordAiCalls(makeEnv({ db }));
    expect(db._stmt.bind).toHaveBeenCalledWith(expect.any(String), 1, expect.any(String));
  });

  it("does nothing when DB_CORE is absent (no throw)", async () => {
    await expect(recordAiCalls({})).resolves.toBeUndefined();
  });

  it("does nothing when DB_CORE is null (no throw)", async () => {
    await expect(recordAiCalls({ DB_CORE: null })).resolves.toBeUndefined();
  });

  it("silently swallows D1 errors", async () => {
    const db = makeDb();
    db._stmt.run.mockRejectedValue(new Error("D1 error"));
    await expect(recordAiCalls(makeEnv({ db }))).resolves.toBeUndefined();
  });
});

describe("withAiBudget", () => {
  it("calls run() and records the call when budget is available", async () => {
    process.env.AI_DAILY_CALL_CAP = "1000";
    const db = makeDb(0);
    const run      = jest.fn().mockResolvedValue("ai result");
    const fallback = jest.fn().mockReturnValue("fallback result");

    const result = await withAiBudget(makeEnv({ db }), "test_feature", run, fallback);

    expect(result).toBe("ai result");
    expect(run).toHaveBeenCalledTimes(1);
    expect(fallback).not.toHaveBeenCalled();
    expect(db._stmt.run).toHaveBeenCalledTimes(1);
  });

  it("calls fallback() and skips run() when budget is exhausted", async () => {
    process.env.AI_DAILY_CALL_CAP = "5";
    const db = makeDb(5);
    const run      = jest.fn().mockResolvedValue("ai result");
    const fallback = jest.fn().mockReturnValue("fallback result");

    const result = await withAiBudget(makeEnv({ db }), "test_feature", run, fallback);

    expect(result).toBe("fallback result");
    expect(run).not.toHaveBeenCalled();
    expect(fallback).toHaveBeenCalledTimes(1);
    expect(db._stmt.run).not.toHaveBeenCalled();
  });

  it("propagates errors thrown by run()", async () => {
    const db = makeDb(0);
    const run = jest.fn().mockRejectedValue(new Error("model unavailable"));

    await expect(
      withAiBudget(makeEnv({ db }), "fail_test", run, () => "fallback"),
    ).rejects.toThrow("model unavailable");
  });

  it("records the correct call count when calls param > 1", async () => {
    process.env.AI_DAILY_CALL_CAP = "1000";
    const db = makeDb(10);
    await withAiBudget(makeEnv({ db }), "batch_feature", () => Promise.resolve("ok"), () => "fallback", 5);
    expect(db._stmt.bind).toHaveBeenCalledWith(expect.any(String), 5, expect.any(String));
  });
});

describe("userBudgetExhausted", () => {
  it("fails open when KV_CACHE is absent from env", async () => {
    expect(await userBudgetExhausted({}, "user-1")).toBe(false);
  });

  it("returns false when the per-user counter is below the cap", async () => {
    process.env.AI_USER_DAILY_CALL_CAP = "50";
    expect(await userBudgetExhausted(makeEnv({ kv: makeKv("49") }), "user-1")).toBe(false);
  });

  it("returns true when the per-user counter equals the cap", async () => {
    process.env.AI_USER_DAILY_CALL_CAP = "50";
    expect(await userBudgetExhausted(makeEnv({ kv: makeKv("50") }), "user-1")).toBe(true);
  });

  it("uses the default cap (50) when AI_USER_DAILY_CALL_CAP is unset", async () => {
    delete process.env.AI_USER_DAILY_CALL_CAP;
    expect(await userBudgetExhausted(makeEnv({ kv: makeKv("49") }), "user-1")).toBe(false);
    expect(await userBudgetExhausted(makeEnv({ kv: makeKv("50") }), "user-1")).toBe(true);
  });

  it("reads the per-user counter key", async () => {
    const kv = makeKv("0");
    await userBudgetExhausted(makeEnv({ kv }), "user-abc");
    expect(kv.get).toHaveBeenCalledWith(expect.stringMatching(/^ai:user:user-abc:\d{4}-\d{2}-\d{2}$/));
  });

  it("fails open when KV.get throws", async () => {
    const kv = { get: jest.fn().mockRejectedValue(new Error("KV down")), put: jest.fn() };
    expect(await userBudgetExhausted(makeEnv({ kv }), "user-1")).toBe(false);
  });
});

describe("recordUserCall", () => {
  it("bumps the per-user key with a 25h TTL", async () => {
    const kv = makeKv("4");
    await recordUserCall(makeEnv({ kv }), "user-abc");
    expect(kv.put).toHaveBeenCalledWith(
      expect.stringMatching(/^ai:user:user-abc:\d{4}-\d{2}-\d{2}$/),
      "5",
      expect.objectContaining({ expirationTtl: 25 * 60 * 60 }),
    );
  });

  it("initialises the counter to 1 when the key is missing", async () => {
    const kv = makeKv(null);
    await recordUserCall(makeEnv({ kv }), "user-1");
    expect(kv.put).toHaveBeenCalledWith(expect.any(String), "1", expect.any(Object));
  });

  it("does nothing when KV is absent (no throw)", async () => {
    await expect(recordUserCall({}, "user-1")).resolves.toBeUndefined();
  });

  it("silently swallows KV errors", async () => {
    const kv = { get: jest.fn().mockRejectedValue(new Error("KV error")), put: jest.fn() };
    await expect(recordUserCall(makeEnv({ kv }), "user-1")).resolves.toBeUndefined();
  });
});

describe("withUserBudget", () => {
  it("runs and records both counters when both budgets are available", async () => {
    process.env.AI_DAILY_CALL_CAP = "1000";
    process.env.AI_USER_DAILY_CALL_CAP = "50";
    const db = makeDb(0);
    const kv = makeKv("0");
    const run      = jest.fn().mockResolvedValue("ai result");
    const fallback = jest.fn().mockReturnValue("fallback result");

    const result = await withUserBudget(makeEnv({ db, kv }), "ask", "user-1", run, fallback);

    expect(result).toBe("ai result");
    expect(fallback).not.toHaveBeenCalled();
    // Global counter now recorded via the D1 atomic UPSERT...
    expect(db._stmt.run).toHaveBeenCalledTimes(1);
    expect(db._stmt.bind).toHaveBeenCalledWith(expect.stringMatching(/^ai:calls:/), 1, expect.any(String));
    // ...per-user counter is unchanged (still KV).
    expect(kv.put).toHaveBeenCalledWith(expect.stringMatching(/^ai:user:user-1:/), "1", expect.any(Object));
  });

  it("falls back without running when the global budget is exhausted", async () => {
    process.env.AI_DAILY_CALL_CAP = "5";
    const db = makeDb(5);
    const kv = makeKv("0");
    const run = jest.fn();

    const result = await withUserBudget(makeEnv({ db, kv }), "ask", "user-1", run, () => "fallback");

    expect(result).toBe("fallback");
    expect(run).not.toHaveBeenCalled();
    expect(db._stmt.run).not.toHaveBeenCalled();
    expect(kv.put).not.toHaveBeenCalled();
  });

  it("falls back without running when the per-user budget is exhausted", async () => {
    process.env.AI_DAILY_CALL_CAP = "1000";
    process.env.AI_USER_DAILY_CALL_CAP = "5";
    const db = makeDb(0);   // global check passes (below cap)
    const kv = makeKv("5"); // per-user check is at cap
    const run = jest.fn();

    const result = await withUserBudget(makeEnv({ db, kv }), "ask", "user-1", run, () => "fallback");

    expect(result).toBe("fallback");
    expect(run).not.toHaveBeenCalled();
    expect(db._stmt.run).not.toHaveBeenCalled();
    expect(kv.put).not.toHaveBeenCalled();
  });

  it("propagates errors thrown by run()", async () => {
    const db = makeDb(0);
    const kv = makeKv("0");
    const run = jest.fn().mockRejectedValue(new Error("model unavailable"));
    await expect(
      withUserBudget(makeEnv({ db, kv }), "ask", "user-1", run, () => "fallback"),
    ).rejects.toThrow("model unavailable");
  });
});
