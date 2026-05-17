/**
 * Data-export pipeline.
 *
 *   • requestDataExport(userId, format)  — enqueues a pending row
 *   • generateExport(userId, format)     — pulls every table the user owns,
 *                                          serialises to JSON or CSV
 *   • processNextExport()                — claims + runs + emails + completes
 *
 * Tables included: profile (PII), accounts, categories, transactions,
 * transaction_splits, budgets, goals, debts, category_rules,
 * net_worth_snapshots, plaid_items (sanitised — encrypted token redacted).
 *
 * Idempotency: each row in data_exports is processed at most once because
 * claim_next_data_export uses SELECT FOR UPDATE SKIP LOCKED with a status
 * transition. Retries on transient failures are bounded by MAX_ATTEMPTS.
 */

import { createAdminClient } from "@/lib/supabase/admin";
import { sendDataExportEmail } from "@/lib/email";
import { auditAction } from "@/lib/audit";
import type { DataExport, DataExportFormat, Json } from "@/supabase/types";

export const MAX_EXPORT_ATTEMPTS = 3;

// ── Tables included in the export ────────────────────────────────────────────
// Order matters for the CSV concatenation; "profile" first so the user sees
// PII at the top of the file.

interface TableSpec {
  table:   "profiles" | "accounts" | "categories" | "transactions" |
           "transaction_splits" | "budgets" | "goals" | "debts" |
           "category_rules" | "net_worth_snapshots" | "plaid_items";
  /** Column subset to pull. SELECT * is forbidden by project policy. */
  columns: string;
  /** Filter mode — "id_eq" for the profile row, "user_id_eq" for everything else. */
  filter:  "id_eq" | "user_id_eq";
  /** Display name in the export. */
  label:   string;
}

const TABLES: TableSpec[] = [
  { table: "profiles",            label: "profile",             filter: "id_eq",
    columns: "id, full_name, household_size, monthly_income_cents, last_active_at, onboarding_completed_at, created_at" },
  { table: "accounts",            label: "accounts",            filter: "user_id_eq",
    columns: "id, name, mask, type, subtype, institution_name, current_balance_cents, available_balance_cents, is_manual, created_at" },
  { table: "categories",          label: "categories",          filter: "user_id_eq",
    columns: "id, name, parent_id, icon, color, is_income, is_archived, sort_order, created_at" },
  { table: "transactions",        label: "transactions",        filter: "user_id_eq",
    columns: "id, account_id, category_id, date, amount_cents, merchant_name, name, pending, notes, created_at" },
  { table: "transaction_splits",  label: "transaction_splits",  filter: "user_id_eq",
    columns: "id, transaction_id, category_id, amount_cents, note, created_at" },
  { table: "budgets",             label: "budgets",             filter: "user_id_eq",
    columns: "id, category_id, month, amount_cents, rollover, rollover_cents, created_at" },
  { table: "goals",               label: "goals",               filter: "user_id_eq",
    columns: "id, account_id, name, type, target_amount_cents, current_amount_cents, target_date, status, created_at" },
  { table: "debts",               label: "debts",               filter: "user_id_eq",
    columns: "id, account_id, name, type, balance_cents, original_balance_cents, apr_basis_points, min_payment_cents, payoff_strategy, created_at" },
  { table: "category_rules",      label: "category_rules",      filter: "user_id_eq",
    columns: "id, pattern, match_type, category_id, created_at" },
  { table: "net_worth_snapshots", label: "net_worth_snapshots", filter: "user_id_eq",
    columns: "id, month, net_worth_cents, assets_cents, debts_cents, created_at" },
  { table: "plaid_items",         label: "plaid_items",         filter: "user_id_eq",
    // Note: access_token_encrypted intentionally omitted.
    columns: "id, item_id, institution_id, institution_name, status, last_synced_at, created_at" },
];

// ── requestDataExport ────────────────────────────────────────────────────────

export async function requestDataExport(
  userId: string,
  email:  string,
  format: DataExportFormat,
): Promise<{ ok: true; exportId: string } | { ok: false; reason: "too_many_pending"; error: string }> {
  const admin = createAdminClient();

  // Throttle: refuse if the user has a pending or processing export already.
  const { data: existing } = await admin
    .from("data_exports")
    .select("id")
    .eq("user_id", userId)
    .in("status", ["pending", "processing"])
    .limit(1)
    .maybeSingle();

  if (existing) {
    return {
      ok: false,
      reason: "too_many_pending",
      error: "You already have a data export in progress. Check your email shortly.",
    };
  }

  const { data, error } = await admin
    .from("data_exports")
    .insert({
      user_id:         userId,
      format,
      recipient_email: email,
    })
    .select("id")
    .single();

  if (error) throw new Error(`requestDataExport insert failed: ${error.message}`);

  void auditAction({
    userId,
    action:       "data_export.requested",
    resourceType: "data_export",
    resourceId:   data.id,
    success:      true,
    metadata:     { format },
  });

  return { ok: true, exportId: data.id };
}

// ── generateExport ───────────────────────────────────────────────────────────

export interface GeneratedExport {
  bytes:     Uint8Array;
  rowCounts: Record<string, number>;
  totalRows: number;
}

/**
 * Pull every row from every owned table, serialise to the requested format.
 * Bounded to 50 000 rows per table — generous for normal users, and the
 * email attachment is the limiting factor anyway.
 */
export async function generateExport(userId: string, format: DataExportFormat): Promise<GeneratedExport> {
  const admin = createAdminClient();
  const data: Record<string, Record<string, unknown>[]> = {};
  const rowCounts: Record<string, number> = {};

  for (const spec of TABLES) {
    const filterCol = spec.filter === "id_eq" ? "id" : "user_id";
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const { data: rows, error } = await (admin.from(spec.table) as any)
      .select(spec.columns)
      .eq(filterCol, userId)
      .limit(50_000);

    if (error) throw new Error(`generateExport ${spec.table} read failed: ${error.message}`);
    data[spec.label]      = (rows ?? []) as Record<string, unknown>[];
    rowCounts[spec.label] = (rows ?? []).length;
  }

  const bytes = format === "json"
    ? new TextEncoder().encode(JSON.stringify({
        exported_at: new Date().toISOString(),
        user_id:     userId,
        tables:      data,
      }, null, 2))
    : new TextEncoder().encode(buildCsv(data));

  const totalRows = Object.values(rowCounts).reduce((s, n) => s + n, 0);
  return { bytes, rowCounts, totalRows };
}

/**
 * Build a single CSV document. Each table is a labelled block separated by
 * blank lines. Cells are CSV-escaped; nested values are JSON-stringified.
 */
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
  // Escape: wrap in quotes if it contains a quote, comma, or newline.
  if (/[",\n\r]/.test(s)) return `"${s.replace(/"/g, '""')}"`;
  return s;
}

// ── processNextExport ────────────────────────────────────────────────────────

export interface ExportWorkerResult {
  drained:      number;
  succeeded:    number;
  failed:       number;
  deadLettered: number;
  durationMs:   number;
}

/**
 * Drain up to `maxJobs` exports from the queue. Claim → generate → email →
 * mark complete. Failures are recorded and retried up to MAX_EXPORT_ATTEMPTS
 * before being dead-lettered (status='dead_letter') and audit-logged.
 */
export async function processNextExport(maxJobs = 5): Promise<ExportWorkerResult> {
  const start = Date.now();
  let drained = 0, succeeded = 0, failed = 0, deadLettered = 0;

  for (let i = 0; i < maxJobs; i++) {
    const job = await claimNextExportJob();
    if (!job) break;
    drained++;

    const outcome = await processOneExport(job);
    if (outcome === "completed")    succeeded++;
    if (outcome === "failed")       failed++;
    if (outcome === "dead_letter")  deadLettered++;
  }

  return { drained, succeeded, failed, deadLettered, durationMs: Date.now() - start };
}

type ExportOutcome = "completed" | "failed" | "dead_letter";

async function claimNextExportJob(): Promise<DataExport | null> {
  const admin = createAdminClient();
  const { data, error } = await admin.rpc("claim_next_data_export");
  if (error) throw new Error(`claim_next_data_export failed: ${error.message}`);
  return (data as unknown as DataExport | null) ?? null;
}

async function processOneExport(job: DataExport): Promise<ExportOutcome> {
  const admin = createAdminClient();
  try {
    const recipient = job.recipient_email;
    if (!recipient) throw new Error("recipient_email missing on data_exports row");

    const generated = await generateExport(job.user_id, job.format);
    await sendDataExportEmail(recipient, {
      format:    job.format,
      bytes:     generated.bytes,
      rowCounts: generated.rowCounts,
    });

    const { error } = await admin
      .from("data_exports")
      .update({
        status:          "completed",
        completed_at:    new Date().toISOString(),
        row_counts:      generated.rowCounts as Json,
        file_size_bytes: generated.bytes.byteLength,
        last_error:      null,
      })
      .eq("id", job.id);
    if (error) throw new Error(`completion update failed: ${error.message}`);

    void auditAction({
      userId: job.user_id,
      action: "data_export.completed",
      resourceType: "data_export",
      resourceId:   job.id,
      success:      true,
      metadata:     { format: job.format, rows: generated.totalRows },
    });

    return "completed";
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    const attempts = job.attempts; // already incremented by claim function

    if (attempts >= MAX_EXPORT_ATTEMPTS) {
      await admin
        .from("data_exports")
        .update({ status: "dead_letter", last_error: message })
        .eq("id", job.id);

      void auditAction({
        userId: job.user_id,
        action: "data_export.failed",
        resourceType: "data_export",
        resourceId:   job.id,
        success:      false,
        metadata:     { format: job.format, attempts, error: message, dead_lettered: true },
      });
      return "dead_letter";
    }

    // Set back to pending so the next worker pass picks it up.
    await admin
      .from("data_exports")
      .update({ status: "pending", last_error: message })
      .eq("id", job.id);
    return "failed";
  }
}
