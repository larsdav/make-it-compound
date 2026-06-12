/**
 * Tests for lib/ai/opt-out.ts — per-user AI processing opt-out
 * (Privacy Policy §9, migration 0090).
 */

import { isAiOptedOut, filterAiOptedOut, setAiOptOut, type AiOptOutEnv } from "@/lib/ai/opt-out";

function makeDb(rowsByUser: Record<string, number | undefined>) {
  const first = jest.fn();
  const run = jest.fn().mockResolvedValue({ meta: { changes: 1 } });
  const bound: string[] = [];
  const prepare = jest.fn((sql: string) => ({
    bind: (...args: unknown[]) => {
      bound.push(String(args[args.length - 1] ?? args[0]));
      const userId = sql.startsWith("UPDATE") ? String(args[1]) : String(args[0]);
      return {
        first: () => {
          first(userId);
          const v = rowsByUser[userId];
          return Promise.resolve(v === undefined ? null : { ai_opt_out: v });
        },
        run,
      };
    },
  }));
  return { prepare, first, run };
}

function makeKv(stored: Record<string, string> = {}) {
  return {
    get: jest.fn((key: string) => Promise.resolve(stored[key] ?? null)),
    put: jest.fn().mockResolvedValue(undefined),
    delete: jest.fn().mockResolvedValue(undefined),
  };
}

function makeEnv(db: ReturnType<typeof makeDb>, kv?: ReturnType<typeof makeKv>): AiOptOutEnv {
  return { DB_CORE: db as never, KV_CACHE: kv as never };
}

describe("isAiOptedOut", () => {
  it("returns false for a user with the flag unset", async () => {
    const env = makeEnv(makeDb({ u1: 0 }), makeKv());
    expect(await isAiOptedOut("u1", env)).toBe(false);
  });

  it("returns true for an opted-out user and caches the result", async () => {
    const kv = makeKv();
    const env = makeEnv(makeDb({ u1: 1 }), kv);
    expect(await isAiOptedOut("u1", env)).toBe(true);
    expect(kv.put).toHaveBeenCalledWith("ai-optout:u1", "1", { expirationTtl: 300 });
  });

  it("serves from KV without touching D1 when cached", async () => {
    const db = makeDb({ u1: 0 });
    const env = makeEnv(db, makeKv({ "ai-optout:u1": "1" }));
    expect(await isAiOptedOut("u1", env)).toBe(true);
    expect(db.first).not.toHaveBeenCalled();
  });

  it("treats a cached '0' as not opted out (no D1 read)", async () => {
    const db = makeDb({ u1: 1 });
    const env = makeEnv(db, makeKv({ "ai-optout:u1": "0" }));
    expect(await isAiOptedOut("u1", env)).toBe(false);
    expect(db.first).not.toHaveBeenCalled();
  });

  it("returns false for an unknown user", async () => {
    const env = makeEnv(makeDb({}), makeKv());
    expect(await isAiOptedOut("ghost", env)).toBe(false);
  });

  it("works without KV_CACHE (cron deps objects)", async () => {
    const env = { DB_CORE: makeDb({ u1: 1 }) as never };
    expect(await isAiOptedOut("u1", env)).toBe(true);
  });

  it("fails open when D1 errors", async () => {
    const env: AiOptOutEnv = {
      DB_CORE: { prepare: () => { throw new Error("boom"); } } as never,
    };
    expect(await isAiOptedOut("u1", env)).toBe(false);
  });
});

describe("filterAiOptedOut", () => {
  it("drops opted-out ids and keeps order", async () => {
    const env = makeEnv(makeDb({ a: 0, b: 1, c: 0 }), makeKv());
    expect(await filterAiOptedOut(["a", "b", "c"], env)).toEqual(["a", "c"]);
  });

  it("returns empty when everyone opted out", async () => {
    const env = makeEnv(makeDb({ a: 1 }), makeKv());
    expect(await filterAiOptedOut(["a"], env)).toEqual([]);
  });
});

describe("setAiOptOut", () => {
  it("writes the flag and busts the cache key", async () => {
    const db = makeDb({});
    const kv = makeKv();
    await setAiOptOut("u1", true, makeEnv(db, kv));
    expect(db.run).toHaveBeenCalled();
    expect(kv.delete).toHaveBeenCalledWith("ai-optout:u1");
  });

  it("survives a failed cache bust (TTL bounds staleness)", async () => {
    const db = makeDb({});
    const kv = makeKv();
    kv.delete.mockRejectedValue(new Error("kv down"));
    await expect(setAiOptOut("u1", false, makeEnv(db, kv))).resolves.toBeUndefined();
    expect(db.run).toHaveBeenCalled();
  });
});
