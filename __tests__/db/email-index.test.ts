/**
 * email-index fix (production-readiness audit, triageIndex 40).
 *
 * resolveUserIdByEmail (app/api/webhooks/resend/route.ts) runs
 *   SELECT id FROM profiles WHERE LOWER(email) = ? LIMIT 1
 * on Resend contact.created / contact.updated webhooks. The only pre-existing
 * index was idx_profiles_email (migration 0073) — a PLAIN index on the raw
 * `email` column, which SQLite cannot use to satisfy a LOWER(email) predicate,
 * so every call was a full table scan (O(n) in the user base) despite a
 * doc-comment claiming an "O(1) indexed" lookup. Migration 0123 adds the
 * matching EXPRESSION index idx_profiles_email_lower ON profiles(LOWER(email)).
 *
 * These tests run the REAL migration set against a REAL in-memory SQLite engine
 * (the TEST-1 harness) and use EXPLAIN QUERY PLAN to assert the exact
 * production query is now index-backed — the class of index-usage regression a
 * canned-row D1 mock is structurally incapable of catching.
 */
import { DatabaseSync } from "node:sqlite";
import { applyAllMigrations } from "../harness/migration-runner";
import type { D1DatabaseLike } from "../harness/sqlite-d1-adapter";

// The exact query text from resolveUserIdByEmail — the query STRING is the
// contract under test, so it's copied verbatim rather than imported.
const LOOKUP_SQL = "SELECT id FROM profiles WHERE LOWER(email) = ? LIMIT 1";

// Applied once — pure in-memory DDL, immutable schema (mirrors migrations-apply).
const result = applyAllMigrations();
const core: D1DatabaseLike = result.dbs["compound-core"]!;

async function queryPlan(db: D1DatabaseLike, sql: string, ...binds: unknown[]): Promise<string> {
  const rows = await db.prepare("EXPLAIN QUERY PLAN " + sql).bind(...binds).all<{ detail: string }>();
  return rows.results.map((r) => r.detail).join(" | ");
}

describe("migration 0123 — profiles LOWER(email) expression index", () => {
  it("creates idx_profiles_email_lower as an expression index on LOWER(email)", async () => {
    const idx = await core
      .prepare(
        "SELECT sql FROM sqlite_master WHERE type='index' AND tbl_name='profiles' AND name='idx_profiles_email_lower'",
      )
      .first<{ sql: string }>();
    expect(idx).not.toBeNull();
    expect(idx!.sql).toMatch(/LOWER\s*\(\s*email\s*\)/i);
  });

  it("makes the resolveUserIdByEmail LOWER(email) = ? lookup index-backed (was a full scan)", async () => {
    const plan = await queryPlan(core, LOOKUP_SQL, "user@example.com");
    // The fix: the equality predicate now SEEKs via the expression index
    // instead of scanning every profiles row.
    expect(plan).toMatch(/USING INDEX idx_profiles_email_lower/i);
  });

  it("the raw-column idx_profiles_email (migration 0073) still exists — 0123 is additive", async () => {
    const idx = await core
      .prepare(
        "SELECT name FROM sqlite_master WHERE type='index' AND tbl_name='profiles' AND name='idx_profiles_email'",
      )
      .first<{ name: string }>();
    expect(idx?.name).toBe("idx_profiles_email");
  });
});

describe("contrast — a plain column index alone cannot serve LOWER(email) (why 0123 is load-bearing)", () => {
  // Demonstrates the pre-fix defect in isolation: a plain index on the raw
  // column — exactly what idx_profiles_email (migration 0073) is — leaves
  // LOWER(email) = ? a full table scan, while a raw `email = ?` lookup uses it.
  // This proves the expression index is necessary, not incidental.
  it("plain idx_profiles_email leaves LOWER(email) = ? a full SCAN, but serves email = ?", () => {
    const db = new DatabaseSync(":memory:");
    db.exec("CREATE TABLE profiles (id TEXT PRIMARY KEY, email TEXT);");
    db.exec("CREATE INDEX idx_profiles_email ON profiles(email);");

    const lowerPlan = db
      .prepare("EXPLAIN QUERY PLAN " + LOOKUP_SQL)
      .all("user@example.com")
      .map((r) => (r as { detail: string }).detail)
      .join(" | ");
    expect(lowerPlan).not.toMatch(/USING INDEX/i); // full scan — the bug

    const rawPlan = db
      .prepare("EXPLAIN QUERY PLAN SELECT id FROM profiles WHERE email = ? LIMIT 1")
      .all("user@example.com")
      .map((r) => (r as { detail: string }).detail)
      .join(" | ");
    expect(rawPlan).toMatch(/USING INDEX idx_profiles_email/i); // fine for the raw column

    db.close();
  });
});
