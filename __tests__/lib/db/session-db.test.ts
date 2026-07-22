import { createSession, isTransientD1Error } from "@/lib/db/session-db";
import type { D1Database } from "@cloudflare/workers-types";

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
