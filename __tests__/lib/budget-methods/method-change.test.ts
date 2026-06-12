/**
 * Archive/restore contract tests for lib/budget-methods/method-change.ts —
 * Sprint 5's customer-initiated method change:
 *   • a change ARCHIVES the active setup (never deletes), appends history,
 *     and creates a fresh incomplete row;
 *   • restorable = completed + archived_reason 'method_change' only
 *     (coach resets and abandoned attempts are never client-restorable);
 *   • restore un-archives the target, abandons the incomplete attempt, and
 *     stamps the gap-review marker.
 *
 * Runs against an in-memory fake that pattern-matches the module's SQL.
 */

import {
  changeBudgetMethod,
  findRestorableSetup,
  parseGapReview,
  restoreArchivedSetup,
} from "@/lib/budget-methods/method-change";
import type { D1Queryable } from "@/lib/db/server-session";

const USER = "00000000-0000-0000-0000-000000000001";

interface SetupRow {
  id: string;
  user_id: string;
  budget_method: string;
  monthly_income_cents: number | null;
  method_data: string;
  completed_at: string | null;
  archived_at: string | null;
  archived_reason: string | null;
}

interface HistoryRow {
  id: string;
  user_id: string;
  from_method: string | null;
  to_method: string;
  changed_by: string;
  budget_setup_id: string | null;
}

interface FakeDb {
  db: D1Queryable;
  setups: SetupRow[];
  history: HistoryRow[];
}

/** In-memory budget_setup + budget_method_history simulating exactly the
 *  statements method-change.ts issues. */
function fakeDb(initial: Partial<SetupRow>[] = []): FakeDb {
  const setups: SetupRow[] = initial.map((s, i) => ({
    id: s.id ?? `setup-${i}`,
    user_id: s.user_id ?? USER,
    budget_method: s.budget_method ?? "plan_ahead",
    monthly_income_cents: s.monthly_income_cents ?? null,
    method_data: s.method_data ?? "{}",
    completed_at: s.completed_at ?? null,
    archived_at: s.archived_at ?? null,
    archived_reason: s.archived_reason ?? null,
  }));
  const history: HistoryRow[] = [];

  function exec(sql: string, binds: unknown[]): unknown {
    if (sql.includes("INSERT INTO budget_method_history")) {
      const [id, user_id, from_method, to_method, changed_by, budget_setup_id] = binds as [
        string, string, string | null, string, string, string | null,
      ];
      history.push({ id, user_id, from_method, to_method, changed_by, budget_setup_id });
      return null;
    }
    if (sql.includes("INSERT INTO budget_setup")) {
      const [id, user_id, budget_method] = binds as [string, string, string];
      setups.push({
        id, user_id, budget_method,
        monthly_income_cents: null, method_data: "{}",
        completed_at: null, archived_at: null, archived_reason: null,
      });
      return null;
    }
    if (sql.includes("UPDATE budget_setup") && sql.includes("archived_reason = ?")) {
      // archive-with-reason (change flow)
      const [reason, id, user_id] = binds as [string, string, string];
      const row = setups.find((s) => s.id === id && s.user_id === user_id);
      if (row) { row.archived_at = new Date().toISOString(); row.archived_reason = reason; }
      return null;
    }
    if (sql.includes("UPDATE budget_setup") && sql.includes("archived_reason = 'abandoned'")) {
      const [id, user_id] = binds as [string, string];
      const row = setups.find((s) => s.id === id && s.user_id === user_id);
      if (row) { row.archived_at = new Date().toISOString(); row.archived_reason = "abandoned"; }
      return null;
    }
    if (sql.includes("UPDATE budget_setup") && sql.includes("archived_at = NULL")) {
      const [method_data, id, user_id] = binds as [string, string, string];
      const row = setups.find((s) => s.id === id && s.user_id === user_id);
      if (row) { row.archived_at = null; row.archived_reason = null; row.method_data = method_data; }
      return null;
    }
    if (sql.includes("FROM budget_setup") && sql.includes("archived_at IS NULL")) {
      const [user_id] = binds as [string];
      return setups.find((s) => s.user_id === user_id && s.archived_at === null) ?? null;
    }
    if (sql.includes("FROM budget_setup") && sql.includes("archived_reason = 'method_change'")) {
      const [user_id, method] = binds as [string, string];
      const matches = setups
        .filter((s) =>
          s.user_id === user_id && s.budget_method === method &&
          s.archived_at !== null && s.archived_reason === "method_change" &&
          s.completed_at !== null)
        .sort((a, b) => (a.archived_at! < b.archived_at! ? 1 : -1));
      return matches[0] ?? null;
    }
    if (sql.includes("FROM budget_setup") && sql.includes("archived_at IS NOT NULL")) {
      const [id, user_id] = binds as [string, string];
      return setups.find((s) => s.id === id && s.user_id === user_id && s.archived_at !== null) ?? null;
    }
    throw new Error(`fakeDb: unhandled SQL: ${sql}`);
  }

  const db = {
    prepare(sql: string) {
      return {
        bind(...binds: unknown[]) {
          return {
            async first() { return exec(sql, binds); },
            async run()   { exec(sql, binds); return { success: true }; },
            async all()   { return { results: [] }; },
          };
        },
      };
    },
    async batch(stmts: Array<{ run(): Promise<unknown> }>) {
      const out = [];
      for (const s of stmts) out.push(await s.run());
      return out;
    },
  };
  return { db: db as unknown as D1Queryable, setups, history };
}

describe("changeBudgetMethod", () => {
  it("archives the active setup, appends history, and creates a fresh row", async () => {
    const { db, setups, history } = fakeDb([
      { id: "old", budget_method: "plan_ahead", completed_at: "2026-05-01T00:00:00Z" },
    ]);
    const result = await changeBudgetMethod(db, USER, "zero_based", "user");

    expect(result.archivedSetupId).toBe("old");
    expect(result.fromMethod).toBe("plan_ahead");
    expect(result.hasPriorSetupForNewMethod).toBe(false);

    const old = setups.find((s) => s.id === "old")!;
    expect(old.archived_at).not.toBeNull();
    expect(old.archived_reason).toBe("method_change");
    expect(old.completed_at).toBe("2026-05-01T00:00:00Z"); // untouched

    const fresh = setups.find((s) => s.id === result.newSetupId)!;
    expect(fresh.budget_method).toBe("zero_based");
    expect(fresh.completed_at).toBeNull();
    expect(fresh.archived_at).toBeNull();

    expect(history).toEqual([
      expect.objectContaining({
        from_method: "plan_ahead", to_method: "zero_based",
        changed_by: "user", budget_setup_id: "old",
      }),
    ]);
  });

  it("brand-new user (no setup row): no archive, just the new row + history", async () => {
    const { db, setups, history } = fakeDb([]);
    const result = await changeBudgetMethod(db, USER, "fifty_thirty_twenty", "user");
    expect(result.archivedSetupId).toBeNull();
    expect(setups).toHaveLength(1);
    expect(history[0]).toMatchObject({ from_method: null, budget_setup_id: null });
  });

  it("A → B → A offers a restore of the completed A setup", async () => {
    const { db } = fakeDb([
      { id: "a", budget_method: "plan_ahead", completed_at: "2026-05-01T00:00:00Z" },
    ]);
    await changeBudgetMethod(db, USER, "zero_based", "user");
    const back = await changeBudgetMethod(db, USER, "plan_ahead", "user");
    expect(back.hasPriorSetupForNewMethod).toBe(true);
  });

  it("an INCOMPLETE archived setup never qualifies for the restore offer", async () => {
    const { db } = fakeDb([
      { id: "a", budget_method: "plan_ahead", completed_at: null }, // mid-onboarding
    ]);
    await changeBudgetMethod(db, USER, "zero_based", "user");
    const back = await changeBudgetMethod(db, USER, "plan_ahead", "user");
    expect(back.hasPriorSetupForNewMethod).toBe(false);
  });

  it("coach forceReset archives with reason 'coach_reset' and changed_by 'coach'", async () => {
    const { db, setups, history } = fakeDb([
      { id: "old", budget_method: "plan_ahead", completed_at: "2026-05-01T00:00:00Z" },
    ]);
    await changeBudgetMethod(db, USER, "custom", "coach", "coach_reset");
    expect(setups.find((s) => s.id === "old")!.archived_reason).toBe("coach_reset");
    expect(history[0]).toMatchObject({ changed_by: "coach" });
  });
});

describe("findRestorableSetup", () => {
  it("returns the MOST RECENTLY archived matching setup", async () => {
    const { db } = fakeDb([
      { id: "older", budget_method: "plan_ahead", completed_at: "2026-01-01T00:00:00Z", archived_at: "2026-02-01T00:00:00Z", archived_reason: "method_change" },
      { id: "newer", budget_method: "plan_ahead", completed_at: "2026-03-01T00:00:00Z", archived_at: "2026-04-01T00:00:00Z", archived_reason: "method_change" },
    ]);
    const found = await findRestorableSetup(db, USER, "plan_ahead");
    expect(found?.id).toBe("newer");
  });

  it("ignores coach_reset archives", async () => {
    const { db } = fakeDb([
      { id: "reset", budget_method: "plan_ahead", completed_at: "2026-01-01T00:00:00Z", archived_at: "2026-02-01T00:00:00Z", archived_reason: "coach_reset" },
    ]);
    expect(await findRestorableSetup(db, USER, "plan_ahead")).toBeNull();
  });

  it("excludes setups archived more than 12 months ago (Gap 7 expiry)", async () => {
    const old = new Date(Date.now() - 400 * 86_400_000).toISOString();
    const { db } = fakeDb([
      { id: "ancient", budget_method: "plan_ahead", completed_at: "2024-01-01T00:00:00Z", archived_at: old, archived_reason: "method_change" },
    ]);
    expect(await findRestorableSetup(db, USER, "plan_ahead")).toBeNull();
  });

  it("still returns a setup archived just inside 12 months", async () => {
    const recent = new Date(Date.now() - 300 * 86_400_000).toISOString();
    const { db } = fakeDb([
      { id: "fine", budget_method: "plan_ahead", completed_at: "2025-09-01T00:00:00Z", archived_at: recent, archived_reason: "method_change" },
    ]);
    expect((await findRestorableSetup(db, USER, "plan_ahead"))?.id).toBe("fine");
  });
});

describe("restoreArchivedSetup", () => {
  function restoreScenario() {
    return fakeDb([
      {
        id: "prior", budget_method: "plan_ahead",
        method_data: JSON.stringify({ daytoday_budget_cents: 50_000 }),
        completed_at: "2026-05-01T00:00:00Z",
        archived_at: "2026-06-01T00:00:00Z", archived_reason: "method_change",
      },
      { id: "attempt", budget_method: "plan_ahead", completed_at: null },
    ]);
  }

  it("un-archives the target, abandons the attempt, stamps the gap marker", async () => {
    const { db, setups, history } = restoreScenario();
    const result = await restoreArchivedSetup(db, USER, "prior");
    if (!result.ok) throw new Error(`expected ok, got ${result.error}`);
    expect(result.budgetMethod).toBe("plan_ahead");
    expect(result.gapStart).toBe("2026-06-01");

    const prior = setups.find((s) => s.id === "prior")!;
    expect(prior.archived_at).toBeNull();
    expect(prior.archived_reason).toBeNull();
    // Gap marker stamped WITHOUT disturbing the method's own fields.
    const gap = parseGapReview(prior.method_data);
    expect(gap).toEqual({ gap_review_from: "2026-06-01", gap_review_to: result.gapEnd });
    expect(JSON.parse(prior.method_data)).toMatchObject({ daytoday_budget_cents: 50_000 });

    const attempt = setups.find((s) => s.id === "attempt")!;
    expect(attempt.archived_at).not.toBeNull();
    expect(attempt.archived_reason).toBe("abandoned");

    // Restore history row: from_method NULL, pointing at the abandoned row.
    expect(history).toEqual([
      expect.objectContaining({ from_method: null, to_method: "plan_ahead", budget_setup_id: "attempt" }),
    ]);
  });

  it("rejects a coach_reset archive with not_restorable", async () => {
    const { db } = fakeDb([
      { id: "reset", budget_method: "plan_ahead", completed_at: "2026-05-01T00:00:00Z", archived_at: "2026-06-01T00:00:00Z", archived_reason: "coach_reset" },
      { id: "attempt", budget_method: "plan_ahead", completed_at: null },
    ]);
    expect(await restoreArchivedSetup(db, USER, "reset")).toEqual({ ok: false, error: "not_restorable" });
  });

  it("rejects a method mismatch with the active setup", async () => {
    const { db } = fakeDb([
      { id: "prior", budget_method: "zero_based", completed_at: "2026-05-01T00:00:00Z", archived_at: "2026-06-01T00:00:00Z", archived_reason: "method_change" },
      { id: "attempt", budget_method: "plan_ahead", completed_at: null },
    ]);
    expect(await restoreArchivedSetup(db, USER, "prior")).toEqual({ ok: false, error: "method_mismatch" });
  });

  it("rejects when the new setup is already complete", async () => {
    const { db } = fakeDb([
      { id: "prior", budget_method: "plan_ahead", completed_at: "2026-05-01T00:00:00Z", archived_at: "2026-06-01T00:00:00Z", archived_reason: "method_change" },
      { id: "attempt", budget_method: "plan_ahead", completed_at: "2026-06-10T00:00:00Z" },
    ]);
    expect(await restoreArchivedSetup(db, USER, "prior")).toEqual({ ok: false, error: "already_complete" });
  });

  it("rejects an unknown id with not_found", async () => {
    const { db } = restoreScenario();
    expect(await restoreArchivedSetup(db, USER, "nope")).toEqual({ ok: false, error: "not_found" });
  });

  it("rejects a setup archived more than 12 months ago with expired (Gap 7)", async () => {
    const old = new Date(Date.now() - 400 * 86_400_000).toISOString();
    const { db } = fakeDb([
      { id: "ancient", budget_method: "plan_ahead", completed_at: "2024-01-01T00:00:00Z", archived_at: old, archived_reason: "method_change" },
      { id: "attempt", budget_method: "plan_ahead", completed_at: null },
    ]);
    expect(await restoreArchivedSetup(db, USER, "ancient")).toEqual({ ok: false, error: "expired" });
  });
});

describe("parseGapReview", () => {
  it("returns null for missing/partial/corrupt JSON", () => {
    expect(parseGapReview(null)).toBeNull();
    expect(parseGapReview("{}")).toBeNull();
    expect(parseGapReview('{"gap_review_from":"2026-06-01"}')).toBeNull();
    expect(parseGapReview("not json")).toBeNull();
  });
});
