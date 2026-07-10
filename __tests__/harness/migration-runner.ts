/**
 * Real-SQL migration runner for tests (TEST-1,
 * docs/production-readiness-audit-2026-07-01.md).
 *
 * Reads every file in src/db/migrations/ (ascending filename order — same
 * order scripts/migrate.mjs applies them in), routes each to one of the six
 * logical D1 databases via its `-- Apply to: compound-<db>` comment (parsed
 * with the SAME regex as scripts/migrate.mjs's parseTarget, scanning only the
 * first 5 lines), and applies it to an in-memory node:sqlite-backed
 * D1DatabaseLike per DB (see ./sqlite-d1-adapter.ts).
 *
 * ── Why a baseline seed is required ─────────────────────────────────────────
 * src/db/migrations/*.sql is NOT a from-empty-database bootstrap — it's an
 * INCREMENTAL log starting from a pre-existing schema. Migration 0001
 * (`ALTER TABLE profiles ADD COLUMN household_id ...`) already assumes
 * `profiles` exists; `profiles` is never `CREATE TABLE`'d anywhere in
 * src/db/migrations/. This isn't a gap in the migration set — it's because
 * `profiles` (and 18 other tables) predate the migration-file convention:
 * they were created directly (the `core.sql` header even says "Source of
 * truth: supabase/types.ts"), and numbered migrations only started
 * afterward. Confirmed by an exhaustive grep across all 118 files for every
 * `CREATE TABLE` vs every `ALTER TABLE` target (see migrations-apply.test.ts
 * for the derivation and the full list).
 *
 * The fix: seed those 19 pre-existing tables' `CREATE TABLE` DDL out of
 * src/db/schema/*.sql (the repo's own "base schema" — see
 * specs/database-and-migrations.md "Implemented by") via extractCreateTable,
 * THEN replay every migrations/*.sql file on top, in order.
 *
 * ── Why some ALTERs must be tolerated, not failed ───────────────────────────
 * src/db/schema/*.sql is a human-maintained CURRENT-STATE mirror, not a
 * pristine "day zero" snapshot — it already bakes in many migrations' effects
 * (e.g. core.sql's `profiles` already has `household_id`, the column migration
 * 0001 adds). Migration 0017 spells out the exact same situation happening in
 * PROD ("each ALTER will fail with duplicate column name if already
 * present") — this harness hits the identical class of "already applied"
 * error, for the identical reason (the baseline got there first). So:
 * replaying a migration's `ALTER TABLE t ADD COLUMN x` against a baseline
 * that already has `x` throws SQLite's "duplicate column name" — this is
 * EXPECTED and is skipped-and-reported, not a real failure. Anything else
 * (no such table/column, a syntax error, a real constraint violation) is a
 * genuine problem and fails the run.
 *
 * One confirmed asymmetry in the other direction: src/db/schema/sessions.sql
 * still HAS `session_notes.session_summary_encrypted`, which migration 0069
 * DROPS — i.e. the baseline is also sometimes BEHIND a migration, not just
 * ahead. That drop replays cleanly (the column is genuinely there to drop),
 * which is exactly why per-statement (not per-file) tolerance is required:
 * a single file can contain both "already applied" and "not yet applied"
 * statements side by side, and only the runner running each statement
 * separately can tell them apart.
 *
 * The mirror case also happens: src/db/schema/ledger.sql's `transactions`
 * table does NOT have the `category` text column that migration 0027 (`ALTER
 * TABLE transactions DROP COLUMN category`) drops — the baseline snapshot's
 * own comment says so explicitly ("category text column dropped in migration
 * 0027"), i.e. the baseline is AHEAD of that migration for that column.
 * Replaying the DROP throws "no such column" for the same underlying reason
 * an ADD throws "duplicate column" — the effect is already present. This is
 * tolerated ONLY when the failing statement is itself a `DROP COLUMN` (never
 * a bare "no such column" anywhere else, e.g. a typo'd column in a CREATE
 * INDEX — that must keep failing loud).
 *
 * ── Known orphaned migration (reported, not silently dropped) ──────────────
 * Migration 0019_mobile_push_feature_flag.sql inserts into a `feature_flags`
 * table that no file anywhere (migrations/ or schema/) ever creates — it
 * predates BOTH tracking mechanisms and was dropped out-of-band. Confirmed
 * dead: migration 0088's own comment says "There is no feature_flags table —
 * the gates were KV keys," and grepping lib/, app/, src/workers/ turns up
 * zero remaining reads/writes. This is an explicit per-file allowlist (see
 * KNOWN_ORPHANED_STATEMENTS below) — NOT a generic "no such table" tolerance,
 * which would also hide a genuinely broken migration for a brand-new table.
 */

import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { createSqliteD1, type D1DatabaseLike } from "./sqlite-d1-adapter";
import { extractCreateTable } from "./schema-extract";

export const KNOWN_DBS = [
  "compound-core",
  "compound-ledger",
  "compound-audit",
  "compound-sessions",
  "compound-cache",
  "compound-notifs",
] as const;
export type KnownDb = (typeof KNOWN_DBS)[number];

const REPO_ROOT = join(__dirname, "..", "..");
const MIGRATIONS_DIR = join(REPO_ROOT, "src", "db", "migrations");
const SCHEMA_DIR = join(REPO_ROOT, "src", "db", "schema");

// ── Target-comment parsing — MUST mirror scripts/migrate.mjs's parseTarget
// exactly (same regex, same "first 5 lines" scan window) so this harness
// routes files identically to how a real deploy would. ───────────────────────
export function parseTarget(sql: string): KnownDb | null {
  const head = sql.split("\n").slice(0, 5).join("\n");
  const match = head.match(/--\s*Apply\s+to\s*:\s*(compound-[\w-]+)/i);
  if (!match) return null;
  const raw = match[1]!.toLowerCase();
  return (KNOWN_DBS as readonly string[]).includes(raw) ? (raw as KnownDb) : null;
}

/** Tables referenced by src/db/migrations/*.sql (ALTER TABLE, or an
 *  INSERT/SELECT rebuild pattern) but never `CREATE TABLE`'d there — they
 *  predate the migration-file convention (or, for `notifications`, predate
 *  compound-notifs's own existence as a DB) and only exist in
 *  src/db/schema/*.sql. Derived by an exhaustive cross-check of every ALTER
 *  TABLE / rebuild-pattern target against every CREATE TABLE target across
 *  all 118 files (see the module doc comment for the full derivation).
 *  Mapped to the logical DB + schema source file each lives in.
 *
 *  19 of these were found via ALTER TABLE. Two more were found via the
 *  `INSERT INTO x_new SELECT * FROM x` rebuild pattern (a table-rebuild
 *  migration reading FROM a table with no CREATE TABLE anywhere in
 *  migrations/ either): `notifications` (src/db/schema/notifs.sql's own
 *  header explains it — compound-notifs was split out of compound-core in a
 *  hand-run `wrangler d1 export` + backfill, "commit TBD (2026-05-26)", so
 *  the table exists live in compound-notifs with no migration file ever
 *  creating it there; migration 0020 only DROPs the old copy from
 *  compound-core, which DOES have a real CREATE TABLE in core.sql — that DB
 *  doesn't need seeding for this table) and `notification_log` (a plain
 *  compound-core table, CREATE TABLE only in core.sql — simply missed by
 *  the ALTER-only cross-check since 0112's reference is a rebuild `INSERT
 *  ... SELECT`, not a bare ALTER). Both confirmed by their respective
 *  rebuild migrations (0052/0055/0064/0077 for notifications; 0112 for
 *  notification_log) failing "no such table" before these entries were
 *  added — the same discovery method, applied exhaustively to every
 *  `INSERT INTO x_new SELECT ... FROM x` occurrence across all 118 files
 *  (only 3 exist: `accounts`, `notification_log`, `notifications` — the
 *  other `_new` rebuilds, budget_setup/coach_settings, create their own
 *  source table earlier in the SAME file, so need no seed). */
const BASELINE_TABLES: Array<{ table: string; db: KnownDb; schemaFile: string }> = [
  { table: "profiles", db: "compound-core", schemaFile: "core.sql" },
  { table: "coach_profiles", db: "compound-core", schemaFile: "core.sql" },
  { table: "notification_preferences", db: "compound-core", schemaFile: "core.sql" },
  { table: "notification_log", db: "compound-core", schemaFile: "core.sql" },
  { table: "goals", db: "compound-core", schemaFile: "core.sql" },
  { table: "accounts", db: "compound-core", schemaFile: "core.sql" },
  { table: "subscriptions", db: "compound-core", schemaFile: "core.sql" },
  { table: "category_rules", db: "compound-core", schemaFile: "core.sql" },
  { table: "coach_connections", db: "compound-core", schemaFile: "core.sql" },
  { table: "coach_subscriptions", db: "compound-core", schemaFile: "core.sql" },
  { table: "categories", db: "compound-core", schemaFile: "core.sql" },
  { table: "debts", db: "compound-core", schemaFile: "core.sql" },
  { table: "savings_goal_contributions", db: "compound-core", schemaFile: "core.sql" },
  { table: "budgets", db: "compound-core", schemaFile: "core.sql" },
  // coach_access_log/plaid_items are baseline tables (no migration ever
  // creates them); 0130's CREATE INDEX statements are the first migration
  // statements to reference them, so they must be seeded here.
  { table: "coach_access_log", db: "compound-core", schemaFile: "core.sql" },
  { table: "plaid_items", db: "compound-core", schemaFile: "core.sql" },
  { table: "transactions", db: "compound-ledger", schemaFile: "ledger.sql" },
  // transactions_fts + email_events are likewise baseline-only: 0133's
  // trigger rebuild and 0131's index are the first migration statements to
  // reference them.
  { table: "transactions_fts", db: "compound-ledger", schemaFile: "ledger.sql" },
  { table: "audit_log", db: "compound-audit", schemaFile: "audit.sql" },
  { table: "webhook_events", db: "compound-audit", schemaFile: "audit.sql" },
  { table: "email_events", db: "compound-audit", schemaFile: "audit.sql" },
  { table: "client_invitations", db: "compound-sessions", schemaFile: "sessions.sql" },
  { table: "session_notes", db: "compound-sessions", schemaFile: "sessions.sql" },
  { table: "merchant_intelligence", db: "compound-cache", schemaFile: "cache.sql" },
  { table: "notifications", db: "compound-notifs", schemaFile: "notifs.sql" },
];

// Error signatures that mean "this statement's effect is ALREADY present in
// the baseline seed" — safe to skip. Anything else propagates as a real
// failure. Matches SQLite's exact (stable) message text, confirmed against
// node:sqlite directly before relying on it here.
const ALREADY_APPLIED_RE = /duplicate column name|table .* already exists|index .* already exists/i;

// Known-orphaned migration statements: a table the migration writes to that
// has since been fully dropped from the schema OUT OF BAND (no tracked
// migration file removes it) and has zero application-code references left.
// Deliberately a narrow per-FILE allowlist (not a generic "no such table"
// tolerance) — swallowing "no such table" generically would also hide a
// genuinely broken migration for a brand-new feature. Each entry here was
// individually verified: grepped lib/, app/, src/workers/ for the table
// name (zero hits) and confirmed via a later migration's own comment that
// the table was intentionally retired.
//
// EMPTY since 2026-07-01: the one entry this set ever held —
// 0019_mobile_push_feature_flag.sql's `INSERT INTO feature_flags (...)`,
// a table dropped out of band (migration 0088's own comment: "There is no
// feature_flags table — the gates were KV keys") — was retired in place:
// the INSERT is commented out in the migration file itself (a deliberate
// no-op preserving filename history), so no orphaned statement remains.
// If a NEW entry is ever needed, re-verify per the recipe above first.
export const KNOWN_ORPHANED_STATEMENTS: ReadonlySet<string> = new Set([]);

// Known MIS-ROUTED migration files: the `-- Apply to:` header names one DB,
// but the statement body's real, live effect (per every other source of
// truth — the current src/db/schema/core.sql snapshot's own inline
// comments, AND the application code that queries this table) is on a
// DIFFERENT db. This is a genuine bug in the tracked migration file, not a
// harness artifact — reported distinctly from KNOWN_ORPHANED_STATEMENTS
// (different root cause: a wrong header, not a dropped table) so it stays
// visible rather than silently blending into either tolerance bucket.
//
//   0054_notification_prefs_channels.sql, 0056_notif_prefs_inapp_monthly_report.sql
//   — both header `-- Apply to: compound-notifs`, but ALTER `notification_preferences`,
//   which lives in compound-core: (a) src/db/schema/core.sql's live
//   `notification_preferences` CREATE TABLE carries the columns these two
//   files add, each annotated "Added by migration 0054" / "Added by
//   migration 0056" inline; (b) every real call site
//   (app/api/notifications/preferences/route.ts, lib/notification-prefs.ts's
//   own doc comment: "pass env.DB_CORE from getEnvAsync()") queries
//   `notification_preferences` against env.DB_CORE, never env.DB_NOTIFS.
//   Three LATER notification_preferences migrations (0076, 0101, 0110) all
//   correctly header `compound-core` — 0054/0056 are the outliers, most
//   likely copy-paste drift from an adjacent notifs-DB migration written in
//   the same window (0055/0052/0064/0077 in the same era genuinely do
//   target compound-notifs, for the unrelated `notifications` table). If
//   these two files were ever run for real via scripts/migrate.mjs, they'd
//   silently create an orphaned, never-read `notification_preferences` table
//   in compound-notifs while the real compound-core table never gets these
//   columns from THIS mechanism (they evidently got there some other way —
//   most likely a hand-run `wrangler d1 execute` against compound-core
//   directly, the same out-of-band pattern migration 0017 documents). A
//   real-SQL harness is exactly what should catch class of bug (TEST-1) —
//   see migrations-apply.test.ts's dedicated assertion, which fails loudly
//   if this list is ever silently expanded/shrunk without a matching test
//   update, so a future header fix doesn't just quietly go green.
// EMPTY since 2026-07-01: the two entries this set ever held —
// 0054_notification_prefs_channels.sql + 0056_notif_prefs_inapp_monthly_report.sql,
// whose headers said `compound-notifs` while their ALTERs belong to
// compound-core — were FIXED: headers corrected to `-- Apply to:
// compound-core`, and both filenames were backfilled into core's
// schema_migrations on prod AND dev (verified via PRAGMA that every column
// already exists there) so the next `npm run migrate` skips them instead of
// re-running the ALTERs into a duplicate-column error. Their 8 statements
// now route to compound-core, where the baseline snapshot already carries
// the columns — they surface as ordinary already-applied skips.
export const KNOWN_MISROUTED_FILES: ReadonlySet<string> = new Set([]);

export interface SkippedStatement {
  file: string;
  db: KnownDb;
  statement: string;
  reason: string;
}

export interface MigrationRunResult {
  /** One D1DatabaseLike per logical DB, fully migrated. */
  dbs: Record<KnownDb, D1DatabaseLike>;
  /** Statements skipped because the baseline seed already had their effect
   *  (see module doc — this is real, expected signal, not a bug in the
   *  harness). Report these; don't silently swallow them. */
  skipped: SkippedStatement[];
  /** Every migration file that was applied, in the order it ran. */
  appliedFiles: string[];
}

/** Split a migration file's SQL into individual statements: strip `--` line
 *  comments, then split on `;` (verified exhaustively — zero migration files
 *  contain a `;` inside a string literal, see migrations-apply.test.ts). */
function splitStatements(sql: string): string[] {
  const noComments = sql
    .split("\n")
    .map((line) => {
      const idx = line.indexOf("--");
      return idx === -1 ? line : line.slice(0, idx);
    })
    .join("\n");
  // Trigger-aware: `CREATE TRIGGER ... BEGIN stmt; stmt; END` must stay ONE
  // statement (0133_fts_update_trigger_guard.sql is the first migration to
  // contain a compound trigger body), so pieces accumulate until the body's
  // closing END.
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

/** Apply every file in src/db/migrations/ (ascending filename order) to a
 *  fresh set of six in-memory D1-shaped SQLite databases, seeded first with
 *  the ~19 pre-existing baseline tables each requires. */
export function applyAllMigrations(): MigrationRunResult {
  const dbs = Object.fromEntries(
    KNOWN_DBS.map((name) => [name, createSqliteD1()]),
  ) as Record<KnownDb, D1DatabaseLike>;

  // ── Seed baseline tables per DB ───────────────────────────────────────────
  const schemaSourceCache = new Map<string, string>();
  const readSchema = (file: string): string => {
    let cached = schemaSourceCache.get(file);
    if (!cached) {
      cached = readFileSync(join(SCHEMA_DIR, file), "utf8");
      schemaSourceCache.set(file, cached);
    }
    return cached;
  };
  for (const { table, db, schemaFile } of BASELINE_TABLES) {
    const ddl = extractCreateTable(readSchema(schemaFile), table);
    dbs[db].__execRaw(ddl);
  }

  // ── Load + route migration files ──────────────────────────────────────────
  const files = readdirSync(MIGRATIONS_DIR)
    .filter((f) => f.endsWith(".sql"))
    .sort();

  const skipped: SkippedStatement[] = [];
  const appliedFiles: string[] = [];

  for (const file of files) {
    const sql = readFileSync(join(MIGRATIONS_DIR, file), "utf8");
    const target = parseTarget(sql);
    if (!target) {
      throw new Error(
        `${file}: missing or unrecognized "-- Apply to: compound-<db>" comment in first 5 lines`,
      );
    }
    const db = dbs[target];
    const statements = splitStatements(sql);
    for (const stmt of statements) {
      try {
        db.__execRaw(stmt);
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        if (ALREADY_APPLIED_RE.test(message)) {
          skipped.push({ file, db: target, statement: stmt, reason: message });
          continue;
        }
        // Mirror of the ADD-COLUMN "duplicate column" tolerance above: a
        // DROP COLUMN failing with "no such column" means the baseline
        // seed's snapshot is AHEAD of this migration for that one column
        // (confirmed case: src/db/schema/ledger.sql's `transactions` never
        // had `category` — its own comment says "dropped in migration
        // 0027"). Scoped strictly to DROP COLUMN statements so an unrelated
        // "no such column" (e.g. a typo'd column in a CREATE INDEX) still
        // fails loud.
        if (/^ALTER TABLE .* DROP COLUMN/i.test(stmt) && /no such column/i.test(message)) {
          skipped.push({ file, db: target, statement: stmt, reason: `COLUMN ALREADY ABSENT: ${message}` });
          continue;
        }
        // Same idea, for RENAME COLUMN: the source name is already gone
        // because the baseline seed's snapshot reflects the POST-rename
        // state (confirmed case: 0104_billing_ref_columns_rename.sql renames
        // the old Stripe-era `stripe_customer_id` → `billing_customer_ref`;
        // core.sql's live `subscriptions`/`coach_subscriptions` already only
        // have `billing_customer_ref` — Stripe was fully removed 2026-06-16).
        // Scoped strictly to RENAME COLUMN so an unrelated "no such column"
        // still fails loud. (The mirror case — target name already exists —
        // throws SQLite's "duplicate column name", already covered by
        // ALREADY_APPLIED_RE above; confirmed via node:sqlite directly.)
        if (/^ALTER TABLE .* RENAME COLUMN/i.test(stmt) && /no such column/i.test(message)) {
          skipped.push({ file, db: target, statement: stmt, reason: `RENAME SOURCE ALREADY GONE: ${message}` });
          continue;
        }
        if (KNOWN_ORPHANED_STATEMENTS.has(file) && /no such table/i.test(message)) {
          skipped.push({ file, db: target, statement: stmt, reason: `KNOWN ORPHANED: ${message}` });
          continue;
        }
        if (KNOWN_MISROUTED_FILES.has(file) && /no such table/i.test(message)) {
          skipped.push({ file, db: target, statement: stmt, reason: `KNOWN MIS-ROUTED HEADER: ${message}` });
          continue;
        }
        throw new Error(
          `${file} [${target}] failed on statement:\n${stmt}\n\n${message}`,
        );
      }
    }
    appliedFiles.push(file);
  }

  return { dbs, skipped, appliedFiles };
}
