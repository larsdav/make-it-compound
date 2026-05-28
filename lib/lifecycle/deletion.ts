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
import { getEnvAsync } from "@/lib/cf-context";
import { revokeAllUserPlaidItems } from "@/lib/plaid/revoke";
import { sendDeletionScheduledEmail, sendDeletionCompletedEmail } from "@/lib/email";
import { auditAction } from "@/lib/audit";
import { DELETION_GRACE_PERIOD_MS } from "@/schemas/domain/lifecycle";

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
    .prepare("SELECT deletion_scheduled_at FROM profiles WHERE id = ? LIMIT 1")
    .bind(userId)
    .first<{ deletion_scheduled_at: string | null }>();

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

  await admin.auth.admin.signOut(userId, "global").catch(() => {});

  void auditAction({
    userId,
    action:       "account_deletion.scheduled",
    resourceType: "user",
    resourceId:   userId,
    success:      true,
    metadata:     { scheduled_at: scheduledAt },
  });

  void sendDeletionScheduledEmail(email, scheduledAt).catch((err) => {
    console.error("[deletion] confirmation email failed:", err instanceof Error ? err.message : err);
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

/** Step 3: delete the user's transaction embeddings from Vectorize. Best-effort. */
export async function deleteUserVectorizeEmbeddings(userId: string): Promise<{ count: number }> {
  try {
    const env = await getEnvAsync();
    const { results } = await env.DB_LEDGER
      .prepare("SELECT id FROM transactions WHERE user_id = ?")
      .bind(userId)
      .all<{ id: string }>();
    const ids = (results ?? []).map((r) => r.id);
    if (ids.length === 0) return { count: 0 };
    const { deleteTransactionEmbeddings } = await import("@/lib/ai/embeddings");
    await deleteTransactionEmbeddings(ids, env).catch(() => undefined);
    return { count: ids.length };
  } catch {
    return { count: 0 };
  }
}

/** Step 4: sign out every session. Idempotent. */
export async function signOutUserSessions(userId: string): Promise<void> {
  const admin = createAdminClient();
  await admin.auth.admin.signOut(userId, "global").catch(() => {});
}

/** Step 5: delete user-owned rows across D1 dbs. compound-core cascade does the bulk. */
export async function deleteUserD1Rows(userId: string): Promise<void> {
  const env = await getEnvAsync();
  try {
    await Promise.allSettled([
      env.DB_CORE.prepare("DELETE FROM profiles WHERE id = ?").bind(userId).run(),
      env.DB_LEDGER.prepare("DELETE FROM transactions WHERE user_id = ?").bind(userId).run(),
      env.DB_SESSIONS.prepare("DELETE FROM session_notes WHERE coach_id = ? OR client_id = ?").bind(userId, userId).run(),
      env.DB_SESSIONS.prepare("DELETE FROM client_invitations WHERE coach_id = ? OR accepted_by_user_id = ?").bind(userId, userId).run(),
    ]);
  } catch (err) {
    console.error("[deletion] D1 wipe failed:", err instanceof Error ? err.message : err);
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
    console.error("[deletion] completion email failed:", err instanceof Error ? err.message : err);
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
 * Sequential wrapper used by admin tooling and the legacy code path. Calls
 * the same step functions the AccountDeletionWorkflow drives, in order, with
 * no per-step durability. Prefer the workflow path for production cron use.
 */
export async function hardDeleteUser(userId: string): Promise<HardDeleteResult> {
  const lookup = await lookupAuthUserForDeletion(userId);
  if (!lookup.exists) {
    return { ok: true, reason: "user_not_found", plaidItemsRevoked: 0, plaidItemsFailed: 0 };
  }

  const revoke = await revokePlaidForUser(userId);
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
