#!/usr/bin/env node
/**
 * Apply D1 migrations with idempotent tracking via schema_migrations table.
 *
 * Usage:
 *   node scripts/migrate.mjs              # apply pending to prod databases
 *   node scripts/migrate.mjs --env dev    # apply pending to dev databases
 *   node scripts/migrate.mjs --seed       # first-run: mark all files applied without re-running SQL
 *   node scripts/migrate.mjs --seed --env dev
 *   node scripts/migrate.mjs --dry-run    # show pending files, don't apply
 *   node scripts/migrate.mjs --status     # show applied/pending state for all files
 *
 * Each migration file must have a comment on one of its first 5 lines:
 *   -- Apply to: compound-<db>
 *
 * The script creates a schema_migrations table in each target DB (safe on repeat).
 * Files already recorded in schema_migrations are skipped. Apply order is
 * ascending by filename.
 *
 * Safety: if the tracking table can't be created or READ (transient D1 /
 * auth failure), the run ABORTS rather than assuming nothing is applied —
 * the latter would re-run every migration. Retry once connectivity is back.
 *
 * --seed is for brownfield databases that already have all migrations applied
 * but no tracking table yet. It creates schema_migrations and INSERTs every
 * known file without executing the SQL again.
 */

import { readdirSync, readFileSync, writeFileSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { randomBytes } from "node:crypto";

// ---------------------------------------------------------------------------
// CLI args
// ---------------------------------------------------------------------------

const args = process.argv.slice(2);

function argVal(name) {
  const idx = args.indexOf(name);
  if (idx !== -1) return args[idx + 1] ?? "";
  const prefix = `${name}=`;
  return args.find((a) => a.startsWith(prefix))?.slice(prefix.length) ?? null;
}

const ENV = argVal("--env") ?? "prod";
const DRY_RUN = args.includes("--dry-run");
const STATUS = args.includes("--status");
const SEED = args.includes("--seed");
const DEV = ENV === "dev";

// ---------------------------------------------------------------------------
// Known databases
// ---------------------------------------------------------------------------

const KNOWN_DBS = [
  "compound-core",
  "compound-ledger",
  "compound-audit",
  "compound-sessions",
  "compound-cache",
  "compound-notifs",
];

function dbName(base) {
  return DEV ? `${base}-dev` : base;
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function fail(msg) {
  console.error(`\n[migrate] ERROR: ${msg}`);
  process.exit(1);
}

// Invoke wrangler via `node wrangler.js` to avoid shell-quoting issues on Windows.
const WRANGLER_JS = join(
  process.cwd(),
  "node_modules",
  "wrangler",
  "bin",
  "wrangler.js",
);

function wranglerArgs(args) {
  return spawnSync("node", [WRANGLER_JS, ...args], {
    stdio: ["ignore", "pipe", "pipe"],
    shell: false,
  });
}

// When targeting dev we MUST pass `--env dev` so wrangler loads the env.dev
// config whose d1 bindings reference the `-dev` databases. Without it wrangler
// loads the top-level (prod) config; it still executes the dev DB by name, but
// the unmatched binding makes wrangler 4.101.0 EXIT 255 despite success — which
// the status checks below read as a connectivity failure and abort the run.
// Prod is the top-level config (no env.production block), so it needs no flag.
const ENV_FLAG = DEV ? ["--env", "dev"] : [];

/** Write SQL to a temp file, run wrangler d1 execute --file, delete temp file. */
function execSql(db, sql, { silent = false } = {}) {
  const tmp = join(tmpdir(), `migrate_${randomBytes(6).toString("hex")}.sql`);
  try {
    writeFileSync(tmp, sql, "utf8");
    const res = wranglerArgs(["d1", "execute", db, ...ENV_FLAG, "--remote", `--file=${tmp}`]);
    const stdout = res.stdout?.toString().trim() ?? "";
    const stderr = res.stderr?.toString().trim() ?? "";
    if (!silent && res.status !== 0) {
      const msg = (stderr || stdout).split("\n").slice(-5).join("\n    ");
      console.error(`    wrangler: ${msg}`);
    }
    return { ok: res.status === 0, stdout, stderr };
  } finally {
    try { unlinkSync(tmp); } catch {}
  }
}

/** Run a SELECT query via --command and return parsed JSON rows. */
function queryDb(db, sql) {
  const res = wranglerArgs([
    "d1", "execute", db, ...ENV_FLAG, "--remote", "--json", "--command", sql,
  ]);
  if (res.status !== 0) return null;
  try {
    const raw = res.stdout?.toString() ?? "";
    const jsonStart = raw.indexOf("[");
    if (jsonStart === -1) return null;
    const parsed = JSON.parse(raw.slice(jsonStart));
    return parsed?.[0]?.results ?? [];
  } catch {
    return null;
  }
}

function parseTarget(sql) {
  // Only scan first 5 lines for the comment
  const head = sql.split("\n").slice(0, 5).join("\n");
  const match = head.match(/--\s*Apply\s+to\s*:\s*(compound-[\w-]+)/i);
  return match ? match[1].toLowerCase() : null;
}

// ---------------------------------------------------------------------------
// schema_migrations bootstrap
// ---------------------------------------------------------------------------

function ensureMigrationsTable(db) {
  return execSql(db, `CREATE TABLE IF NOT EXISTS schema_migrations (
  filename TEXT PRIMARY KEY,
  applied_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);`, { silent: true }).ok;
}

function getApplied(db) {
  const rows = queryDb(db, "SELECT filename FROM schema_migrations ORDER BY filename;");
  if (rows === null) return null;
  return new Set(rows.map((r) => r.filename));
}

function recordApplied(db, filename) {
  return execSql(
    db,
    `INSERT OR IGNORE INTO schema_migrations (filename) VALUES ('${filename.replace(/'/g, "''")}');`,
    { silent: true },
  ).ok;
}

// ---------------------------------------------------------------------------
// Load and validate migration files
// ---------------------------------------------------------------------------

const MIGRATIONS_DIR = join(process.cwd(), "src", "db", "migrations");

const files = readdirSync(MIGRATIONS_DIR)
  .filter((f) => f.endsWith(".sql"))
  .sort();

// Guard against duplicate numeric prefixes (e.g. two 0018_*.sql). This script
// tracks by FULL filename so both apply correctly — but any disaster-recovery
// tooling that keys on the numeric prefix (and stops at the first match) would
// silently skip the second file. Warn loudly so a new collision is caught at
// authoring time rather than discovered during a recovery. Non-fatal: the
// existing historical collisions are already applied.
{
  const byPrefix = {};
  for (const f of files) {
    const prefix = (f.match(/^(\d+)/)?.[1]) ?? f;
    (byPrefix[prefix] ??= []).push(f);
  }
  const dupes = Object.entries(byPrefix).filter(([, fs]) => fs.length > 1);
  if (dupes.length > 0) {
    console.warn("[migrate] ⚠ duplicate numeric migration prefixes (this script is safe; prefix-keyed DR tooling is NOT):");
    for (const [prefix, fs] of dupes) console.warn(`  ⚠ ${prefix}: ${fs.join(", ")}`);
  }
}

const migrations = [];
const errors = [];

for (const file of files) {
  const sql = readFileSync(join(MIGRATIONS_DIR, file), "utf8");
  const rawTarget = parseTarget(sql);

  if (!rawTarget) {
    errors.push(`${file}: missing "-- Apply to: compound-<db>" comment in first 5 lines`);
    continue;
  }

  if (!KNOWN_DBS.includes(rawTarget)) {
    errors.push(`${file}: unknown target "${rawTarget}" (known: ${KNOWN_DBS.join(", ")})`);
    continue;
  }

  migrations.push({ file, target: rawTarget });
}

if (errors.length > 0) {
  console.error("[migrate] Files with missing or invalid targets:");
  errors.forEach((e) => console.error(`  ✗ ${e}`));
  process.exit(1);
}

// Group by target DB
const byDb = {};
for (const m of migrations) {
  (byDb[m.target] ??= []).push(m.file);
}

// ---------------------------------------------------------------------------
// Status mode
// ---------------------------------------------------------------------------

if (STATUS) {
  console.log(`\nMigration status (env: ${ENV})\n`);
  for (const [baseDb, dbFiles] of Object.entries(byDb)) {
    const db = dbName(baseDb);
    ensureMigrationsTable(db);
    const applied = getApplied(db);
    console.log(`── ${db}`);
    if (applied === null) {
      console.log("  (could not query — check wrangler auth)");
      continue;
    }
    for (const f of dbFiles) {
      console.log(`  ${applied.has(f) ? "✓" : "○"} ${f}`);
    }
    console.log();
  }
  process.exit(0);
}

// ---------------------------------------------------------------------------
// Seed mode — mark all files applied without executing SQL
// ---------------------------------------------------------------------------

if (SEED) {
  console.log(`\nSeeding schema_migrations (env: ${ENV}) — no SQL will be executed\n`);
  let seeded = 0;
  let alreadyThere = 0;

  for (const [baseDb, dbFiles] of Object.entries(byDb)) {
    const db = dbName(baseDb);
    console.log(`── ${db}`);
    ensureMigrationsTable(db);
    const applied = getApplied(db);

    for (const file of dbFiles) {
      if (applied?.has(file)) {
        console.log(`  (already recorded) ${file}`);
        alreadyThere++;
        continue;
      }
      process.stdout.write(`  ${file} … `);
      const ok = recordApplied(db, file);
      console.log(ok ? "recorded" : "FAILED");
      if (ok) seeded++; else process.exitCode = 1;
    }
    console.log();
  }

  console.log(`${seeded} seeded, ${alreadyThere} already recorded.`);
  process.exit(process.exitCode ?? 0);
}

// ---------------------------------------------------------------------------
// Apply mode
// ---------------------------------------------------------------------------

console.log(`\nApplying migrations (env: ${ENV}${DRY_RUN ? ", DRY RUN" : ""})\n`);

let applied = 0;
let skipped = 0;
let failed = 0;

for (const [baseDb, dbFiles] of Object.entries(byDb)) {
  const db = dbName(baseDb);
  console.log(`── ${db}`);

  if (!DRY_RUN && !ensureMigrationsTable(db)) {
    // Couldn't even create/confirm the tracking table — the DB is
    // unreachable. Abort rather than guess at its applied set.
    fail(`Could not ensure schema_migrations on ${db} — aborting (check wrangler auth / D1 connectivity).`);
  }

  // CRITICAL: a failed READ of schema_migrations returns null. Treating that
  // as "nothing applied" (the old `?? new Set()`) re-runs EVERY migration for
  // this DB — harmless for idempotent files, but catastrophic for any data
  // migration that isn't (double-applied UPDATE/INSERT). A transient D1 read
  // blip on 2026-06-05 did exactly this (20 re-applied, 30 errored on
  // duplicate-column). Abort on an unreadable tracking table; migrations are
  // idempotent overall, so retrying after the blip clears is safe.
  let alreadyApplied;
  if (DRY_RUN) {
    alreadyApplied = new Set();
  } else {
    alreadyApplied = getApplied(db);
    if (alreadyApplied === null) {
      fail(`Could not read schema_migrations from ${db} — aborting before any migration runs (would otherwise re-run all of them). Check wrangler auth / D1 connectivity and retry.`);
    }
  }

  for (const file of dbFiles) {
    if (alreadyApplied.has(file)) {
      console.log(`  (skip) ${file}`);
      skipped++;
      continue;
    }

    if (DRY_RUN) {
      console.log(`  [pending] ${file}`);
      applied++;
      continue;
    }

    process.stdout.write(`  ${file} … `);
    const res = execSql(db, readFileSync(join(MIGRATIONS_DIR, file), "utf8"));

    if (res.ok) {
      const recorded = recordApplied(db, file);
      console.log(recorded ? "✓" : "✓ (WARNING: could not record — will re-run next time)");
      applied++;
    } else {
      console.log("✗");
      failed++;
    }
  }

  console.log();
}

const label = DRY_RUN ? "pending" : "applied";
console.log(`${applied} ${label}, ${skipped} already applied, ${failed} failed.`);
if (failed > 0) process.exit(1);
