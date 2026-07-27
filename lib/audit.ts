/**
 * Server-only audit logging utility.
 *
 * Writes to public.audit_log using the service-role admin client so the write
 * bypasses RLS (the table has no user-insert policy). This prevents users from
 * injecting fake audit entries via the regular session key.
 *
 * Usage:
 *   await writeAuditLog(req, {
 *     userId: user.id,
 *     action: "transaction.update",
 *     resourceType: "transaction",
 *     resourceId: txnId,
 *     success: true,
 *   });
 *
 * Call after the operation completes so `success` reflects the real outcome.
 * Never await in a way that blocks the response — fire-and-forget is fine:
 *   void writeAuditLog(req, { ... });
 *
 * The function silently swallows DB errors so an audit failure never breaks
 * the primary operation.
 */

import { getEnvAsync } from "@/lib/cf-context";
import { logger } from "@/lib/log";
import { type NextRequest } from "next/server";
import type { Json } from "@/lib/types/db";
import { isDocumentedChainBreak } from "@/lib/audit-known-breaks";

export type AuditAction =
  // Auth
  | "auth.login"
  | "auth.login_failed"
  | "auth.logout"
  | "auth.mfa_enrolled"
  | "auth.mfa_removed"
  | "auth.mfa_recovery_codes_issued"
  | "auth.mfa_recovery_codes_regenerated"
  | "auth.password_set"
  | "auth.mfa_recovery_code_used"
  | "auth.mfa_recovery_code_failed"
  | "auth.session_revoked"
  | "auth.sessions_revoked_all"
  | "auth.stepup_verified"
  | "auth.stepup_required"
  | "security.anomaly_detected"
  | "recurring.override_set"
  | "recurring.override_cleared"
  | "planned_event.create"
  | "planned_event.update"
  | "planned_event.delete"
  // Financial reads
  | "account.read"
  | "transaction.read"
  | "budget.read"
  | "analytics.read"
  // Financial writes
  | "account.create"
  | "account.update"
  | "account.delete"
  | "account.delete_transactions"
  | "transaction.create"
  | "transaction.update"
  | "transaction.delete"
  | "transaction.exclude_from_rate"
  | "transaction.bulk_exclude_from_rate"
  | "transaction.bulk_update"
  | "attachment.add"
  | "attachment.delete"
  | "hsa.reimbursable_created"
  | "hsa.reimbursable_updated"
  | "hsa.reimbursable_deleted"
  | "hsa.packet_exported"
  | "transfer.pair_confirmed"
  | "transfer.pair_rejected"
  | "transfer.pair_unlinked"
  | "transfer.marked_manual"
  | "budget.upsert"
  | "budget.cover"
  | "budget.delete"
  | "budget.copy_last_month"
  | "budget.target_set"
  | "budget.target_removed"
  | "budget.rollover_toggled"
  | "category.tax_line_set"
  | "settings.notification_preferences_updated"
  | "testimonial.submitted"
  | "admin.testimonial.reviewed"
  | "referral.rewarded"
  | "referral.deferred_reward_applied"
  | "coach_referral.rewarded"
  | "coach_referral.deferred_reward_applied"
  | "goal.create"
  | "goal.update"
  | "goal.delete"
  | "transaction_link.created"
  | "transaction_link.removed"
  | "debt.create"
  | "debt.update"
  | "debt.delete"
  // Plaid
  | "plaid.connect"
  | "plaid.disconnect"
  | "plaid.account_removed"
  | "plaid.sync"
  | "plaid.webhook_received"
  | "plaid.webhook_dead_lettered"
  | "plaid.item_not_found"
  | "plaid.sync_job_completed"
  | "plaid.sync_job_failed"
  | "plaid.reconciliation"
  | "plaid.history_backfill"
  // Household (Gap 2 — invite/remove/leave membership changes)
  | "household.invite_sent"
  | "household.invite_expired"
  | "household.member_removed"
  | "household.member_left"
  // Profile / settings
  | "profile.update"
  | "profile.avatar.update"
  | "profile.avatar.delete"
  | "settings.update"
  // Onboarding
  | "onboarding.step_advanced"
  | "onboarding.completed"
  | "onboarding.answers_saved"
  | "onboarding.plaid_skipped"
  // Budget-method setup (Plan Ahead + zero-based onboarding)
  | "budget_setup.fixed_bills.saved"
  | "budget_setup.daytoday.saved"
  | "budget_setup.sinking_funds.saved"
  | "budget_setup.income.saved"
  | "budget_setup.completed"
  | "budget_setup.method.selected"
  | "budget_setup.zero_based_categories.saved"
  | "zero_based.mapping.saved"
  // Ledger-category→bucket links (migration 0098)
  | "method_link.saved"
  | "method_link.deleted"
  // Envelope (Sprint 7)
  | "budget_setup.envelopes.saved"
  | "envelope.mapping.saved"
  | "envelope.mapping.removed"
  // Merchant auto-map overrides (migration 0105, 2026-06-18)
  | "merchant_automap.override.set"
  // 50/30/20 (Sprint 3)
  | "budget_setup.fifty_thirty_twenty_percentages.saved"
  | "budget_setup.fifty_thirty_twenty_categories.saved"
  | "fifty_thirty_twenty.mapping.saved"
  // Pay Yourself First (Sprint 6)
  | "budget_setup.pyf_target_saved"
  | "pyf.transaction_flagged"
  | "pyf.transaction_unflagged"
  | "pyf.flag_reviewed"
  // Post-setup budget-target edits (/app/settings/budget, Gap 13)
  | "budget_settings.income_updated"
  | "budget_settings.daytoday_updated"
  | "budget_settings.percentages_updated"
  | "budget_settings.categories_updated"
  | "budget_settings.zb_category_added"
  | "budget_settings.zb_category_updated"
  | "budget_settings.zb_category_deleted"
  | "budget_settings.zb_category_deleted_with_remap"
  | "budget_settings.zb_category_deleted_orphaned"
  | "budget_settings.envelope_added"
  | "budget_settings.envelope_updated"
  | "budget_settings.envelope_archived"
  // Bucket → goal/debt links (migration 0099)
  | "method_bucket_link.created"
  | "method_bucket_link.removed"
  // Customer-initiated method change (Sprint 5)
  | "budget_setup.method_changed"
  | "method_change.blocked_by_coach"
  | "budget_setup.restored"
  // Forced restore over coach-removed snapshot buckets (Gap 11)
  | "budget_setup.restored_with_stale_buckets"
  // Existing-user migration (pre-Sprint-1 users without a budget_setup row)
  | "budget_setup.migration_prompted"
  | "budget_setup.migration_initialized"
  // Coach methodology (Sprint 2)
  | "coach.settings.methodology.updated"
  | "coach.client.budget_method.updated"
  | "coach.client.method_change.acknowledged"
  | "coach.custom_method.updated"
  | "coach.custom_method.client_override"
  | "custom_method.mapping.saved"
  // Coach post-approval onboarding checklist
  | "coach.onboarding.dismissed"
  // Legal acceptance (versioned). The corresponding profiles row carries
  // the durable {kind}_accepted_at + {kind}_version columns; this audit
  // entry is the tamper-evident proof of when/what was accepted.
  | "legal.terms_accepted"
  | "legal.privacy_accepted"
  | "legal.coach_agreement_accepted"
  // Household share links
  | "share_link.created"
  | "share_link.revoked"
  // Compound Wrapped public share links (growth WS-14 follow-on)
  | "wrapped_share.created"
  | "wrapped_share.revoked"
  // Account deletion
  | "account_deletion.initiated"
  | "account_deletion.scheduled"
  | "account_deletion.canceled"
  | "account_deletion.completed"
  | "account_deletion.failed"
  // Data export
  | "data_export.requested"
  | "data_export.completed"
  | "data_export.failed"
  | "data_export.downloaded"
  // Subscription / billing
  | "subscription.created"
  | "subscription.updated"
  | "subscription.cancelled"
  | "subscription.cancel_requested"
  | "subscription.paused"
  | "subscription.resumed"
  | "subscription.payment_failed"
  | "subscription.reactivated"
  // Coach's own personal consumer sub auto-cancelled+refunded because their
  // coach plan bundles the app (app/api/webhooks/paddle/route.ts).
  | "subscription.superseded_by_coach_plan"
  // Coach connections
  | "coach.connected"
  | "coach.disconnected"
  | "coach.access_attempt_failed"
  | "coach.code_lookup_failed"
  // Admin actions
  | "admin.view_client"
  | "admin.update_client"
  | "admin.delete_client"
  | "admin.invite_sent"
  | "admin.invite_resent"
  | "admin.summary_email_sent"
  | "admin.feature_flag.create"
  | "admin.feature_flag.toggle"
  | "admin.feature_flag.delete"
  | "admin.plaid_orphan.resolve"
  | "admin.ai_opt_out.toggle"
  // Comp (complimentary) subscription grants — migration 0148,
  // lib/billing/comp.ts. The ONLY sanctioned non-webhook writes to
  // `subscriptions`, so both outcomes (including a REFUSED grant) are logged.
  | "admin.comp.grant"
  | "admin.comp.revoke"
  | "cost_alert.fired"
  // Cron lifecycle — written by the consumer worker's scheduled handler so we
  // can prove the daily cron actually ran (and which sub-tasks succeeded).
  | "cron.daily.started"
  | "cron.daily.completed"
  | "cron.daily.failed"
  // Compound for Coaches
  | "coach.signup"
  | "coach.application_submitted"
  | "coach.application_approved"
  | "coach.application_rejected"
  | "coach.invitation_sent"
  | "coach.invitation_resent"
  | "coach.invitation_accepted"
  | "coach.invitation_rejected"
  | "coach.session_note.created"
  | "coach.session_note.updated"
  | "coach.session_note.deleted"
  | "coach.subscription.checkout_started"
  | "coach.subscription.activated"
  | "coach.subscription.cancelled"
  | "coach.subscription.cancel_requested"
  | "coach.seat_sponsored"
  | "coach.seat_revoked"
  | "coach.seats_lapsed"
  // Coach payments (invoicing — v1 track-only). Money events → hash-chained.
  | "coach.service_saved"
  | "coach.service_archived"
  | "coach.invoice_issued"
  | "coach.invoice_sent"
  | "coach.invoice_paid"
  | "coach.invoice_voided"
  | "coach.accepting_clients_toggled"
  | "coach.avatar.update"
  | "coach.avatar.delete"
  | "coach.brand_logo.update"
  | "coach.brand_logo.delete"
  | "coach.session_nav_pushed"
  | "coach.nudge_sent"
  | "coach.setup_nudge_sent"
  | "coach.activation_reminder_sent"
  | "coach.action_item.created"
  | "coach.action_item.updated"
  | "coach.action_item.dismissed"
  | "coach.action_item.completed"
  | "coach.action_item.reopened"
  | "client.action_item.completed"
  | "client.action_item.reopened"
  | "coach.assignment.created"
  | "coach.assignment.updated"
  | "coach.assignment.dismissed"
  | "client.assignment.completed"
  | "client.assignment.reopened"
  | "client.assignment.note_updated"
  | "coach.slug.claimed"
  | "coach.slug.released"
  | "coach.compliance_export"
  | "coach.message.sent"
  | "coach.goal_proposal.created"
  | "coach.goal_proposal.withdrawn"
  | "client.goal_proposal.accepted"
  | "client.goal_proposal.declined"
  | "coach.cadence.updated"
  | "client.message.sent"
  | "coach.bulk_outreach.sent"
  | "health_score.computed"
  // Web Push subscription lifecycle
  | "push.subscribed"
  | "push.unsubscribed"
  | "ADMIN_coach.suspend"
  | "ADMIN_coach.client_limit_overridden";

export type ResourceType =
  | "household"
  | "account"
  | "transaction"
  | "receipt_inbox"
  | "tax_receipts"
  | "hsa_reimbursable"
  | "budget"
  | "goal"
  | "debt"
  | "transaction_link"
  | "plaid_item"
  | "profile"
  | "user"
  | "category"
  | "category_rule"
  | "category_target"
  | "notification_preferences"
  | "testimonial"
  | "referral"
  | "coach_referral"
  | "net_worth_snapshot"
  | "webhook_event"
  | "sync_job"
  | "data_export"
  | "subscription"
  | "coach_connection"
  | "feature_flag"
  | "plaid_orphaned_item"
  | "cost_alert"
  | "coach_application"
  | "coach_invitation"
  | "session_note"
  | "coach_subscription"
  | "coach_profile"
  | "coach_onboarding_progress"
  | "client"
  | "share_link"
  | "wrapped_share"
  | "active_session"
  | "recurring_override"
  | "transfer_pair"
  | "coach_action_item"
  | "coach_assignment"
  | "planned_event"
  | "cron_run"
  | "budget_setup"
  | "coach_settings"
  | "coach_connection"
  | "zero_based_transaction_mapping"
  | "envelope_transaction_mapping"
  | "merchant_automap_override"
  | "method_bucket_target_link"
  | "method_category_link"
  | "fifty_thirty_twenty_mapping"
  | "custom_method_template"
  | "custom_method_mapping"
  | "custom_method_client_setup"
  | "sponsored_seat"
  | "coach_service"
  | "coach_invoice";

export interface AuditEntry {
  userId: string | null;
  action: AuditAction;
  resourceType?: ResourceType;
  resourceId?: string;
  success?: boolean;
  metadata?: Json;
}

function extractRequestContext(req: NextRequest | null): { ip: string | null; userAgent: string | null } {
  if (!req) return { ip: null, userAgent: null };
  const ip =
    req.headers.get("cf-connecting-ip") ??
    req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ??
    null;
  const userAgent = req.headers.get("user-agent") ?? null;
  return { ip, userAgent };
}

// ── Tamper-evident hash chain ────────────────────────────────────────────────
//
// Each audit row carries a `row_hash` computed from its canonical payload +
// the previous row's hash. Silent deletion or in-place edit of any historical
// row breaks the chain on every subsequent row, so an auditor can re-derive
// hashes and detect tampering.
//
// Read-then-write isn't strictly serializable on D1, so two concurrent inserts
// may share the same prev_hash and form a branch. That's still tamper-evident
// (the branch is detectable as not reconciling); we just don't get a single
// total order. Acceptable for an audit log of human + low-frequency events.

const HEX = (b: Uint8Array) => Array.from(b).map((x) => x.toString(16).padStart(2, "0")).join("");
const GENESIS_HASH = "0".repeat(64);

async function sha256Hex(input: string): Promise<string> {
  const bytes = new TextEncoder().encode(input);
  const hash = await crypto.subtle.digest("SHA-256", bytes);
  return HEX(new Uint8Array(hash));
}

/**
 * Compose the canonical row payload that gets hashed. Stable across runs and
 * languages — sorted-key JSON of the durable fields, joined to prev_hash.
 */
function canonicalRowPayload(row: {
  id:            string;
  user_id:       string | null;
  action:        string;
  resource_type: string | null;
  resource_id:   string | null;
  success:       number;
  metadata:      string;
  created_at:    string;
}): string {
  // Use a fixed key order so a reader can re-derive the hash exactly.
  return JSON.stringify({
    id:            row.id,
    user_id:       row.user_id,
    action:        row.action,
    resource_type: row.resource_type,
    resource_id:   row.resource_id,
    success:       row.success,
    metadata:      row.metadata,
    created_at:    row.created_at,
  });
}

/** Compute row_hash = SHA-256(canonical_payload + prev_hash). */
async function computeRowHash(
  row: Parameters<typeof canonicalRowPayload>[0],
  prevHash: string,
): Promise<string> {
  return sha256Hex(canonicalRowPayload(row) + prevHash);
}

interface AuditEnv {
  DB_AUDIT: {
    prepare: (sql: string) => {
      bind: (...p: unknown[]) => {
        first: <T>() => Promise<T | null>;
        run:   () => Promise<unknown>;
        all:   <T>() => Promise<{ results?: T[] }>;
      };
    };
  };
}

/** Fetch the most recent row's hash, or the genesis hash if the log is empty. */
async function readLastHash(env: AuditEnv): Promise<string> {
  const row = await env.DB_AUDIT
    .prepare("SELECT row_hash FROM audit_log WHERE row_hash IS NOT NULL ORDER BY created_at DESC LIMIT 1")
    .bind()
    .first<{ row_hash: string }>();
  return row?.row_hash ?? GENESIS_HASH;
}

/**
 * Direct entry point for callers that already have IP / UA in hand and
 * can't (or shouldn't) use the request-store path. The anomaly detector
 * uses this — it gets IP/UA from the failing caller as args. Same
 * tamper-evident hash chain as the other writers.
 */
export async function writeAuditWithContext(
  entry:     AuditEntry,
  ip:        string | null,
  userAgent: string | null,
): Promise<void> {
  try {
    await insertAuditRow(entry, ip, userAgent);
  } catch (err) {
    // Never let an audit failure break the primary operation, but surface to
    // Sentry so a DB outage or hash-chain bug doesn't go undetected.
    logger.error("audit_write_failed", { err, action: entry.action });
  }
}

/** Shared writer used by both writeAuditLog and auditAction. */
async function insertAuditRow(
  entry: AuditEntry,
  ip: string | null,
  userAgent: string | null,
): Promise<void> {
  const env = await getEnvAsync() as unknown as AuditEnv;
  const id         = crypto.randomUUID();
  const created_at = new Date().toISOString();
  const metadata   = JSON.stringify(entry.metadata ?? {});
  const success    = entry.success === false ? 0 : 1;

  const prevHash = await readLastHash(env);
  const rowHash  = await computeRowHash(
    {
      id,
      user_id:       entry.userId,
      action:        entry.action,
      resource_type: entry.resourceType ?? null,
      resource_id:   entry.resourceId ?? null,
      success,
      metadata,
      created_at,
    },
    prevHash,
  );

  await env.DB_AUDIT
    .prepare(
      `INSERT INTO audit_log
         (id, user_id, action, resource_type, resource_id,
          ip_address, user_agent, success, metadata,
          created_at, prev_hash, row_hash)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(
      id,
      entry.userId,
      entry.action,
      entry.resourceType ?? null,
      entry.resourceId ?? null,
      ip,
      userAgent,
      success,
      metadata,
      created_at,
      prevHash,
      rowHash,
    )
    .run();
}

export async function writeAuditLog(
  req: NextRequest | null,
  entry: AuditEntry,
): Promise<void> {
  try {
    const { ip, userAgent } = extractRequestContext(req);
    await insertAuditRow(entry, ip, userAgent);
  } catch (err) {
    // Never let audit failure break the primary operation, but surface to
    // Sentry so a DB outage or hash-chain bug doesn't go undetected.
    logger.error("audit_write_failed", { err, action: entry.action });
  }
}

/**
 * Convenience wrapper for server actions + page renders. In Next ≥ 13.4,
 * `headers()` works in any server-side context including server actions, so
 * we can capture IP + user-agent here without needing to thread NextRequest
 * around. Falls through to null if `headers()` isn't available (e.g. when
 * called from a background queue handler).
 */
export async function auditAction(entry: AuditEntry): Promise<void> {
  try {
    const { headers } = await import("next/headers");
    const h = await headers();
    const ip =
      h.get("cf-connecting-ip") ??
      h.get("x-forwarded-for")?.split(",")[0]?.trim() ??
      null;
    const userAgent = h.get("user-agent") ?? null;
    await insertAuditRow(entry, ip, userAgent);
  } catch {
    // `next/headers` throws when called outside a request context (cron,
    // queue consumer, etc.). Fall through to the request-less writer.
    return writeAuditLog(null, entry);
  }
}

/** A hash-chained audit row, as read back for verification. */
export interface AuditChainRow {
  id:            string;
  user_id:       string | null;
  action:        string;
  resource_type: string | null;
  resource_id:   string | null;
  success:       number;
  metadata:      string;
  created_at:    string;
  prev_hash:     string;
  row_hash:      string;
}

/** Columns needed to verify the chain — hoisted so the cron + Next paths agree. */
export const AUDIT_CHAIN_COLUMNS =
  "id, user_id, action, resource_type, resource_id, success, metadata, created_at, prev_hash, row_hash";

/**
 * Pure chain verifier over an already-fetched, created_at-ASC window of rows.
 * No env dependency, so it's safe to call from the consumer-worker cron (which
 * has no Next.js Cloudflare context) as well as from a request-context script.
 * Returns the list of broken-chain row ids — empty means intact.
 *
 * A row is intact iff:
 *   1. row_hash = SHA256(canonical_payload + prev_hash)   — per-row link
 *   2. prev_hash resolves to SOME surviving row's row_hash, the genesis hash,
 *      or the window-boundary anchor (see below).
 *
 * Membership, not order. `created_at` is NOT a reliable total order: D1's
 * read-then-write isn't serializable, so two near-simultaneous inserts can
 * commit in an order that inverts their timestamps — the row with the EARLIER
 * created_at may have chained off the row with the LATER created_at (observed
 * with concurrent `plaid.webhook_received` rows milliseconds apart). A single
 * created_at-ASC pass that required each prev_hash to belong to an *already
 * scanned* row would false-flag the earlier-timestamped descendant as orphaned.
 * So we first gather every row_hash in the window, then require each prev_hash
 * to resolve to some member of that set. This keeps the chain a branching DAG
 * (which it has always been) and removes the concurrency false positive.
 *
 * Still tamper-evident:
 *   - in-place edit  → rule 1: recomputed row_hash != stored row_hash.
 *   - row deletion   → rule 2: a descendant's prev_hash no longer resolves to
 *                      any surviving row_hash. (Deleting a leaf row with no
 *                      descendants is undetectable here — inherent to a hash
 *                      chain, unchanged from the prior implementation.)
 * It deliberately does NOT detect pure reordering — consistent with the
 * documented branching-DAG model; created_at can't establish a total order.
 *
 * Documented breaks: a reviewed (id, prev_hash) pair in
 * lib/audit-known-breaks.ts is forgiven for rule 2 ONLY (a deleted parent, e.g.
 * a GDPR erasure). Rule 1 edits are never forgiven, and any orphan not in the
 * registry still fires — so the chain stays tamper-evident while the daily cron
 * stops false-alarming on an already-investigated, accepted break.
 *
 * Window boundary: once the daily archive deletes rows >90d old, the earliest
 * surviving row's prev_hash points at an archived (deleted) row. Archival cuts
 * on created_at, so the boundary row is the created_at-earliest — rows[0]. We
 * seed its prev_hash as known so it isn't a false positive — the durable record
 * of archived rows is the R2 NDJSON, not D1. Interior tampering is still caught.
 */
export async function verifyAuditChainRows(
  rows: AuditChainRow[],
): Promise<{ ok: boolean; broken: string[] }> {
  const broken: string[] = [];

  // Pass 1: collect every hash reachable as a valid predecessor — genesis, the
  // archived-window boundary, and every row_hash present in the window.
  const present = new Set<string>([GENESIS_HASH]);
  if (rows.length > 0) present.add(rows[0]!.prev_hash);
  for (const row of rows) present.add(row.row_hash);

  // Pass 2: per-row content link (rule 1) + predecessor membership (rule 2).
  for (const row of rows) {
    const recomputed = await computeRowHash(
      {
        id:            row.id,
        user_id:       row.user_id,
        action:        row.action,
        resource_type: row.resource_type,
        resource_id:   row.resource_id,
        success:       row.success,
        metadata:      row.metadata,
        created_at:    row.created_at,
      },
      row.prev_hash,
    );
    if (recomputed !== row.row_hash) {
      // Rule 1 (content edit) is NEVER forgiven — not even for a documented
      // break. An in-place edit of an orphan must still fire.
      broken.push(row.id);
    } else if (!present.has(row.prev_hash)) {
      // prev_hash refers to no surviving row and isn't the boundary/genesis —
      // a descendant of a deleted row. Forgive ONLY if this exact
      // (id, prev_hash) pair is a reviewed, documented break (e.g. a GDPR
      // erasure that removed the parent). Any other orphan still fires.
      if (!isDocumentedChainBreak(row.id, row.prev_hash)) {
        broken.push(row.id);
      }
    }
  }
  return { ok: broken.length === 0, broken };
}

/**
 * Verify the integrity of a window of the audit log from a request context.
 * Read-only — safe to run any time. The consumer-worker cron uses
 * verifyAuditChainRows directly against its DB_AUDIT binding instead.
 */
export async function verifyAuditChain(limit = 10_000): Promise<{ ok: boolean; broken: string[] }> {
  const env = await getEnvAsync() as unknown as AuditEnv & {
    DB_AUDIT: { prepare: (sql: string) => { bind: (...p: unknown[]) => { all: <T>() => Promise<{ results?: T[] }> } } };
  };
  const { results = [] } = await env.DB_AUDIT
    .prepare(
      `SELECT ${AUDIT_CHAIN_COLUMNS}
       FROM audit_log
       WHERE row_hash IS NOT NULL
       ORDER BY created_at ASC
       LIMIT ?`,
    )
    .bind(limit)
    .all<AuditChainRow>();

  return verifyAuditChainRows(results);
}

// ── External chain anchoring ─────────────────────────────────────────────────
//
// The in-DB hash chain is tamper-EVIDENT: an interior edit or a deleted parent
// is caught on re-verification. But a determined insider with write access to
// compound-audit could rewrite the WHOLE table into a fresh, internally
// consistent chain — which `verifyAuditChainRows` would happily accept. The
// defense is to pin the chain HEAD outside the database: each day we write the
// current head row_hash to R2 as a self-chained "anchor". On verification we
// re-check that every recently-anchored head still resolves to a live row — a
// whole-DB rewrite produces different hashes, so a pinned head vanishes and the
// tamper is detected. (Protect the R2 anchor objects with bucket object-lock +
// least-privilege access for the full guarantee.)

const ANCHOR_PREFIX = "audit-anchors/";

export interface AuditAnchor {
  /** YYYY-MM-DD (UTC) — one anchor per day; the object key is derived from it. */
  date:           string;
  /** Most-recent audit_log row_hash at anchor time (GENESIS if the log is empty). */
  head:           string;
  /** Total audit_log rows at anchor time (context for an investigator). */
  count:          number;
  /** SHA-256 of the previous (strictly-earlier-dated) anchor — chains the anchor series itself. */
  prevAnchorHash: string;
  /** ISO timestamp the anchor was written. */
  createdAt:      string;
}

export interface AnchorBreak {
  date:   string;
  reason: "head_missing" | "anchor_chain_break";
}

/** Minimal structural bindings so the anchor helpers run in the consumer-worker
 *  cron (no getCloudflareContext) and are trivially mockable in tests. */
interface AnchorDb {
  prepare: (sql: string) => { bind: (...p: unknown[]) => { first: <T>() => Promise<T | null> } };
}
interface AnchorR2 {
  get:  (key: string) => Promise<{ text: () => Promise<string> } | null>;
  put:  (key: string, value: string) => Promise<unknown>;
  list: (opts: { prefix: string }) => Promise<{ objects: Array<{ key: string }> }>;
}

/** Canonical (stable-key-order) serialization that an anchor's hash is taken over. */
function anchorCanonical(a: AuditAnchor): string {
  return JSON.stringify({
    date:           a.date,
    head:           a.head,
    count:          a.count,
    prevAnchorHash: a.prevAnchorHash,
    createdAt:      a.createdAt,
  });
}

export async function hashAuditAnchor(a: AuditAnchor): Promise<string> {
  return sha256Hex(anchorCanonical(a));
}

/** Read the most recent anchors (oldest→newest), bounded. Skips corrupt files. */
export async function readRecentAnchors(r2: AnchorR2, limit = 14): Promise<AuditAnchor[]> {
  const listing = await r2.list({ prefix: ANCHOR_PREFIX });
  // Keys are `audit-anchors/YYYY-MM-DD.json` — lexical sort == chronological.
  const keys = listing.objects.map((o) => o.key).sort().slice(-limit);
  const out: AuditAnchor[] = [];
  for (const key of keys) {
    const obj = await r2.get(key);
    if (!obj) continue;
    try { out.push(JSON.parse(await obj.text()) as AuditAnchor); } catch { /* skip corrupt anchor */ }
  }
  return out;
}

async function currentHead(db: AnchorDb): Promise<string> {
  const row = await db
    .prepare("SELECT row_hash FROM audit_log WHERE row_hash IS NOT NULL ORDER BY created_at DESC LIMIT 1")
    .bind()
    .first<{ row_hash: string }>();
  return row?.row_hash ?? GENESIS_HASH;
}

/** Record today's anchor: pins the current head, chained to the prior anchor.
 *  Idempotent per day — a re-run overwrites today's object with the latest head
 *  and still links to the strictly-earlier-dated anchor (so re-runs don't break
 *  the anchor chain). */
export async function writeAuditAnchor(
  db: AnchorDb, r2: AnchorR2, dateUtc: string, nowIso: string,
): Promise<AuditAnchor> {
  const key = `${ANCHOR_PREFIX}${dateUtc}.json`;

  // WRITE-ONCE. Anchors live in an object-locked R2 bucket with INDEFINITE
  // retention, so an existing object can NEVER be overwritten — a re-PUT would
  // fail. The first anchor of the day is authoritative; rows added later that
  // day are pinned by tomorrow's anchor. So if today's anchor already exists,
  // return it unchanged rather than attempting a (doomed) overwrite.
  const existing = await r2.get(key);
  if (existing) {
    return JSON.parse(await existing.text()) as AuditAnchor;
  }

  const head = await currentHead(db);
  const countRow = await db.prepare("SELECT COUNT(*) AS n FROM audit_log").bind().first<{ n: number }>();
  const recent = await readRecentAnchors(r2, 4);
  // Link to the latest anchor STRICTLY BEFORE today (write-once means there's no
  // same-day prior version to mislink to).
  const prev = [...recent].reverse().find((a) => a.date < dateUtc) ?? null;
  const prevAnchorHash = prev ? await hashAuditAnchor(prev) : GENESIS_HASH;

  const anchor: AuditAnchor = { date: dateUtc, head, count: countRow?.n ?? 0, prevAnchorHash, createdAt: nowIso };
  await r2.put(key, anchorCanonical(anchor));
  return anchor;
}

/**
 * Verify external anchors against the live chain:
 *   1. Anchor-series link — each anchor's prevAnchorHash equals the hash of the
 *      immediately-preceding existing anchor (detects edited/deleted anchors).
 *   2. Head presence — every anchored head (still within the hot window) must
 *      resolve to a live audit_log row. A whole-DB rewrite re-chains with
 *      different hashes, so a pinned head disappears → tamper detected.
 * Heads older than retention (archived out of D1) are skipped here.
 */
export async function verifyAuditAnchors(
  db: AnchorDb, anchors: AuditAnchor[],
): Promise<{ ok: boolean; broken: AnchorBreak[] }> {
  const broken: AnchorBreak[] = [];

  for (let i = 1; i < anchors.length; i++) {
    const expectedPrev = await hashAuditAnchor(anchors[i - 1]!);
    if (anchors[i]!.prevAnchorHash !== expectedPrev) {
      broken.push({ date: anchors[i]!.date, reason: "anchor_chain_break" });
    }
  }

  for (const a of anchors) {
    if (a.head === GENESIS_HASH) continue; // empty-log anchor — nothing to resolve
    const present = await db
      .prepare("SELECT 1 AS ok FROM audit_log WHERE row_hash = ? LIMIT 1")
      .bind(a.head)
      .first<{ ok: number }>();
    if (!present) broken.push({ date: a.date, reason: "head_missing" });
  }

  return { ok: broken.length === 0, broken };
}
