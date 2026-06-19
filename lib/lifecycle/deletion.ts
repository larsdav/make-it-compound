/**
 * Account-deletion lifecycle helpers.
 *
 *   • scheduleDeletion(userId)  — mark grace window + revoke sessions + email
 *   • cancelDeletion(userId)    — clear grace fields if still within window
 *   • hardDeleteUser(userId)    — sequential wrapper (admin tooling)
 *   • Step functions exported individually so the AccountDeletionWorkflow
 *     can drive each phase as a durable step.
 *
 * Every step is idempotent: missing rows / sessions / Plaid items are not
 * errors. The Workflow relies on this to retry safely after partial failure.
 */

import { createAdminClient } from "@/lib/auth/admin";
import { ledgerForUser } from "@/lib/db/ledger";
import { getEnvAsync } from "@/lib/cf-context";
import { revokeAllUserPlaidItems } from "@/lib/plaid/revoke";
import { getBillingProvider } from "@/lib/billing";
import { sendDeletionScheduledEmail, sendDeletionCompletedEmail } from "@/lib/email";
import { auditAction } from "@/lib/audit";
import { invalidateProfileCache } from "@/lib/subscription";
import { DELETION_GRACE_PERIOD_MS } from "@/schemas/domain/lifecycle";
import { logger } from "@/lib/log";

const log = logger.child({ module: "lifecycle.deletion" });

// ── scheduleDeletion ─────────────────────────────────────────────────────────

export interface ScheduleDeletionResult {
  ok:               boolean;
  scheduledAt:      string;
  alreadyScheduled: boolean;
}

export async function scheduleDeletion(userId: string, email: string): Promise<ScheduleDeletionResult> {
  const env = await getEnvAsync();
  const admin = createAdminClient();

  const existing = await env.DB_CORE
    .prepare("SELECT deletion_scheduled_at, preferred_timezone FROM profiles WHERE id = ? LIMIT 1")
    .bind(userId)
    .first<{ deletion_scheduled_at: string | null; preferred_timezone: string | null }>();

  if (existing?.deletion_scheduled_at && new Date(existing.deletion_scheduled_at).getTime() > Date.now()) {
    return { ok: true, scheduledAt: existing.deletion_scheduled_at, alreadyScheduled: true };
  }

  const now = new Date();
  const scheduledAt = new Date(now.getTime() + DELETION_GRACE_PERIOD_MS).toISOString();

  try {
    await env.DB_CORE
      .prepare(
        `UPDATE profiles SET
           deletion_requested_at = ?,
           deletion_scheduled_at = ?,
           updated_at            = strftime('%Y-%m-%dT%H:%M:%fZ','now')
         WHERE id = ?`,
      )
      .bind(now.toISOString(), scheduledAt, userId)
      .run();
  } catch (err) {
    throw new Error(`scheduleDeletion update failed: ${err instanceof Error ? err.message : String(err)}`);
  }

  // Bust the cached profile so the middleware deletion gate sees the new
  // deletion_scheduled_at on the next request rather than up to 30s later.
  await invalidateProfileCache(env.KV_CACHE, userId);

  await admin.auth.admin.signOut(userId, "global").catch((err) => {
    log.warn("sign_out_failed_during_schedule", { err, userId });
  });

  void auditAction({
    userId,
    action:       "account_deletion.scheduled",
    resourceType: "user",
    resourceId:   userId,
    success:      true,
    metadata:     { scheduled_at: scheduledAt },
  });

  void sendDeletionScheduledEmail(email, scheduledAt, existing?.preferred_timezone ?? "UTC").catch((err) => {
    log.error("confirmation_email_failed", { err });
  });

  return { ok: true, scheduledAt, alreadyScheduled: false };
}

// ── cancelDeletion ───────────────────────────────────────────────────────────

export interface CancelDeletionResult {
  ok:     boolean;
  reason?: "not_scheduled" | "grace_period_expired";
}

export async function cancelDeletion(userId: string): Promise<CancelDeletionResult> {
  const env = await getEnvAsync();

  const existing = await env.DB_CORE
    .prepare("SELECT deletion_scheduled_at FROM profiles WHERE id = ? LIMIT 1")
    .bind(userId)
    .first<{ deletion_scheduled_at: string | null }>();

  if (!existing?.deletion_scheduled_at) {
    return { ok: false, reason: "not_scheduled" };
  }
  if (new Date(existing.deletion_scheduled_at).getTime() <= Date.now()) {
    return { ok: false, reason: "grace_period_expired" };
  }

  try {
    await env.DB_CORE
      .prepare(
        `UPDATE profiles SET
           deletion_requested_at = NULL,
           deletion_scheduled_at = NULL,
           updated_at            = strftime('%Y-%m-%dT%H:%M:%fZ','now')
         WHERE id = ?`,
      )
      .bind(userId)
      .run();
  } catch (err) {
    throw new Error(`cancelDeletion update failed: ${err instanceof Error ? err.message : String(err)}`);
  }

  // Bust the cached profile so the user isn't bounced to the deletion-
  // scheduled page for up to 30s after cancelling.
  await invalidateProfileCache(env.KV_CACHE, userId);

  void auditAction({
    userId,
    action:       "account_deletion.canceled",
    resourceType: "user",
    resourceId:   userId,
    success:      true,
  });

  return { ok: true };
}

// ── Deletion step functions ──────────────────────────────────────────────────
//
// Each function below corresponds to one durable step in
// AccountDeletionWorkflow. They are exported so the workflow's per-step
// dispatch endpoint (/api/internal/account-deletion/step) can call them
// individually, and so the sequential hardDeleteUser() wrapper can reuse
// them.
//
// CONTRACT: every step is idempotent and safe to call N times. The wrapper
// + the workflow both rely on this for retry semantics.

export interface LookupResult {
  exists: boolean;
  email:  string | null;
}

/** Step 1: look up auth user. Read-only. */
export async function lookupAuthUserForDeletion(userId: string): Promise<LookupResult> {
  const admin = createAdminClient();
  const { data } = await admin.auth.admin.getUserById(userId);
  if (!data?.user) return { exists: false, email: null };
  return { exists: true, email: data.user.email ?? null };
}

/** Step 2: revoke every Plaid item. Idempotent — already-disconnected items skipped. */
export async function revokePlaidForUser(userId: string): Promise<{ revoked: number; failed: number }> {
  const r = await revokeAllUserPlaidItems(userId, "account_deletion");
  return { revoked: r.revoked, failed: r.failed };
}

/**
 * Step 2b: cancel any live processor subscription IMMEDIATELY, BEFORE the local
 * `billing_subscription_ref` is wiped by deleteUserD1Rows.
 *
 * WHY THIS EXISTS: account deletion previously revoked Plaid and wiped the
 * `subscriptions` row but never told the billing processor to stop charging.
 * The processor kept billing the card; re-signing up then created a SECOND live
 * subscription — the user saw a double bill (2026-06-17 incident). Cancellation
 * MUST happen here, while we still hold the ref, and immediately (the user is
 * being hard-deleted — there is no period-end grace to honor).
 *
 * The user may hold a consumer sub (`subscriptions.user_id`) AND a coach sub
 * (`coach_subscriptions.coach_id` = the same id), so both are cancelled.
 *
 * Idempotency / failure policy (mirrors revokePlaidForUser):
 *   • No ref (no sub, already-cancelled, or pre-launch with billing unconfigured)
 *     → nothing to do.
 *   • Provider cancel is itself idempotent (already-cancelled / 404 → no-op).
 *   • A genuine processor failure on a live ref THROWS so the workflow step
 *     retries and never proceeds to wipe the ref while the processor still bills.
 *   • If billing is entirely unconfigured (getBillingProvider throws) yet a ref
 *     exists, we log loudly and skip rather than permanently brick the deletion
 *     — a configured prod always has the provider; this guards pre-launch/dev.
 */
export async function cancelBillingForUser(userId: string): Promise<{ cancelled: number; skipped: number }> {
  const env = await getEnvAsync();

  const [consumer, coach] = await Promise.all([
    env.DB_CORE
      .prepare("SELECT billing_subscription_ref FROM subscriptions WHERE user_id = ? AND status != 'cancelled' LIMIT 1")
      .bind(userId)
      .first<{ billing_subscription_ref: string | null }>(),
    env.DB_CORE
      .prepare("SELECT billing_subscription_ref FROM coach_subscriptions WHERE coach_id = ? AND status != 'cancelled' LIMIT 1")
      .bind(userId)
      .first<{ billing_subscription_ref: string | null }>(),
  ]);

  const refs = [consumer?.billing_subscription_ref, coach?.billing_subscription_ref].filter(
    (r): r is string => typeof r === "string" && r.length > 0,
  );
  if (refs.length === 0) return { cancelled: 0, skipped: 0 };

  let provider: ReturnType<typeof getBillingProvider>;
  try {
    provider = getBillingProvider();
  } catch (err) {
    // Billing not configured but a ref exists — don't brick deletion. Loud log
    // so ops can cancel the orphaned subscription by hand.
    log.error("cancel_billing_provider_unconfigured", { userId, refs, err });
    return { cancelled: 0, skipped: refs.length };
  }

  let cancelled = 0;
  for (const ref of refs) {
    await provider.cancelImmediately(ref);
    cancelled++;
  }
  log.info("cancel_billing_done", { userId, cancelled });
  return { cancelled, skipped: 0 };
}

/** Step 3: no-op — transaction Vectorize pipeline removed. */
export async function deleteUserVectorizeEmbeddings(_userId: string): Promise<{ count: number }> {
  return { count: 0 };
}

/** Step 4: sign out every session. Idempotent. */
export async function signOutUserSessions(userId: string): Promise<void> {
  const admin = createAdminClient();
  await admin.auth.admin.signOut(userId, "global").catch((err) => {
    log.warn("sign_out_failed", { err, userId });
  });
}

/** Step 5: delete user-owned rows across D1 dbs. compound-core cascade does the bulk.
 *
 *  Throws on any per-DB failure so the calling Workflow step's retry kicks in.
 *  A previous version used Promise.allSettled + a swallowing try/catch, which
 *  let the workflow proceed to delete the Supabase auth user while ledger /
 *  sessions rows were still present — silent data leak with no audit trail.
 */
export async function deleteUserD1Rows(userId: string): Promise<void> {
  const env = await getEnvAsync();
  // compound-core: a single DELETE FROM profiles cascades to every owned core
  // table (FK ON DELETE CASCADE, enforced by D1). compound-ledger and
  // compound-sessions are SEPARATE databases — no cross-DB cascade reaches
  // them — so every user-referencing table there must be wiped explicitly.
  // The user may be EITHER the coach or the client on the sessions tables, so
  // each predicate matches both roles. Keep this list in sync with
  // src/db/schema/sessions.sql: every table keyed on a user id belongs here,
  // or its rows (incl. coach↔client message content + financial proposals)
  // leak past account deletion.
  // compound-ledger is a separate DB with NO cross-DB cascade (see
  // ledger.sql header) — EVERY user-keyed ledger table must be wiped
  // explicitly here, or its rows (financial aggregates, transfer linkage,
  // investment holdings) leak past account deletion. Keep this set in sync
  // with the user_id-keyed tables in src/db/schema/ledger.sql.
  // (transactions_fts self-cleans via the transactions AFTER DELETE trigger.)
  const ledger = ledgerForUser(userId, env);
  const ops: Array<{ label: string; run: () => Promise<unknown> }> = [
    { label: "core.profiles",            run: () => env.DB_CORE.prepare("DELETE FROM profiles WHERE id = ?").bind(userId).run() },
    { label: "ledger.transactions",      run: () => ledger.prepare("DELETE FROM transactions WHERE user_id = ?").bind(userId).run() },
    { label: "ledger.transaction_monthly_summary", run: () => ledger.prepare("DELETE FROM transaction_monthly_summary WHERE user_id = ?").bind(userId).run() },
    { label: "ledger.transfer_pairs",    run: () => ledger.prepare("DELETE FROM transfer_pairs WHERE user_id = ?").bind(userId).run() },
    { label: "ledger.account_holdings",  run: () => ledger.prepare("DELETE FROM account_holdings WHERE user_id = ?").bind(userId).run() },
    { label: "sessions.session_notes",   run: () => env.DB_SESSIONS.prepare("DELETE FROM session_notes WHERE coach_id = ? OR client_id = ?").bind(userId, userId).run() },
    { label: "sessions.client_invitations", run: () => env.DB_SESSIONS.prepare("DELETE FROM client_invitations WHERE coach_id = ? OR accepted_by_user_id = ?").bind(userId, userId).run() },
    { label: "sessions.coach_action_items",     run: () => env.DB_SESSIONS.prepare("DELETE FROM coach_action_items WHERE coach_id = ? OR client_id = ?").bind(userId, userId).run() },
    { label: "sessions.coach_messages",         run: () => env.DB_SESSIONS.prepare("DELETE FROM coach_messages WHERE coach_id = ? OR client_id = ?").bind(userId, userId).run() },
    { label: "sessions.coach_goal_proposals",   run: () => env.DB_SESSIONS.prepare("DELETE FROM coach_goal_proposals WHERE coach_id = ? OR client_id = ?").bind(userId, userId).run() },
    { label: "sessions.coach_meeting_cadences", run: () => env.DB_SESSIONS.prepare("DELETE FROM coach_meeting_cadences WHERE coach_id = ? OR client_id = ?").bind(userId, userId).run() },
  ];

  const results = await Promise.allSettled(ops.map((o) => o.run()));
  const failures = results
    .map((r, i) => ({ r, label: ops[i]!.label }))
    .filter((x): x is { r: PromiseRejectedResult; label: string } => x.r.status === "rejected");

  if (failures.length > 0) {
    const summary = failures
      .map(({ label, r }) => `${label}: ${r.reason instanceof Error ? r.reason.message : String(r.reason)}`)
      .join("; ");
    log.error("d1_wipe_failed", { summary });
    throw new Error(`deleteUserD1Rows failed: ${summary}`);
  }
}

/** Step 6: delete the Supabase auth user. Treats not-found as success (idempotent). */
export async function deleteAuthUserAndAudit(userId: string, email: string | null): Promise<{ idempotent: boolean }> {
  const admin = createAdminClient();
  const { error } = await admin.auth.admin.deleteUser(userId);

  if (error) {
    if (/not.?found|no rows|user_not_found/i.test(error.message)) {
      void auditAction({
        userId: null,
        action: "account_deletion.completed",
        resourceType: "user",
        resourceId:   userId,
        success:      true,
        metadata:     { idempotent: true, deleted_user_id: userId },
      });
      return { idempotent: true };
    }
    void auditAction({
      userId,
      action:       "account_deletion.failed",
      resourceType: "user",
      resourceId:   userId,
      success:      false,
      metadata:     { reason: error.message },
    });
    throw new Error(`deleteAuthUser failed: ${error.message}`);
  }

  void auditAction({
    userId: null,
    action: "account_deletion.completed",
    resourceType: "user",
    resourceId:   userId,
    success:      true,
    metadata:     { deleted_user_id: userId, email },
  });
  return { idempotent: false };
}

/** Step 7: final confirmation email. Best-effort. */
export async function sendDeletionCompletedNotification(email: string | null): Promise<void> {
  if (!email) return;
  await sendDeletionCompletedEmail(email).catch((err) => {
    log.error("completion_email_failed", { err });
  });
}

// ── hardDeleteUser ───────────────────────────────────────────────────────────

export interface HardDeleteResult {
  ok:                boolean;
  reason?:           "user_not_found";
  plaidItemsRevoked: number;
  plaidItemsFailed:  number;
}

/**
 * Sequential wrapper used by admin tooling. Each step throws on failure so
 * a partial revocation or DB wipe never reaches the auth-user delete (which
 * would orphan rows + leave Plaid billing for a user that no longer exists).
 *
 * Prefer the AccountDeletionWorkflow path for production cron use — it has
 * per-step durable retry. This wrapper is for ad-hoc ops only.
 */
export async function hardDeleteUser(userId: string): Promise<HardDeleteResult> {
  const lookup = await lookupAuthUserForDeletion(userId);
  if (!lookup.exists) {
    return { ok: true, reason: "user_not_found", plaidItemsRevoked: 0, plaidItemsFailed: 0 };
  }

  const revoke = await revokePlaidForUser(userId);
  if (revoke.failed > 0) {
    // Stop before touching Supabase identity — any failed Plaid revocation
    // means we'd be deleting the user record while Plaid keeps billing for
    // their Items. Caller can re-run; revokeAllUserPlaidItems is idempotent
    // (already-disconnected items are skipped).
    throw new Error(
      `hardDeleteUser aborted: ${revoke.failed} Plaid item(s) failed to revoke for user ${userId}. ` +
      `Resolve at /admin/orphaned-items and rerun.`,
    );
  }
  // Cancel any live processor subscription BEFORE deleteUserD1Rows wipes the
  // ref — otherwise the processor keeps billing a user that no longer exists.
  await cancelBillingForUser(userId);
  await deleteUserVectorizeEmbeddings(userId);
  await signOutUserSessions(userId);
  await deleteUserD1Rows(userId);
  await deleteAuthUserAndAudit(userId, lookup.email);
  await sendDeletionCompletedNotification(lookup.email);

  return { ok: true, plaidItemsRevoked: revoke.revoked, plaidItemsFailed: revoke.failed };
}

// ── findDueDeletions ─────────────────────────────────────────────────────────

export async function findDueDeletions(limit = 50): Promise<string[]> {
  const env = await getEnvAsync();
  try {
    const { results } = await env.DB_CORE
      .prepare(
        `SELECT id FROM profiles
         WHERE deletion_scheduled_at IS NOT NULL
           AND deletion_scheduled_at < ?
         LIMIT ?`,
      )
      .bind(new Date().toISOString(), limit)
      .all<{ id: string }>();
    return (results ?? []).map((r) => r.id);
  } catch (err) {
    throw new Error(`findDueDeletions failed: ${err instanceof Error ? err.message : String(err)}`);
  }
}
