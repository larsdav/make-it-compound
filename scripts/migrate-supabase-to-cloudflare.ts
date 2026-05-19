#!/usr/bin/env tsx
/**
 * Supabase Postgres → Cloudflare D1 data migration.
 *
 * One-time runner that pulls every owned-data row from the live Supabase
 * project and emits SQLite INSERT files compatible with `wrangler d1
 * execute --file`. Idempotent at the row level via `INSERT OR REPLACE`.
 *
 * Usage:
 *   1. Put the app in maintenance mode (set KV `app:maintenance:active`).
 *   2. Set env vars (see REQUIRED_ENV below).
 *   3. Run: npx tsx scripts/migrate-supabase-to-cloudflare.ts
 *   4. The script writes /migrations-out/<dbname>-<table>.sql for each table.
 *   5. Apply them: for each file, npx wrangler d1 execute <dbname> --remote --file=…
 *   6. Verify row counts: the script prints expected counts at the end.
 *   7. Take the app out of maintenance mode.
 *
 * Postgres connection: uses the direct (non-pooler) connection string. The
 * pooler is incompatible with `pg_dump`-style sequential reads.
 *
 * Type conversions applied per-table in transforms[]:
 *   • UUID         → TEXT (already a string)
 *   • TIMESTAMPTZ  → ISO 8601 string in UTC
 *   • BOOLEAN      → 0 / 1
 *   • JSONB        → JSON.stringify (TEXT in SQLite)
 *   • TEXT[]       → JSON.stringify
 *
 * No "user" or "client" role survives — backfilled to "customer" already by
 * Supabase migration 0021.
 */

import { writeFileSync, mkdirSync, existsSync } from "node:fs";
import { join } from "node:path";
import { Client } from "pg";

const REQUIRED_ENV = ["SUPABASE_DB_URL"] as const;

interface TableSpec {
  /** Postgres table name. */
  pg: string;
  /** SQLite target DB. */
  db: "core" | "ledger" | "audit" | "sessions";
  /** SQLite table name (rename if different). */
  sqlite?: string;
  /**
   * Columns to copy in the order they should appear in the INSERT.
   * Each value: pg column name OR `{ pg, transform }` for type coercion.
   */
  columns: Array<string | { pg: string; transform: (v: unknown) => unknown }>;
  /** Optional batch size. Defaults to 500. */
  batchSize?: number;
}

const tt = {
  /** Boolean → 0/1 */
  bool: (v: unknown): number => (v === true || v === "t" || v === "true" || v === 1 ? 1 : 0),
  /** JSONB → TEXT */
  json: (v: unknown): string | null => (v == null ? null : JSON.stringify(v)),
  /** TIMESTAMPTZ → ISO 8601 */
  ts: (v: unknown): string | null => {
    if (v == null) return null;
    if (typeof v === "string") return new Date(v).toISOString();
    if (v instanceof Date) return v.toISOString();
    return String(v);
  },
  /** Array (TEXT[]) → JSON array string */
  arr: (v: unknown): string => (Array.isArray(v) ? JSON.stringify(v) : "[]"),
};

// ── Table specs ─────────────────────────────────────────────────────────────

const TABLES: TableSpec[] = [
  // ── compound-core ────────────────────────────────────────────────────────
  {
    pg: "profiles", db: "core",
    columns: [
      "id", "full_name", "role", "status",
      "household_size", "monthly_income_cents", "coaching_notes",
      "invited_by",
      { pg: "last_active_at", transform: tt.ts },
      "onboarding_step",
      { pg: "onboarding_completed_at", transform: tt.ts },
      { pg: "deletion_requested_at",   transform: tt.ts },
      { pg: "deletion_scheduled_at",   transform: tt.ts },
      "coach_connection_code",
      "unsubscribe_token",
      { pg: "notification_prefs", transform: tt.json },
      { pg: "created_at", transform: tt.ts },
      { pg: "updated_at", transform: tt.ts },
    ],
  },
  {
    pg: "invites", db: "core",
    columns: [
      "id", "email", "token", "invited_by",
      { pg: "expires_at",  transform: tt.ts },
      { pg: "redeemed_at", transform: tt.ts },
      "redeemed_by", "first_name", "last_name", "household_size",
      { pg: "created_at", transform: tt.ts },
    ],
  },
  {
    pg: "subscriptions", db: "core",
    columns: [
      "id", "user_id", "stripe_customer_id", "stripe_subscription_id",
      "plan", "status",
      { pg: "trial_ends_at",          transform: tt.ts },
      { pg: "current_period_ends_at", transform: tt.ts },
      { pg: "cancelled_at",           transform: tt.ts },
      { pg: "created_at",             transform: tt.ts },
      { pg: "updated_at",             transform: tt.ts },
    ],
  },
  {
    pg: "coach_profiles", db: "core",
    columns: [
      "id", "display_name", "bio",
      { pg: "specialties",        transform: tt.arr },
      "website", "connection_code", "application_status",
      { pg: "application_data",   transform: tt.json },
      { pg: "approved_at",        transform: tt.ts },
      "approved_by",
      { pg: "rejected_at",        transform: tt.ts },
      "rejection_reason",
      { pg: "is_accepting_clients", transform: tt.bool },
      "client_limit",
      { pg: "created_at", transform: tt.ts },
      { pg: "updated_at", transform: tt.ts },
    ],
  },
  {
    pg: "coach_subscriptions", db: "core",
    columns: [
      "id", "coach_id", "stripe_customer_id", "stripe_subscription_id",
      "plan", "status", "client_limit",
      { pg: "covers_client_subscriptions", transform: tt.bool },
      { pg: "trial_ends_at",          transform: tt.ts },
      { pg: "current_period_ends_at", transform: tt.ts },
      { pg: "cancelled_at",           transform: tt.ts },
      { pg: "created_at",             transform: tt.ts },
      { pg: "updated_at",             transform: tt.ts },
    ],
  },
  {
    pg: "coach_connections", db: "core",
    columns: [
      "id", "customer_id", "coach_id", "status",
      { pg: "invited_at",   transform: tt.ts },
      { pg: "accepted_at",  transform: tt.ts },
      { pg: "removed_at",   transform: tt.ts },
      { pg: "created_at",   transform: tt.ts },
      { pg: "updated_at",   transform: tt.ts },
    ],
  },
  {
    pg: "coach_access_log", db: "core",
    columns: [
      "id", "coach_id", "customer_id", "action",
      { pg: "metadata",   transform: tt.json },
      { pg: "created_at", transform: tt.ts },
    ],
  },
  {
    pg: "accounts", db: "core",
    columns: [
      "id", "user_id", "name", "mask", "type", "subtype",
      "institution_name", "institution_id",
      "current_balance_cents", "available_balance_cents",
      { pg: "is_manual", transform: tt.bool },
      "plaid_account_id", "plaid_item_id",
      { pg: "balance_updated_at", transform: tt.ts },
      { pg: "created_at",         transform: tt.ts },
      { pg: "updated_at",         transform: tt.ts },
    ],
  },
  {
    pg: "categories", db: "core",
    columns: [
      "id", "user_id", "name", "parent_id", "icon", "color",
      { pg: "is_income",   transform: tt.bool },
      { pg: "is_archived", transform: tt.bool },
      "sort_order",
      { pg: "created_at",  transform: tt.ts },
    ],
  },
  {
    pg: "budgets", db: "core",
    columns: [
      "id", "user_id", "category_id", "month", "amount_cents",
      { pg: "rollover", transform: tt.bool },
      "rollover_cents",
      { pg: "created_at", transform: tt.ts },
      { pg: "updated_at", transform: tt.ts },
    ],
  },
  {
    pg: "goals", db: "core",
    columns: [
      "id", "user_id", "account_id", "name", "type",
      "target_amount_cents", "current_amount_cents",
      "target_date", "status",
      { pg: "created_at", transform: tt.ts },
      { pg: "updated_at", transform: tt.ts },
    ],
  },
  {
    pg: "debts", db: "core",
    columns: [
      "id", "user_id", "account_id", "name", "type",
      "balance_cents", "original_balance_cents",
      "apr_basis_points", "min_payment_cents", "payoff_strategy",
      { pg: "created_at", transform: tt.ts },
      { pg: "updated_at", transform: tt.ts },
    ],
  },
  {
    pg: "category_rules", db: "core",
    columns: [
      "id", "user_id", "pattern", "match_type", "category_id",
      { pg: "created_at", transform: tt.ts },
    ],
  },
  {
    pg: "transaction_splits", db: "core",
    columns: [
      "id", "transaction_id", "user_id", "category_id",
      "amount_cents", "note",
      { pg: "created_at", transform: tt.ts },
    ],
  },
  {
    pg: "net_worth_snapshots", db: "core",
    columns: [
      "id", "user_id", "month", "net_worth_cents", "assets_cents", "debts_cents",
      { pg: "created_at", transform: tt.ts },
      { pg: "updated_at", transform: tt.ts },
    ],
  },
  {
    pg: "plaid_items", db: "core",
    columns: [
      "id", "user_id", "item_id", "access_token_encrypted",
      "institution_id", "institution_name", "cursor", "status",
      { pg: "last_synced_at",     transform: tt.ts },
      "last_error",
      { pg: "last_error_at",      transform: tt.ts },
      { pg: "requires_reauth_at", transform: tt.ts },
      { pg: "created_at", transform: tt.ts },
      { pg: "updated_at", transform: tt.ts },
    ],
  },
  {
    pg: "plaid_orphaned_items", db: "core",
    columns: [
      "id", "plaid_item_id", "user_id",
      { pg: "detected_at",  transform: tt.ts },
      "subscription_status",
      { pg: "resolved_at",  transform: tt.ts },
      "resolution",
    ],
  },
  {
    pg: "feature_flags", db: "core",
    columns: [
      "key",
      { pg: "enabled", transform: tt.bool },
      "description",
      { pg: "enabled_for_user_ids", transform: tt.arr },
      { pg: "created_at", transform: tt.ts },
      { pg: "updated_at", transform: tt.ts },
    ],
  },
  {
    pg: "notifications", db: "core",
    columns: [
      "id", "user_id", "type", "title", "body", "action_url",
      { pg: "metadata",     transform: tt.json },
      { pg: "read_at",      transform: tt.ts },
      { pg: "dismissed_at", transform: tt.ts },
      { pg: "created_at",   transform: tt.ts },
    ],
  },
  {
    pg: "data_exports", db: "core",
    columns: [
      "id", "user_id", "format", "status",
      { pg: "requested_at", transform: tt.ts },
      { pg: "started_at",   transform: tt.ts },
      { pg: "completed_at", transform: tt.ts },
      "attempts", "last_error",
      { pg: "row_counts", transform: tt.json },
      "recipient_email", "file_url", "file_size_bytes",
    ],
  },

  // ── compound-ledger ──────────────────────────────────────────────────────
  {
    pg: "transactions", db: "ledger",
    columns: [
      "id", "user_id", "account_id", "category_id",
      "date", "amount_cents", "merchant_name", "name",
      { pg: "pending",  transform: tt.bool },
      "notes", "plaid_transaction_id",
      { pg: "is_manual", transform: tt.bool },
      { pg: "created_at", transform: tt.ts },
      { pg: "updated_at", transform: tt.ts },
    ],
    batchSize: 1000,
  },

  // ── compound-audit ───────────────────────────────────────────────────────
  {
    pg: "audit_log", db: "audit",
    columns: [
      "id", "user_id", "action", "target_user_id",
      { pg: "metadata", transform: tt.json },
      "resource_type", "resource_id", "ip_address", "user_agent",
      { pg: "success",    transform: tt.bool },
      { pg: "created_at", transform: tt.ts },
    ],
    batchSize: 1000,
  },
  {
    pg: "webhook_events", db: "audit",
    columns: [
      "id", "source", "payload_hash", "webhook_type", "webhook_code", "item_id",
      { pg: "raw_payload", transform: tt.json },
      "signature_header", "status", "attempts",
      { pg: "last_attempt_at", transform: tt.ts },
      "last_error",
      { pg: "received_at",  transform: tt.ts },
      { pg: "processed_at", transform: tt.ts },
    ],
    batchSize: 500,
  },
  {
    pg: "email_events", db: "audit",
    columns: [
      "id", "resend_id", "event_type", "recipient", "subject",
      { pg: "payload",     transform: tt.json },
      { pg: "occurred_at", transform: tt.ts },
      { pg: "received_at", transform: tt.ts },
    ],
  },
  {
    pg: "email_send_counters", db: "audit",
    sqlite: "email_send_counters",
    columns: [
      "period_month", "count",
      { pg: "updated_at", transform: tt.ts },
    ],
  },
  {
    pg: "cost_alert_history", db: "audit",
    columns: [
      "id", "metric", "threshold", "observed", "period_month",
      { pg: "fired_at", transform: tt.ts },
    ],
  },

  // ── compound-sessions ─────────────────────────────────────────────────────
  {
    pg: "session_notes", db: "sessions",
    columns: [
      "id", "coach_id", "client_id", "note", "session_date",
      { pg: "created_at", transform: tt.ts },
      { pg: "updated_at", transform: tt.ts },
    ],
  },
  {
    pg: "client_invitations", db: "sessions",
    columns: [
      "id", "coach_id", "invited_email", "personal_message",
      "status", "token",
      { pg: "expires_at",  transform: tt.ts },
      { pg: "accepted_at", transform: tt.ts },
      "accepted_by_user_id",
      { pg: "created_at",  transform: tt.ts },
    ],
  },
];

// ── Runner ───────────────────────────────────────────────────────────────────

function escapeSqlValue(v: unknown): string {
  if (v == null) return "NULL";
  if (typeof v === "number") return Number.isFinite(v) ? String(v) : "NULL";
  if (typeof v === "boolean") return v ? "1" : "0";
  // String — escape single quotes by doubling them (SQLite standard).
  return `'${String(v).replace(/'/g, "''")}'`;
}

function colName(c: TableSpec["columns"][number]): string {
  return typeof c === "string" ? c : c.pg;
}

function applyTransform(c: TableSpec["columns"][number], v: unknown): unknown {
  return typeof c === "string" ? v : c.transform(v);
}

async function exportTable(client: Client, spec: TableSpec, outDir: string): Promise<number> {
  const sqlite = spec.sqlite ?? spec.pg;
  const cols = spec.columns.map(colName);
  const batchSize = spec.batchSize ?? 500;
  const filePath = join(outDir, `${spec.db}-${sqlite}.sql`);

  const head =
    `-- ${spec.pg} → ${spec.db}.${sqlite}\n` +
    `-- Generated ${new Date().toISOString()}\n` +
    `BEGIN TRANSACTION;\n`;
  const tail = `COMMIT;\n`;

  // Stream rows with a server-side cursor for tables that might be large.
  await client.query(`DECLARE migration_cursor CURSOR FOR SELECT ${cols.map((c) => `"${c}"`).join(", ")} FROM "${spec.pg}"`);
  let written = 0;
  let fileBody = head;

  // eslint-disable-next-line no-constant-condition
  while (true) {
    const { rows } = await client.query<Record<string, unknown>>(`FETCH ${batchSize} FROM migration_cursor`);
    if (rows.length === 0) break;

    const valuesList: string[] = [];
    for (const row of rows) {
      const vals = spec.columns.map((c) => {
        const raw = row[colName(c)];
        return escapeSqlValue(applyTransform(c, raw));
      });
      valuesList.push(`(${vals.join(", ")})`);
    }
    fileBody +=
      `INSERT OR REPLACE INTO ${sqlite} (${cols.join(", ")}) VALUES\n  ` +
      valuesList.join(",\n  ") +
      ";\n";

    written += rows.length;
  }
  await client.query("CLOSE migration_cursor");

  writeFileSync(filePath, fileBody + tail, "utf8");
  return written;
}

async function main() {
  for (const v of REQUIRED_ENV) {
    if (!process.env[v]) {
      console.error(`Missing required env var: ${v}`);
      process.exit(1);
    }
  }

  const outDir = join(process.cwd(), "migrations-out");
  if (!existsSync(outDir)) mkdirSync(outDir, { recursive: true });

  const client = new Client({ connectionString: process.env.SUPABASE_DB_URL });
  await client.connect();
  await client.query("BEGIN; SET TRANSACTION ISOLATION LEVEL REPEATABLE READ;");

  console.log(`Writing SQL files to ${outDir}`);
  const summary: Array<{ table: string; rows: number }> = [];

  for (const spec of TABLES) {
    try {
      const n = await exportTable(client, spec, outDir);
      console.log(`  ${spec.db}/${spec.sqlite ?? spec.pg}: ${n} rows`);
      summary.push({ table: `${spec.db}/${spec.sqlite ?? spec.pg}`, rows: n });
    } catch (err) {
      console.error(`  ${spec.db}/${spec.pg}: FAILED — ${err instanceof Error ? err.message : err}`);
    }
  }

  await client.query("COMMIT");
  await client.end();

  console.log("\nNext step — apply each file to its D1 database:");
  console.log("  for db in core ledger audit sessions; do");
  console.log("    for f in migrations-out/$db-*.sql; do");
  console.log("      npx wrangler d1 execute compound-$db --remote --file=\"$f\"");
  console.log("    done");
  console.log("  done\n");

  console.log("Expected row counts (verify after import):");
  for (const s of summary) console.log(`  ${s.table.padEnd(40)} ${s.rows}`);
}

main().catch((err) => {
  console.error("Migration failed:", err);
  process.exit(1);
});
