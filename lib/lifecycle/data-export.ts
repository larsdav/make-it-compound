/**
 * Data-export pipeline â€” D1 edition.
 *
 * Pulls every owned row across compound-core + compound-ledger and emits
 * JSON or a single-document CSV. The `claim_next_data_export` SQL function
 * we used to call on Postgres becomes a small inlined CAS in SQLite â€”
 * `processNextExport` claims jobs in TS rather than via RPC.
 */

import { getEnvAsync } from "@/lib/cf-context";
import { sendDataExportEmail } from "@/lib/email";
import { auditAction } from "@/lib/audit";
import type { DataExport, DataExportFormat } from "@/lib/types/db";

export const MAX_EXPORT_ATTEMPTS = 3;

interface TableSpec {
  /** Table name in D1. */
  table: string;
  /** Which D1 the table lives in. */
  db: "core" | "ledger";
  /** Column subset to pull. */
  columns: string;
  /** Filter mode â€” "id_eq" for the profile row, "user_id_eq" for the rest. */
  filter: "id_eq" | "user_id_eq";
  /** Display label in the export. */
  label: string;
}

const TABLES: TableSpec[] = [
  { table: "profiles",            db: "core",   label: "profile",             filter: "id_eq",
    columns: "id, full_name, household_size, monthly_income_cents, last_active_at, onboarding_completed_at, created_at" },
  { table: "accounts",            db: "core",   label: "accounts",            filter: "user_id_eq",
    columns: "id, name, mask, type, subtype, institution_name, current_balance_cents, available_balance_cents, is_manual, created_at" },
  { table: "categories",          db: "core",   label: "categories",          filter: "user_id_eq",
    columns: "id, name, parent_id, icon, color, is_income, is_archived, sort_order, created_at" },
  { table: "transactions",        db: "ledger", label: "transactions",        filter: "user_id_eq",
    columns: "id, account_id, category_id, date, amount_cents, merchant_name, name, pending, notes, created_at" },
  { table: "transaction_splits",  db: "core",   label: "transaction_splits",  filter: "user_id_eq",
    columns: "id, transaction_id, category_id, amount_cents, note, created_at" },
  { table: "budgets",             db: "core",   label: "budgets",             filter: "user_id_eq",
    columns: "id, category_id, month, amount_cents, rollover, rollover_cents, created_at" },
  { table: "goals",               db: "core",   label: "goals",               filter: "user_id_eq",
    columns: "id, account_id, name, type, target_amount_cents, current_amount_cents, target_date, status, created_at" },
  { table: "debts",               db: "core",   label: "debts",               filter: "user_id_eq",
    columns: "id, account_id, name, type, balance_cents, original_balance_cents, apr_basis_points, min_payment_cents, payoff_strategy, created_at" },
  { table: "category_rules",      db: "core",   label: "category_rules",      filter: "user_id_eq",
    columns: "id, pattern, match_type, category_id, created_at" },
  { table: "net_worth_snapshots", db: "core",   label: "net_worth_snapshots", filter: "user_id_eq",
    columns: "id, month, net_worth_cents, assets_cents, debts_cents, created_at" },
  { table: "plaid_items",         db: "core",   label: "plaid_items",         filter: "user_id_eq",
    // Note: access_token_encrypted intentionally omitted.
    columns: "id, item_id, institution_id, institution_name, status, last_synced_at, created_at" },
];

// â”€â”€ requestDataExport â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

export async function requestDataExport(
  userId: string,
  email: string,
  format: DataExportFormat,
): Promise<{ ok: true; exportId: string } | { ok: false; reason: "too_many_pending"; error: string }> {
  const env = await getEnvAsync();

  const existing = await env.DB_CORE
    .prepare(
      `SELECT id FROM data_exports
       WHERE user_id = ? AND status IN ('pending','processing')
       LIMIT 1`,
    )
    .bind(userId)
    .first<{ id: string }>();

  if (existing) {
    return {
      ok: false,
      reason: "too_many_pending",
      error: "You already have a data export in progress. Check your email shortly.",
    };
  }

  const id = crypto.randomUUID();
  try {
    await env.DB_CORE
      .prepare(
        `INSERT INTO data_exports (id, user_id, format, recipient_email)
         VALUES (?, ?, ?, ?)`,
      )
      .bind(id, userId, format, email)
      .run();
  } catch (err) {
    throw new Error(`requestDataExport insert failed: ${err instanceof Error ? err.message : String(err)}`);
  }

  void auditAction({
    userId,
    action: "data_export.requested",
    resourceType: "data_export",
    resourceId: id,
    success: true,
    metadata: { format },
  });

  return { ok: true, exportId: id };
}

// â”€â”€ generateExport â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

export interface GeneratedExport {
  bytes: Uint8Array;
  rowCounts: Record<string, number>;
  totalRows: number;
}

export async function generateExport(userId: string, format: DataExportFormat): Promise<GeneratedExport> {
  const env = await getEnvAsync();
  const data: Record<string, Record<string, unknown>[]> = {};
  const rowCounts: Record<string, number> = {};

  for (const spec of TABLES) {
    const filterCol = spec.filter === "id_eq" ? "id" : "user_id";
    const db = spec.db === "core" ? env.DB_CORE : env.DB_LEDGER;
    try {
      const { results } = await db
        .prepare(
          `SELECT ${spec.columns} FROM ${spec.table}
           WHERE ${filterCol} = ?
           LIMIT 50000`,
        )
        .bind(userId)
        .all<Record<string, unknown>>();
      data[spec.label] = results ?? [];
      rowCounts[spec.label] = (results ?? []).length;
    } catch (err) {
      throw new Error(
        `generateExport ${spec.table} read failed: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  const bytes = format === "json"
    ? new TextEncoder().encode(JSON.stringify({
        exported_at: new Date().toISOString(),
        user_id: userId,
        tables: data,
      }, null, 2))
    : new TextEncoder().encode(buildCsv(data));

  const totalRows = Object.values(rowCounts).reduce((s, n) => s + n, 0);
  return { bytes, rowCounts, totalRows };
}

function buildCsv(data: Record<string, Record<string, unknown>[]>): string {
  const blocks: string[] = [];
  for (const [label, rows] of Object.entries(data)) {
    blocks.push(`# ${label}`);
    if (rows.length === 0) {
      blocks.push("(no rows)");
      blocks.push("");
      continue;
    }
    const headers = Object.keys(rows[0] ?? {});
    blocks.push(headers.map(csvCell).join(","));
    for (const row of rows) {
      blocks.push(headers.map((h) => csvCell(row[h])).join(","));
    }
    blocks.push("");
  }
  return blocks.join("\n");
}

function csvCell(value: unknown): string {
  if (value === null || value === undefined) return "";
  const s = typeof value === "object" ? JSON.stringify(value) : String(value);
  if (/[",\n\r]/.test(s)) return `"${s.replace(/"/g, '""')}"`;
  return s;
}

// â”€â”€ processNextExport â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

export interface ExportWorkerResult {
  drained: number;
  succeeded: number;
  failed: number;
  deadLettered: number;
  durationMs: number;
}

export async function processNextExport(maxJobs = 5): Promise<ExportWorkerResult> {
  const start = Date.now();
  let drained = 0, succeeded = 0, failed = 0, deadLettered = 0;

  for (let i = 0; i < maxJobs; i++) {
    const job = await claimNextExportJob();
    if (!job) break;
    drained++;

    const outcome = await processOneExport(job);
    if (outcome === "completed")   succeeded++;
    if (outcome === "failed")      failed++;
    if (outcome === "dead_letter") deadLettered++;
  }

  return { drained, succeeded, failed, deadLettered, durationMs: Date.now() - start };
}

type ExportOutcome = "completed" | "failed" | "dead_letter";

/**
 * Atomic claim â€” replaces the Postgres `claim_next_data_export` RPC.
 * Uses a conditional UPDATE so two workers never claim the same row.
 */
async function claimNextExportJob(): Promise<DataExport | null> {
  const env = await getEnvAsync();
  // Find a pending row.
  const candidate = await env.DB_CORE
    .prepare(
      `SELECT id FROM data_exports
       WHERE status = 'pending'
       ORDER BY requested_at ASC
       LIMIT 1`,
    )
    .first<{ id: string }>();
  if (!candidate) return null;

  // Try to claim it. If another worker beat us, changes === 0 and we recurse.
  const claim = await env.DB_CORE
    .prepare(
      `UPDATE data_exports
       SET status = 'processing',
           started_at = ?,
           attempts = attempts + 1
       WHERE id = ? AND status = 'pending'`,
    )
    .bind(new Date().toISOString(), candidate.id)
    .run();

  if ((claim.meta?.changes ?? 0) === 0) {
    return claimNextExportJob();
  }

  return env.DB_CORE
    .prepare(
      `SELECT id, user_id, format, status, requested_at, started_at,
              completed_at, attempts, last_error, row_counts,
              recipient_email, file_url, file_size_bytes
       FROM data_exports WHERE id = ? LIMIT 1`,
    )
    .bind(candidate.id)
    .first<DataExport>();
}

async function processOneExport(job: DataExport): Promise<ExportOutcome> {
  const env = await getEnvAsync();
  try {
    const recipient = job.recipient_email;
    if (!recipient) throw new Error("recipient_email missing on data_exports row");

    const generated = await generateExport(job.user_id, job.format);
    await sendDataExportEmail(recipient, {
      format: job.format,
      bytes: generated.bytes,
      rowCounts: generated.rowCounts,
    });

    await env.DB_CORE
      .prepare(
        `UPDATE data_exports SET
           status = 'completed',
           completed_at = ?,
           row_counts = ?,
           file_size_bytes = ?,
           last_error = NULL
         WHERE id = ?`,
      )
      .bind(
        new Date().toISOString(),
        JSON.stringify(generated.rowCounts),
        generated.bytes.byteLength,
        job.id,
      )
      .run();

    void auditAction({
      userId: job.user_id,
      action: "data_export.completed",
      resourceType: "data_export",
      resourceId: job.id,
      success: true,
      metadata: { format: job.format, rows: generated.totalRows },
    });

    return "completed";
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    const attempts = job.attempts;

    if (attempts >= MAX_EXPORT_ATTEMPTS) {
      await env.DB_CORE
        .prepare("UPDATE data_exports SET status = 'dead_letter', last_error = ? WHERE id = ?")
        .bind(message, job.id)
        .run();

      void auditAction({
        userId: job.user_id,
        action: "data_export.failed",
        resourceType: "data_export",
        resourceId: job.id,
        success: false,
        metadata: { format: job.format, attempts, error: message, dead_lettered: true },
      });
      return "dead_letter";
    }

    await env.DB_CORE
      .prepare("UPDATE data_exports SET status = 'pending', last_error = ? WHERE id = ?")
      .bind(message, job.id)
      .run();
    return "failed";
  }
}
