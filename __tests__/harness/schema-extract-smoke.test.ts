/**
 * Validates extractCreateTable against every one of the 19 real baseline
 * tables (tables ALTER'd by src/db/migrations/*.sql but never CREATE TABLE'd
 * there — they only exist in src/db/schema/*.sql) before the full migration
 * runner relies on it. A silent mis-extraction here (truncated CHECK, or
 * overshoot into the next statement) would produce a baseline schema subtly
 * different from the real one and invalidate every downstream assertion.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { extractCreateTable } from "./schema-extract";

const SCHEMA_DIR = join(__dirname, "..", "..", "src", "db", "schema");

function read(file: string): string {
  return readFileSync(join(SCHEMA_DIR, file), "utf8");
}

const core = read("core.sql");
const ledger = read("ledger.sql");
const audit = read("audit.sql");
const sessions = read("sessions.sql");
const cache = read("cache.sql");

// The 19 pre-existing baseline tables (ALTER-referenced by migrations,
// never CREATE TABLE'd by any migration file) mapped to their schema source.
const BASELINE_TABLES: Array<{ table: string; source: string }> = [
  { table: "profiles", source: core },
  { table: "coach_profiles", source: core },
  { table: "notification_preferences", source: core },
  { table: "goals", source: core },
  { table: "accounts", source: core },
  { table: "subscriptions", source: core },
  { table: "transactions", source: ledger },
  { table: "category_rules", source: core },
  { table: "coach_connections", source: core },
  { table: "coach_subscriptions", source: core },
  { table: "categories", source: core },
  { table: "debts", source: core },
  { table: "savings_goal_contributions", source: core },
  { table: "audit_log", source: audit },
  { table: "client_invitations", source: sessions },
  { table: "merchant_intelligence", source: cache },
  { table: "budgets", source: core },
  { table: "session_notes", source: sessions },
  { table: "webhook_events", source: audit },
];

describe("extractCreateTable — every baseline table", () => {
  for (const { table, source } of BASELINE_TABLES) {
    it(`extracts a syntactically valid, executable CREATE TABLE for ${table}`, () => {
      const ddl = extractCreateTable(source, table);
      expect(ddl.startsWith(`CREATE TABLE IF NOT EXISTS ${table} (`)).toBe(true);
      expect(ddl.trim().endsWith(");")).toBe(true);

      // The real test: it must actually execute standalone against a fresh
      // SQLite engine with nothing else defined.
      const db = new DatabaseSync(":memory:");
      expect(() => db.exec(ddl)).not.toThrow();
      const row = db
        .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name = ?")
        .get(table);
      expect(row).toBeTruthy();
      db.close();
    });
  }

  it("does not accidentally swallow the next CREATE INDEX statement", () => {
    // profiles is immediately followed by several CREATE INDEX statements in
    // core.sql — the extracted DDL must not include any of them.
    const ddl = extractCreateTable(core, "profiles");
    expect(ddl).not.toMatch(/CREATE INDEX/);
  });

  it("throws a clear error for a table that doesn't exist in the given source", () => {
    expect(() => extractCreateTable(core, "not_a_real_table")).toThrow(/no "CREATE TABLE/);
  });
});
