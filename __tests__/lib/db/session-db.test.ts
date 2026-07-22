import { createSession, isTransientD1Error, withD1Retry, retryingBinding } from "@/lib/db/session-db";
import { ledgerForUser } from "@/lib/db/ledger";
import type { D1Database, D1PreparedStatement } from "@cloudflare/workers-types";

describe("isTransientD1Error", () => {
  it("matches the documented transient D1 infrastructure errors", () => {
    expect(isTransientD1Error(new Error("D1_ERROR: Network connection lost."))).toBe(true);
    expect(isTransientD1Error(new Error("storage caused object to be reset"))).toBe(true);
    // The longer prod variant of the DO-reset error (seen 2026-07-22) — the
    // old "storage caused…" pattern missed it because of the interposed
    // "operation exceeded timeout which" clause.
    expect(
      isTransientD1Error(
        new Error("D1_ERROR: D1 DB storage operation exceeded timeout which caused object to be reset."),
      ),
    ).toBe(true);
    expect(
      isTransientD1Error(new Error("reset because its code was updated")),
    ).toBe(true);
    expect(isTransientD1Error("Cannot resolve D1 database")).toBe(true);
    // Backpressure shedding — the request was rejected from the queue and never
    // executed, so it is safe to retry.
    expect(
      isTransientD1Error(
        new Error("D1_ERROR: D1 DB is overloaded. Requests queued for too long."),
      ),
    ).toBe(true);
  });

  it("does NOT retry deterministic SQL failures", () => {
    expect(isTransientD1Error(new Error("UNIQUE constraint failed: users.email"))).toBe(false);
    expect(isTransientD1Error(new Error("FOREIGN KEY constraint failed"))).toBe(false);
    expect(isTransientD1Error(new Error("no such column: foo"))).toBe(false);
    expect(isTransientD1Error(new Error("no such table: bar"))).toBe(false);
    expect(isTransientD1Error(new Error("near \"SELCT\": syntax error"))).toBe(false);
  });

  it("does not match unrelated or empty errors", () => {
    expect(isTransientD1Error(new Error("something else entirely"))).toBe(false);
    expect(isTransientD1Error(undefined)).toBe(false);
    expect(isTransientD1Error(null)).toBe(false);
  });
});

/**
 * Builds a fake D1 binding whose statement runner fails the first `failTimes`
 * calls with `error`, then succeeds. Tracks how many times the statement ran.
 */
function makeFlakyDb(opts: {
  failTimes: number;
  error: Error;
  result: unknown;
}): { db: D1Database; calls: () => number } {
  let calls = 0;
  const run = async () => {
    calls++;
    if (calls <= opts.failTimes) throw opts.error;
    return opts.result;
  };
  const stmt = {
    bind: () => stmt,
    run,
    first: run,
    all: run,
  };
  const session = { prepare: () => stmt, getBookmark: () => "bk-1" };
  const db = { withSession: () => session } as unknown as D1Database;
  return { db, calls: () => calls };
}

describe("createSession transient retry", () => {
  it("retries a transient 'Network connection lost' and then succeeds", async () => {
    const { db, calls } = makeFlakyDb({
      failTimes: 1,
      error: new Error("D1_ERROR: Network connection lost."),
      result: { results: [{ id: 1 }] },
    });
    const session = createSession(db, "first-primary");
    const rows = await session.all("SELECT 1 WHERE x = ?", [1]);
    expect(rows).toEqual([{ id: 1 }]);
    expect(calls()).toBe(2); // failed once, retried once
  });

  it("does NOT retry a constraint violation — fails on the first attempt", async () => {
    const { db, calls } = makeFlakyDb({
      failTimes: 1,
      error: new Error("UNIQUE constraint failed: x"),
      result: { results: [] },
    });
    const session = createSession(db);
    await expect(session.exec("INSERT INTO x WHERE :user_id_scope", [])).rejects.toThrow(
      /UNIQUE constraint/,
    );
    expect(calls()).toBe(1);
  });

  it("gives up after maxAttempts on a persistent transient error", async () => {
    const { db, calls } = makeFlakyDb({
      failTimes: 99,
      error: new Error("Network connection lost"),
      result: { results: [] },
    });
    const session = createSession(db);
    await expect(session.first("SELECT 1 WHERE x = ?", [1])).rejects.toThrow(
      /Network connection lost/,
    );
    expect(calls()).toBe(3); // maxAttempts
  });
});

// The exported wrapper — used by page-render hot paths that query the raw
// bindings without a session (e.g. /app/transactions), so a transient D1
// backend blip retries instead of failing the whole render.
describe("withD1Retry (exported)", () => {
  it("retries the generic 'internal error; reference' blip and then succeeds", async () => {
    let calls = 0;
    const result = await withD1Retry(async () => {
      calls++;
      if (calls === 1) throw new Error("D1_ERROR: internal error; reference = pervoj5rj4j5t23ci6v8htjg");
      return { results: [{ id: "t1" }] };
    });
    expect(result).toEqual({ results: [{ id: "t1" }] });
    expect(calls).toBe(2);
  });

  it("does NOT retry a deterministic SQL failure", async () => {
    let calls = 0;
    await expect(
      withD1Retry(async () => {
        calls++;
        throw new Error("no such column: foo");
      }),
    ).rejects.toThrow(/no such column/);
    expect(calls).toBe(1);
  });
});

/**
 * Fake raw D1 binding for retryingBinding(): statements fail the first
 * `failTimes` executions with `error` then succeed; batch() and withSession()
 * record what they were called with so pass-through can be asserted.
 */
function makeRawDb(opts: { failTimes?: number; error?: Error; result?: unknown } = {}) {
  let calls = 0;
  const preparedStmts: object[] = [];
  const batchArgs: unknown[][] = [];
  const sessionArgs: unknown[] = [];
  const run = async () => {
    calls++;
    if (opts.error && calls <= (opts.failTimes ?? 0)) throw opts.error;
    return opts.result ?? { results: [] };
  };
  const makeStmt = (): D1PreparedStatement => {
    const stmt = { bind: () => makeStmt(), run, first: run, all: run, raw: run } as unknown as D1PreparedStatement;
    preparedStmts.push(stmt);
    return stmt;
  };
  const db = {
    prepare: () => makeStmt(),
    batch: async (stmts: D1PreparedStatement[]) => { batchArgs.push(stmts); return []; },
    exec: async () => ({ count: 0, duration: 0 }),
    dump: async () => new ArrayBuffer(0),
    withSession: (b?: string) => { sessionArgs.push(b); return "raw-session" as never; },
  } as unknown as D1Database;
  return { db, calls: () => calls, preparedStmts, batchArgs, sessionArgs };
}

describe("retryingBinding", () => {
  it("retries a transient blip on prepare().bind().all() and succeeds", async () => {
    const { db, calls } = makeRawDb({
      failTimes: 1,
      error: new Error("D1_ERROR: internal error; reference = abc123"),
      result: { results: [{ id: "t1" }] },
    });
    const res = await retryingBinding(db).prepare("SELECT 1").bind(1).all();
    expect(res).toEqual({ results: [{ id: "t1" }] });
    expect(calls()).toBe(2);
  });

  it("does NOT retry deterministic failures on first()", async () => {
    const { db, calls } = makeRawDb({
      failTimes: 99,
      error: new Error("UNIQUE constraint failed: x"),
    });
    await expect(retryingBinding(db).prepare("INSERT …").bind(1).first()).rejects.toThrow(
      /UNIQUE constraint/,
    );
    expect(calls()).toBe(1);
  });

  it("batch() passes the UNDERLYING statements through, never wrapped ones", async () => {
    const { db, preparedStmts, batchArgs } = makeRawDb();
    const wrapped = retryingBinding(db);
    const s1 = wrapped.prepare("SELECT 1").bind(1);
    const s2 = wrapped.prepare("SELECT 2");
    await wrapped.batch([s1, s2]);
    expect(batchArgs).toHaveLength(1);
    // Every statement handed to the raw batch() must be one the raw db
    // created — the runtime rejects foreign (wrapper) objects, and a batch
    // must never gain retry behavior.
    for (const stmt of batchArgs[0] as object[]) {
      expect(preparedStmts).toContain(stmt);
    }
  });

  it("withSession() passes through to the raw binding (no double retry with createSession)", () => {
    const { db, sessionArgs } = makeRawDb();
    const session = retryingBinding(db).withSession("first-primary");
    expect(session).toBe("raw-session");
    expect(sessionArgs).toEqual(["first-primary"]);
  });

  it("is memoized per underlying binding", () => {
    const { db } = makeRawDb();
    expect(retryingBinding(db)).toBe(retryingBinding(db));
  });
});

describe("ledgerForUser seam", () => {
  it("returns the retry-wrapped binding, not the raw one", () => {
    const { db } = makeRawDb();
    const env = { DB_LEDGER: db };
    expect(ledgerForUser("user-1", env)).toBe(retryingBinding(db));
    expect(ledgerForUser("user-1", env)).not.toBe(db);
  });
});
