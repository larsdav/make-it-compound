/**
 * Data-export pipeline — D1 edition.
 *
 * Pulls every owned row across compound-core + compound-ledger and emits
 * JSON or a single-document CSV. The `claim_next_data_export` SQL function
 * we used to call on Postgres becomes a small inlined CAS in SQLite —
 * `processNextExport` claims jobs in TS rather than via RPC.
 */

import { getEnvAsync } from "@/lib/cf-context";
import { ledgerForUser } from "@/lib/db/ledger";
import { sendDataExportEmail } from "@/lib/email";
import { auditAction } from "@/lib/audit";
import type { DataExport, DataExportFormat } from "@/lib/types/db";
import type { R2Bucket } from "@cloudflare/workers-types";
import { requirePrivateR2, type R2SplitEnv } from "@/lib/r2-private";
import { isTransientD1Error } from "@/lib/db/session-db";
import { logger } from "@/lib/log";

const log = logger.child({ module: "lifecycle.data-export" });

const SITE_URL = process.env.NEXT_PUBLIC_SITE_URL ?? "https://makeitcompound.com";
const DOWNLOAD_TTL_DAYS = 7;

export const MAX_EXPORT_ATTEMPTS = 3;

/**
 * A row 'processing' this long is presumed orphaned — the worker was evicted
 * or the cron invocation was severed ("Network connection lost") before the
 * catch in processOneExport could write it back to 'pending'. A healthy
 * export completes in seconds; 15 minutes is three cron ticks of margin.
 */
export const STALE_PROCESSING_THRESHOLD_MIN = 15;

export interface TableSpec {
  /** Table name in D1. */
  table: string;
  /** Which D1 the table lives in. */
  db: "core" | "ledger" | "notifs";
  /** Column subset to pull. */
  columns: string;
  /** Filter mode — the WHERE clause uses `<filterCol> = ?` with the user's id.
   *  Most tables key off `user_id`; profiles uses `id`; coach_connections
   *  uses `customer_id`. Add more as new tables come online. */
  filter: "id_eq" | "user_id_eq" | "customer_id_eq";
  /** Display label in the export. */
  label: string;
}

function filterColumnFor(spec: TableSpec): string {
  switch (spec.filter) {
    case "id_eq":          return "id";
    case "user_id_eq":     return "user_id";
    case "customer_id_eq": return "customer_id";
  }
}

// EXCLUDED — these tables intentionally do NOT appear in the export:
//   - mfa_recovery_codes        (only PBKDF2 hashes; useless out of context + sensitive)
//   - active_sessions            (security telemetry; revealing IPs/UAs of revoked
//                                 sessions to a session-stealing attacker is bad)
//   - email_events / audit_log   (live in compound-audit; separate concern)
//   - profiles.coaching_notes    (encrypted-at-rest, omitted via column allow-list)
//   - plaid_items.access_token_encrypted  (omitted via column allow-list)
// If you add a new owned-data table, add it here too.
export const TABLES: TableSpec[] = [
  { table: "profiles",                    db: "core",   label: "profile",                  filter: "id_eq",
    columns: "id, full_name, household_size, monthly_income_cents, last_active_at, onboarding_completed_at, created_at" },
  { table: "subscriptions",               db: "core",   label: "subscription",             filter: "user_id_eq",
    columns: "id, plan, status, trial_ends_at, current_period_ends_at, cancelled_at, created_at" },
  { table: "accounts",                    db: "core",   label: "accounts",                 filter: "user_id_eq",
    columns: "id, name, mask, type, subtype, institution_name, current_balance_cents, available_balance_cents, is_manual, created_at" },
  { table: "categories",                  db: "core",   label: "categories",               filter: "user_id_eq",
    columns: "id, name, parent_id, icon, color, is_income, is_archived, sort_order, created_at" },
  { table: "transactions",                db: "ledger", label: "transactions",             filter: "user_id_eq",
    columns: "id, account_id, category_id, date, amount_cents, merchant_name, name, pending, notes, created_at" },
  { table: "transaction_splits",          db: "core",   label: "transaction_splits",       filter: "user_id_eq",
    columns: "id, transaction_id, category_id, amount_cents, note, created_at" },
  // Receipt metadata + the vision extraction (0137/0138). The FILES stay
  // downloadable in-app via GET /api/attachments/[id] (this export is a
  // single JSON/CSV document, not an archive); the extraction JSON carries
  // everything the model read off each receipt.
  { table: "transaction_attachments",     db: "core",   label: "receipt_attachments",      filter: "user_id_eq",
    columns: "id, transaction_id, filename, content_type, size_bytes, extraction_status, extraction_json, created_at" },
  { table: "transaction_monthly_summary", db: "ledger", label: "transaction_summaries",    filter: "user_id_eq",
    columns: "user_id, month, category_key, txn_count, total_cents" },
  { table: "budgets",                     db: "core",   label: "budgets",                  filter: "user_id_eq",
    columns: "id, category_id, month, amount_cents, rollover, rollover_cents, created_at" },
  { table: "goals",                       db: "core",   label: "goals",                    filter: "user_id_eq",
    columns: "id, account_id, name, type, target_amount_cents, current_amount_cents, target_date, status, created_at" },
  { table: "savings_goal_contributions",  db: "core",   label: "goal_contributions",       filter: "user_id_eq",
    columns: "id, goal_id, amount_cents, note, contributed_at" },
  { table: "debts",                       db: "core",   label: "debts",                    filter: "user_id_eq",
    columns: "id, account_id, name, type, balance_cents, original_balance_cents, apr_basis_points, min_payment_cents, payoff_strategy, created_at" },
  { table: "category_rules",              db: "core",   label: "category_rules",           filter: "user_id_eq",
    columns: "id, pattern, match_type, category_id, created_at" },
  { table: "net_worth_snapshots",         db: "core",   label: "net_worth_snapshots",      filter: "user_id_eq",
    columns: "id, month, net_worth_cents, assets_cents, debts_cents, created_at" },
  { table: "plaid_items",                 db: "core",   label: "plaid_items",              filter: "user_id_eq",
    columns: "id, item_id, institution_id, institution_name, status, last_synced_at, created_at" },
  { table: "onboarding_answers",          db: "core",   label: "onboarding_answers",       filter: "user_id_eq",
    columns: "user_id, monthly_take_home, biggest_stress" },
  // compound-notifs (the table moved out of core in the 2026-05-26 cutover —
  // reading it from core would export an empty/stale set or error).
  { table: "notifications",               db: "notifs", label: "notifications",            filter: "user_id_eq",
    columns: "id, type, title, body, action_url, created_at" },
  { table: "household_share_links",       db: "core",   label: "household_share_links",    filter: "user_id_eq",
    columns: "id, label, expires_at, revoked_at, last_viewed_at, created_at" },
  { table: "coach_connections",           db: "core",   label: "coach_connections",        filter: "customer_id_eq",
    columns: "id, coach_id, status, invited_at, accepted_at, removed_at" },
  { table: "weekly_wins",                 db: "core",   label: "weekly_wins",              filter: "user_id_eq",
    columns: "id, win_type, win_title, win_narrative, week_start, email_sent_at" },
  // Engagement & Progress (migrations 0128–0129, 2026-07-09). The activity
  // ledger is personal data (which days the user opened the app) and the
  // badge ledger is user-generated history — both belong in the export.
  { table: "user_activity_days",          db: "core",   label: "activity_days",            filter: "user_id_eq",
    columns: "day, platform, first_seen_at" },
  { table: "user_achievements",           db: "core",   label: "achievements",             filter: "user_id_eq",
    columns: "badge_key, earned_at, meta" },
  // Budget-method tables (Sprints 1–5). Archived budget_setup rows are
  // included deliberately — they are the user's restorable previous setups.
  { table: "budget_setup",                db: "core",   label: "budget_setup",             filter: "user_id_eq",
    columns: "id, budget_method, setup_version, monthly_income_cents, method_data, completed_at, archived_at, archived_reason, created_at" },
  { table: "fixed_bills",                 db: "core",   label: "fixed_bills",              filter: "user_id_eq",
    columns: "id, merchant_name, amount_cents, due_day, source_account_id, created_at" },
  { table: "sinking_funds",               db: "core",   label: "sinking_funds",            filter: "user_id_eq",
    columns: "id, name, monthly_contribution_cents, annual_target_cents, saved_to_date_cents, created_at" },
  { table: "zero_based_categories",       db: "core",   label: "zero_based_categories",    filter: "user_id_eq",
    columns: "id, name, category_group, monthly_budget_cents, sort_order, created_at" },
  { table: "zero_based_transaction_mappings", db: "core", label: "zero_based_mappings",    filter: "user_id_eq",
    columns: "id, transaction_id, category_id, source, created_at" },
  { table: "fifty_thirty_twenty_categories",  db: "core", label: "fifty_thirty_twenty_categories", filter: "user_id_eq",
    columns: "id, bucket, name, sort_order, created_at" },
  { table: "fifty_thirty_twenty_mappings",    db: "core", label: "fifty_thirty_twenty_mappings",   filter: "user_id_eq",
    columns: "id, transaction_id, bucket, category_id, source, created_at" },
  { table: "custom_method_client_setup",  db: "core",   label: "custom_method_setup",      filter: "user_id_eq",
    columns: "id, template_id, template_snapshot, created_at, updated_at" },
  { table: "custom_method_bucket_targets", db: "core",  label: "custom_method_targets",    filter: "user_id_eq",
    columns: "id, bucket_id, target_value_cents, created_at" },
  { table: "custom_method_mappings",      db: "core",   label: "custom_method_mappings",   filter: "user_id_eq",
    columns: "id, transaction_id, bucket_id, source, confidence, created_at" },
  { table: "budget_method_history",       db: "core",   label: "budget_method_history",    filter: "user_id_eq",
    columns: "id, from_method, to_method, changed_by, budget_setup_id, created_at" },
  // Post-Sprint-5 user-keyed tables (migrations 0011/0035/0062/0078/0095/0097/0098/0105).
  // Added 2026-06-29 — the GDPR self-serve export must cover EVERY owned-data
  // table (the Privacy Policy promises "every record we hold"); these eight
  // user-authored / AI-learned tables were shipped without an export entry.
  { table: "pay_schedules",               db: "core",   label: "pay_schedules",            filter: "user_id_eq",
    columns: "id, frequency, anchor_date, amount_cents, created_at" },
  { table: "planned_cashflow_events",     db: "core",   label: "planned_cashflow_events",  filter: "user_id_eq",
    columns: "id, kind, label, amount_cents, occurs_on, recurrence, note, created_at" },
  { table: "recurring_overrides",         db: "core",   label: "recurring_overrides",      filter: "user_id_eq",
    columns: "id, merchant_key, kind, created_at" },
  { table: "recurring_streams",           db: "ledger", label: "recurring_streams",        filter: "user_id_eq",
    columns: "id, account_id, plaid_stream_id, stream_type, merchant_name, description, status, frequency, average_amount_cents, last_amount_cents, first_date, last_date, next_date, created_at" },
  // Envelope method (Sprint 7) — bucket defs + monthly carry snapshot + txn
  // mappings, matching how the other methods export their categories+mappings.
  { table: "envelope_buckets",            db: "core",   label: "envelope_buckets",         filter: "user_id_eq",
    columns: "id, name, color, monthly_funding_cents, sort_order, deleted_at, created_at" },
  { table: "envelope_ledger",             db: "core",   label: "envelope_ledger",          filter: "user_id_eq",
    columns: "id, envelope_id, month, funded_cents, carry_in_cents, created_at" },
  { table: "envelope_transaction_mappings", db: "core", label: "envelope_mappings",        filter: "user_id_eq",
    columns: "id, transaction_id, envelope_id, source, created_at" },
  // Learned/explicit mapping intelligence (owner-scoped, Gap 2). Personal data:
  // the merchant→bucket rules + category links + everything-store overrides.
  { table: "method_mapping_rules",        db: "core",   label: "method_mapping_rules",     filter: "user_id_eq",
    columns: "id, method, pattern, pattern_normalized, amount_cents, entity_id, counterparty_entity_id, target_id, created_at" },
  { table: "method_category_links",       db: "core",   label: "method_category_links",    filter: "user_id_eq",
    columns: "id, method, category_id, target_id, created_at" },
  { table: "merchant_automap_overrides",  db: "core",   label: "merchant_automap_overrides", filter: "user_id_eq",
    columns: "id, merchant_normalized, merchant_label, mode, created_at" },
];

// ── requestDataExport ────────────────────────────────────────────────────────

const DAILY_EXPORT_CAP = 3;

export async function requestDataExport(
  userId: string,
  email: string,
  format: DataExportFormat,
): Promise<
  | { ok: true; exportId: string }
  | { ok: false; reason: "too_many_pending" | "daily_cap"; error: string }
> {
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

  // Daily rate limit: count all export requests in the past 24h regardless
  // of status. Caps at 3/day so a session that wandered off can't burn
  // through the user's data via repeated requests.
  const since = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
  const recent = await env.DB_CORE
    .prepare(
      `SELECT COUNT(*) AS n FROM data_exports
       WHERE user_id = ? AND requested_at > ?`,
    )
    .bind(userId, since)
    .first<{ n: number }>();
  if ((recent?.n ?? 0) >= DAILY_EXPORT_CAP) {
    return {
      ok: false,
      reason: "daily_cap",
      error: `You've reached the limit of ${DAILY_EXPORT_CAP} export requests per day. Try again tomorrow.`,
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

// ── generateExport ───────────────────────────────────────────────────────────

export interface GeneratedExport {
  bytes: Uint8Array;
  rowCounts: Record<string, number>;
  totalRows: number;
}

/**
 * Pull every NDJSON archive under `archives/transactions/<userId>/` from R2
 * and return the merged rows. Used to extend the export beyond the 24-month
 * hot window — without this, users with >2 years of history silently lose
 * the older data on export.
 */
/** Exported for lifecycle deletion too: the Vectorize purge reads archived
 *  transaction ids from here, since archived rows are gone from the ledger. */
export async function loadAllArchivedTransactions(
  env:    R2SplitEnv,
  userId: string,
): Promise<Record<string, unknown>[]> {
  const prefix = `archives/transactions/${userId}/`;
  const out: Record<string, unknown>[] = [];
  // Archives write to the PRIVATE bucket since the 2026-07-01 segregation
  // (LIFE-1); objects archived earlier still live in the legacy public bucket
  // until the one-time migration completes. Read both, private first, and
  // skip a legacy object whose key was already served privately (a migrated
  // copy) so no month's rows double up.
  const buckets: R2Bucket[] = env.R2_PRIVATE ? [env.R2_PRIVATE, env.R2] : [env.R2];
  const seenKeys = new Set<string>();
  for (const r2 of buckets) {
    let cursor: string | undefined = undefined;
    // Paginate — R2 lists 1000 keys max per call. A user with 5 years of
    // history has ~60 monthly objects, so one page is almost always enough.
    do {
      const listing: Awaited<ReturnType<R2Bucket["list"]>> = await r2.list({ prefix, cursor });
      const freshObjects = listing.objects.filter((obj) => !seenKeys.has(obj.key));
      for (const obj of freshObjects) seenKeys.add(obj.key);
      // Fetch every object in this page in parallel. Sequentially awaiting
      // each r2.get() turned a 5-year export (~60 monthly archives) into
      // tens of seconds of wall-clock on a single worker request.
      const texts = await Promise.all(freshObjects.map(async (obj) => {
        const fetched = await r2.get(obj.key);
        if (!fetched) return null;
        // .gz objects carry Content-Encoding: gzip; decompress explicitly.
        // Legacy .ndjson rows (pre-gzip rollout) come back as plain text.
        return fetched.httpMetadata?.contentEncoding === "gzip"
          ? await new Response(
              (fetched.body as unknown as ReadableStream).pipeThrough(new DecompressionStream("gzip") as unknown as ReadableWritablePair<Uint8Array, Uint8Array>) as unknown as ReadableStream,
            ).text()
          : await fetched.text();
      }));
      for (const text of texts) {
        if (!text) continue;
        for (const line of text.split("\n")) {
          if (!line) continue;
          try { out.push(JSON.parse(line) as Record<string, unknown>); }
          catch { /* skip malformed line — never fail the whole export */ }
        }
      }
      cursor = listing.truncated ? listing.cursor : undefined;
    } while (cursor);
  }
  // Match D1 order: newest first.
  out.sort((a, b) => {
    const da = String(a.date ?? ""), db = String(b.date ?? "");
    return da < db ? 1 : da > db ? -1 : 0;
  });
  return out;
}

export async function generateExport(userId: string, format: DataExportFormat): Promise<GeneratedExport> {
  const env = await getEnvAsync();
  const data: Record<string, Record<string, unknown>[]> = {};
  const rowCounts: Record<string, number> = {};

  for (const spec of TABLES) {
    const filterCol = filterColumnFor(spec);
    const db = spec.db === "core"   ? env.DB_CORE
             : spec.db === "notifs" ? env.DB_NOTIFS
             : ledgerForUser(userId, env);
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

  // Append archived transactions (older than 24 months — lives in R2 only).
  try {
    const archived = await loadAllArchivedTransactions(env as unknown as R2SplitEnv, userId);
    if (archived.length > 0) {
      const existing = data["transactions"] ?? [];
      data["transactions"] = [...existing, ...archived];
      rowCounts["transactions"] = (rowCounts["transactions"] ?? 0) + archived.length;
      rowCounts["transactions_from_archive"] = archived.length;
    }
  } catch (err) {
    // Don't fail the export if the archive read errors — the user still
    // gets the hot-window data. Flag it explicitly so the recipient
    // (and the email) knows older history may be missing instead of
    // silently shipping a "complete" export with a truncated dataset.
    log.error("archive_read_failed", { err });
    rowCounts["archive_load_failed"] = 1;
  }

  const bytes = format === "json"
    ? new TextEncoder().encode(JSON.stringify({
        exported_at:    new Date().toISOString(),
        user_id:        userId,
        schema_version: 3,  // bumped when TABLES or storage format changes (3 = budget-method tables)
        tables:         data,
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
  let s = typeof value === "object" ? JSON.stringify(value) : String(value);
  // Spreadsheet formula-injection neutralization: a cell starting with '=',
  // '+', '-', '@', tab, or CR is evaluated as a formula when the CSV opens in
  // Excel/Sheets, so attacker-controlled text (merchant names, notes) could
  // execute. Prefix with a literal apostrophe — the standard mitigation.
  // STRING values only: numeric columns (e.g. negative amount_cents) come
  // through as real numbers and must stay numeric-parsable; JSON-stringified
  // objects start with '{'/'['/'"' and can't lead with a formula trigger.
  if (typeof value === "string" && /^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  if (/[",\n\r]/.test(s)) return `"${s.replace(/"/g, '""')}"`;
  return s;
}

// ── processNextExport ────────────────────────────────────────────────────────

export interface ExportWorkerResult {
  drained: number;
  succeeded: number;
  failed: number;
  deadLettered: number;
  staleReset: number;
  durationMs: number;
}

export async function processNextExport(maxJobs = 5): Promise<ExportWorkerResult> {
  const start = Date.now();
  let drained = 0, succeeded = 0, failed = 0, deadLettered = 0;

  const staleReset = await resetStaleExports();

  for (let i = 0; i < maxJobs; i++) {
    const job = await claimNextExportJob();
    if (!job) break;
    drained++;

    const outcome = await processOneExport(job);
    if (outcome === "completed")   succeeded++;
    if (outcome === "failed")      failed++;
    if (outcome === "dead_letter") deadLettered++;
  }

  return { drained, succeeded, failed, deadLettered, staleReset, durationMs: Date.now() - start };
}

/**
 * Requeue exports orphaned in 'processing'. The catch in processOneExport
 * resets a failed job to 'pending', but that reset is itself a D1 write — if
 * the invocation dies mid-job (worker eviction, the caller's cron severed),
 * the row stays 'processing' forever and claimNextExportJob (pending-only)
 * never touches it again. The every-30-min reconciliation sweeper only covers
 * transactions_sync_queue, so this queue self-heals here, at the top of every
 * drain. `attempts` is preserved (the claim already incremented it), so a row
 * that keeps dying re-enters the normal retry loop and still hits the
 * dead-letter threshold rather than cycling forever.
 */
async function resetStaleExports(): Promise<number> {
  const env = await getEnvAsync();
  const cutoff = new Date(Date.now() - STALE_PROCESSING_THRESHOLD_MIN * 60_000).toISOString();

  let stale: { id: string; user_id: string; format: DataExportFormat; attempts: number }[] = [];
  try {
    const res = await env.DB_CORE
      .prepare(
        `SELECT id, user_id, format, attempts FROM data_exports
         WHERE status = 'processing' AND started_at < ?
         LIMIT 50`,
      )
      .bind(cutoff)
      .all<{ id: string; user_id: string; format: DataExportFormat; attempts: number }>();
    stale = res.results ?? [];
  } catch (err) {
    // Transient D1 blip → warn (tail only): the sweep re-runs at the top of
    // every drain, so a missed pass self-heals on the next cron tick.
    if (isTransientD1Error(err)) {
      log.warn("stale_exports_query_transient", { err });
    } else {
      log.error("stale_exports_query_failed", { err });
    }
    return 0;
  }
  if (stale.length === 0) return 0;

  let reset = 0;
  for (const row of stale) {
    const exhausted = row.attempts >= MAX_EXPORT_ATTEMPTS;
    try {
      // Guard on status so we never clobber a row another drainer already
      // reclaimed and moved on.
      await env.DB_CORE
        .prepare(
          `UPDATE data_exports SET status = ?, last_error = ?
           WHERE id = ? AND status = 'processing'`,
        )
        .bind(exhausted ? "dead_letter" : "pending", "stale_processing_reset", row.id)
        .run();
      reset++;
    } catch (err) {
      // Same self-healing rationale as the query above — the row stays
      // 'processing' and the next drain's sweep retries the reset.
      if (isTransientD1Error(err)) {
        log.warn("stale_export_reset_transient", { err, exportId: row.id });
      } else {
        log.error("stale_export_reset_failed", { err, exportId: row.id });
      }
      continue;
    }

    if (exhausted) {
      void auditAction({
        userId: row.user_id,
        action: "data_export.failed",
        resourceType: "data_export",
        resourceId: row.id,
        success: false,
        metadata: {
          format: row.format,
          attempts: row.attempts,
          error: "stale_processing_reset",
          dead_lettered: true,
        },
      });
    }
  }

  log.warn("stale_exports_reset", { count: reset });
  return reset;
}

type ExportOutcome = "completed" | "failed" | "dead_letter";

/**
 * Atomic claim — replaces the Postgres `claim_next_data_export` RPC.
 * Uses a conditional UPDATE so two workers never claim the same row.
 */
async function claimNextExportJob(): Promise<DataExport | null> {
  const env = await getEnvAsync();
  // Bounded retry loop. Previously this function recursed unconditionally
  // on a lost claim — under sustained contention that could blow the stack
  // (and made the failure mode harder to reason about). Bound the attempts
  // to a small number so a transient race resolves on the next cron tick.
  const MAX_ATTEMPTS = 5;
  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
    const candidate = await env.DB_CORE
      .prepare(
        `SELECT id FROM data_exports
         WHERE status = 'pending'
         ORDER BY requested_at ASC
         LIMIT 1`,
      )
      .first<{ id: string }>();
    if (!candidate) return null;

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

    if ((claim.meta?.changes ?? 0) === 0) continue;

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
  return null;
}

async function processOneExport(job: DataExport): Promise<ExportOutcome> {
  const env = await getEnvAsync();
  try {
    const recipient = job.recipient_email;
    if (!recipient) throw new Error("recipient_email missing on data_exports row");

    const generated = await generateExport(job.user_id, job.format);

    // Write the file to R2 instead of attaching to the email. Resend's
    // attachment ceiling (~40 MB hard, ~10 MB soft) silently dropped
    // exports for power users. R2 storage + a tokenized download URL
    // bypass the limit and let us also support resumable downloads.
    // PRIVATE bucket — the full GDPR dump must never land in the
    // publicly-served compound-files bucket (LIFE-1); the download route
    // reads private-first with legacy fallback.
    const r2Key = `exports/${job.user_id}/${job.id}.${job.format}`;
    await requirePrivateR2(env as unknown as R2SplitEnv).put(r2Key, generated.bytes, {
      httpMetadata: {
        contentType: job.format === "json" ? "application/json" : "text/csv",
        contentDisposition: `attachment; filename="make-it-compound-export.${job.format}"`,
      },
    });
    const downloadUrl = `${SITE_URL}/api/account/export/${job.id}/download`;
    const expiresAt   = new Date(Date.now() + DOWNLOAD_TTL_DAYS * 24 * 60 * 60 * 1000);

    const tz = (
      await env.DB_CORE
        .prepare("SELECT preferred_timezone FROM profiles WHERE id = ? LIMIT 1")
        .bind(job.user_id)
        .first<{ preferred_timezone: string | null }>()
    )?.preferred_timezone ?? "UTC";

    await sendDataExportEmail(recipient, {
      format:     job.format,
      rowCounts:  generated.rowCounts,
      downloadUrl,
      expiresAt,
    }, tz);

    await env.DB_CORE
      .prepare(
        `UPDATE data_exports SET
           status = 'completed',
           completed_at = ?,
           row_counts = ?,
           file_size_bytes = ?,
           file_url = ?,
           last_error = NULL
         WHERE id = ?`,
      )
      .bind(
        new Date().toISOString(),
        JSON.stringify(generated.rowCounts),
        generated.bytes.byteLength,
        r2Key,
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
