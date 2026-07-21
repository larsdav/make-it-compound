/**
 * Schema-vs-migrations drift guard (database finding #14).
 *
 * The six base schema files under src/db/schema/*.sql are the documented
 * "base schema" (specs/database-and-migrations.md "Implemented by") and the
 * recreate source in the DR runbook (docs/runbook.md — "recreate a lost DB
 * from src/db/schema/<db>.sql + <db> migrations"). They had silently drifted
 * behind src/db/migrations/*.sql: tables, columns, and indexes added by later
 * numbered migrations were never folded back into the base files, so a
 * mark-applied-without-running (`migrate:seed`) recreate would leave them
 * absent → runtime "no such column/table".
 *
 * This test locks the reconciliation in place. For each of the six logical D1
 * databases it builds TWO real in-memory SQLite databases:
 *
 *   A ("schema-only")     = exec the base schema file alone — what a
 *                           `migrate:seed` recreate produces.
 *   B ("schema+migrations") = exec the base schema file, THEN replay every
 *                           migration targeting that DB on top (tolerating
 *                           the same "already applied" errors the migration
 *                           runner harness does) — the authoritative current
 *                           state.
 *
 * The ADD-DIRECTION drift (a table/column/index present in B but missing from
 * A) is exactly the DR-breaking drift the finding is about, and must be EMPTY
 * (save the one documented, mechanically-forced exception below). If a future
 * migration adds a column/table/index and the author forgets to mirror it into
 * the base schema file, this test fails and names the exact missing object.
 *
 * We deliberately do NOT assert the reverse direction (an object present in the
 * base file but dropped by a later migration — e.g. compound-core's stale
 * `notifications`/`budget_reallocations` copies dropped by 0020/0021b, or
 * session_notes.session_summary_encrypted dropped by 0069). Those are benign
 * for recreate (the DROP replays cleanly / is DROP-IF-EXISTS) and some are
 * load-bearing day-zero baselines the migration-runner harness documents.
 *
 * ── The one allow-listed add-direction exception ────────────────────────────
 * accounts.home_value_* (migration 0106) is INTENTIONALLY not folded into
 * core.sql's accounts CREATE TABLE. Migration 0082 rebuilds accounts with
 * `INSERT INTO accounts_new SELECT * FROM accounts` into a 16-column table, so
 * a post-0106 (22-column) accounts snapshot in the base file would break
 * replaying 0082 (both the run-migrations DR path and the migrations-apply
 * harness — verified). The run-migrations recreate still yields the full
 * 22-column accounts (0082 rebuild → 0106 ALTER); only `migrate:seed` lacks
 * them. Remove this allow-list entry only once 0082's SELECT * is made
 * column-explicit. See the note in core.sql's accounts table.
 */
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { parseTarget, KNOWN_DBS, type KnownDb } from "../harness/migration-runner";

const REPO_ROOT = join(__dirname, "..", "..");
const SCHEMA_DIR = join(REPO_ROOT, "src", "db", "schema");
const MIGRATIONS_DIR = join(REPO_ROOT, "src", "db", "migrations");

// Logical DB → its base schema file. Mirrors the mapping in
// __tests__/harness/migration-runner.ts's BASELINE_TABLES.
const SCHEMA_FILE: Record<KnownDb, string> = {
  "compound-core": "core.sql",
  "compound-ledger": "ledger.sql",
  "compound-audit": "audit.sql",
  "compound-sessions": "sessions.sql",
  "compound-cache": "cache.sql",
  "compound-notifs": "notifs.sql",
};

// Same "effect already present in the base file" tolerances the migration
// runner uses (see its module doc). Anything else is a genuine failure.
const ALREADY_APPLIED_RE = /duplicate column name|table .* already exists|index .* already exists/i;

/** Strip `--` line comments then split on `;` — identical to the migration
 *  runner's splitStatements (verified: no migration `;` sits inside a string).
 *  Trigger-aware: `CREATE TRIGGER ... BEGIN stmt; stmt; END` must stay ONE
 *  statement (0133_fts_update_trigger_guard.sql is the first migration to
 *  contain a compound trigger body), so pieces accumulate until the body's
 *  closing END. */
function splitStatements(sql: string): string[] {
  const noComments = sql
    .split("\n")
    .map((line) => {
      const idx = line.indexOf("--");
      return idx === -1 ? line : line.slice(0, idx);
    })
    .join("\n");
  const out: string[] = [];
  let buf = "";
  for (const piece of noComments.split(";")) {
    buf = buf.length > 0 ? `${buf};${piece}` : piece;
    const inTriggerBody = /\bCREATE\s+(?:TEMP(?:ORARY)?\s+)?TRIGGER\b[\s\S]*\bBEGIN\b/i.test(buf);
    if (inTriggerBody && !/\bEND\s*$/i.test(buf)) continue;
    const stmt = buf.trim();
    if (stmt.length > 0) out.push(stmt);
    buf = "";
  }
  const tail = buf.trim();
  if (tail.length > 0) out.push(tail);
  return out;
}

function execSchemaFile(db: DatabaseSync, dbName: KnownDb): void {
  db.exec(readFileSync(join(SCHEMA_DIR, SCHEMA_FILE[dbName]), "utf8"));
}

/** Replay every migration targeting `dbName` on top of `db`, tolerating the
 *  same "already applied / already absent" cases the runner harness does. */
function replayMigrations(db: DatabaseSync, dbName: KnownDb): void {
  const files = readdirSync(MIGRATIONS_DIR).filter((f) => f.endsWith(".sql")).sort();
  for (const file of files) {
    const sql = readFileSync(join(MIGRATIONS_DIR, file), "utf8");
    if (parseTarget(sql) !== dbName) continue;
    for (const stmt of splitStatements(sql)) {
      try {
        db.exec(stmt);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        if (ALREADY_APPLIED_RE.test(msg)) continue;
        if (/^ALTER TABLE .* DROP COLUMN/i.test(stmt) && /no such column/i.test(msg)) continue;
        if (/^ALTER TABLE .* RENAME COLUMN/i.test(stmt) && /no such column/i.test(msg)) continue;
        // 0019_mobile_push_feature_flag inserts into an out-of-band-dropped
        // table; the runner harness treats it as a known orphan.
        if (/no such table/i.test(msg)) continue;
        throw new Error(`${file} [${dbName}] failed replaying:\n${stmt}\n\n${msg}`);
      }
    }
  }
}

function tableNames(db: DatabaseSync): string[] {
  return db
    .prepare(
      "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' AND name != 'schema_migrations' ORDER BY name",
    )
    .all()
    .map((r) => String((r as { name: string }).name));
}
function columnNames(db: DatabaseSync, table: string): string[] {
  return db.prepare(`PRAGMA table_info(${table})`).all().map((r) => String((r as { name: string }).name));
}
function indexNames(db: DatabaseSync, table: string): string[] {
  return db
    .prepare("SELECT name FROM sqlite_master WHERE type='index' AND tbl_name=? AND sql IS NOT NULL ORDER BY name")
    .all(table)
    .map((r) => String((r as { name: string }).name));
}

// Documented, mechanically-forced add-direction exceptions (see header).
const ALLOWED_DRIFT = new Set<string>([
  "compound-core:accounts:col:home_value_address_encrypted",
  "compound-core:accounts:col:home_value_provider",
  "compound-core:accounts:col:home_value_provider_ref",
  "compound-core:accounts:col:home_value_auto_sync",
  "compound-core:accounts:col:home_value_is_manual_override",
  "compound-core:accounts:col:home_value_last_synced_at",
  "compound-core:accounts:idx:idx_accounts_home_value_autosync",
  // accounts.tax_treatment (migration 0143) — same 0082 SELECT-* constraint
  // as the home_value_* columns above; see the note in 0143.
  "compound-core:accounts:col:tax_treatment",
  "compound-core:accounts:idx:idx_accounts_tax_treatment",
]);

/** Objects present after replaying migrations but missing from the base
 *  schema file — the DR-breaking drift, as `<db>:<table>:<kind>:<name>`. */
function computeDrift(dbName: KnownDb): string[] {
  const schemaDb = new DatabaseSync(":memory:");
  execSchemaFile(schemaDb, dbName);
  const fullDb = new DatabaseSync(":memory:");
  execSchemaFile(fullDb, dbName);
  replayMigrations(fullDb, dbName);

  const drift: string[] = [];
  const schemaTables = new Set(tableNames(schemaDb));
  for (const table of tableNames(fullDb)) {
    if (!schemaTables.has(table)) {
      drift.push(`${dbName}:${table}:table:${table}`);
      continue; // whole table missing — don't also list every column
    }
    const schemaCols = new Set(columnNames(schemaDb, table));
    for (const col of columnNames(fullDb, table)) {
      if (!schemaCols.has(col)) drift.push(`${dbName}:${table}:col:${col}`);
    }
    const schemaIdx = new Set(indexNames(schemaDb, table));
    for (const idx of indexNames(fullDb, table)) {
      if (!schemaIdx.has(idx)) drift.push(`${dbName}:${table}:idx:${idx}`);
    }
  }
  return drift;
}

describe("base schema files stay in lockstep with src/db/migrations (drift guard, finding #14)", () => {
  for (const dbName of KNOWN_DBS) {
    it(`${dbName}: every migration-added table/column/index is folded into the base schema file`, () => {
      const unexplained = computeDrift(dbName).filter((d) => !ALLOWED_DRIFT.has(d));
      // A non-empty list means a migration added an object that the base
      // schema file never got — the DR/bootstrap recreate would be missing it.
      expect(unexplained).toEqual([]);
    });
  }

  it("the documented accounts.home_value_* exception is still real (guards against a stale allow-list)", () => {
    // If 0082 is ever made column-explicit (or 0106's columns otherwise become
    // safe to fold in), this drift disappears and the allow-list should be
    // removed. This asserts the allow-list isn't silently masking a
    // now-reconciled object.
    const coreDrift = new Set(computeDrift("compound-core"));
    for (const allowed of ALLOWED_DRIFT) {
      expect(coreDrift.has(allowed)).toBe(true);
    }
  });
});
