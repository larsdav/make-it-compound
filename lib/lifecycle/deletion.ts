/**
 * Account-deletion lifecycle helpers.
 *
 *   • scheduleDeletion(userId)  — mark grace window + revoke sessions + email
 *   • cancelDeletion(userId)    — clear grace fields if still within window
 *   • hardDeleteUser(userId)    — revoke Plaid, sign out, delete auth user
 *     Used by the cron worker and by direct admin tooling.
 *     Idempotent: missing rows / sessions / Plaid items are not errors.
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

/**
 * Move the user into the 7-day soft-delete grace window.
 * Idempotent — re-scheduling preserves the original scheduled date so
 * the deadline never extends.
 */
export async function scheduleDeletion(userId: string, email: string): Promise<ScheduleDeletionResult> {
  const env = await getEnvAsync();
  const admin = createAdminClient();

  // Check current state. If a future scheduled time exists, return it.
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

  // Revoke all sessions so the user is signed out everywhere immediately.
  await admin.auth.admin.signOut(userId, "global").catch(() => {
    // Best-effort — the audit trail captures success/failure.
  });

  void auditAction({
    userId,
    action:       "account_deletion.scheduled",
    resourceType: "user",
    resourceId:   userId,
    success:      true,
    metadata:     { scheduled_at: scheduledAt },
  });

  // Confirmation email is best-effort.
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

/**
 * Clear the deletion grace fields if the user is still within the window.
 * Returns ok=false if there was nothing scheduled or the deadline has passed.
 */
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

// ── hardDeleteUser ───────────────────────────────────────────────────────────

export interface HardDeleteResult {
  ok:                boolean;
  reason?:           "user_not_found";
  plaidItemsRevoked: number;
  plaidItemsFailed:  number;
}

/**
 * Final, irreversible delete:
 *   1. Revoke every Plaid access token belonging to the user
 *   2. Sign out all sessions
 *   3. Delete the auth user (CASCADE wipes every owned row)
 *   4. Send the final confirmation email (best-effort)
 *
 * Idempotent: a user that no longer exists is a no-op success. Plaid
 * revocation failures don't block the local delete — Plaid tokens expire
 * on their own and the local records must be gone.
 */
export async function hardDeleteUser(userId: string): Promise<HardDeleteResult> {
  const admin = createAdminClient();

  // Look up the user's email + role for the final email + audit context.
  // Fetching from auth.users since profiles will cascade-disappear.
  const { data: userResp } = await admin.auth.admin.getUserById(userId);
  if (!userResp?.user) {
    // Already deleted — emit a no-op success so the cron worker can move on.
    return { ok: true, reason: "user_not_found", plaidItemsRevoked: 0, plaidItemsFailed: 0 };
  }
  const email = userResp.user.email ?? null;

  // ── Step 1: Revoke Plaid items ─────────────────────────────────────────────
  // Delegated to revokeAllUserPlaidItems so the same logic is used by the
  // Stripe cancel webhook. Audit logging happens inside that helper.
  const revoke = await revokeAllUserPlaidItems(userId, "account_deletion");
  const plaidItemsRevoked = revoke.revoked;
  const plaidItemsFailed  = revoke.failed;

  // ── Step 1b: Delete the user's transaction embeddings from Vectorize ───────
  // Fetch every internal transaction id, then deleteByIds. We do this before
  // auth.deleteUser because the cascade in step 3 will wipe the ledger rows
  // (no more way to enumerate ids after that).
  try {
    const env = await getEnvAsync();
    const { results } = await env.DB_LEDGER
      .prepare("SELECT id FROM transactions WHERE user_id = ?")
      .bind(userId)
      .all<{ id: string }>();
    const ids = (results ?? []).map((r) => r.id);
    if (ids.length > 0) {
      const { deleteTransactionEmbeddings } = await import("@/lib/ai/embeddings");
      await deleteTransactionEmbeddings(ids, env).catch(() => undefined);
    }
  } catch {
    // Vectorize cleanup is best-effort — never block account deletion.
  }

  // ── Step 2: Sign out all sessions ──────────────────────────────────────────
  await admin.auth.admin.signOut(userId, "global").catch(() => {/* best effort */});

  // ── Step 3: Delete D1 rows ─────────────────────────────────────────────────
  // auth.users (Supabase) and profiles (D1) live in separate databases —
  // there is NO cross-system cascade. We have to delete from D1 explicitly.
  //
  // Within compound-core, every owned table (subscriptions, accounts,
  // categories, budgets, goals, debts, coach_*, plaid_items, …) has
  // `REFERENCES profiles(id) ON DELETE CASCADE`, so a single DELETE on
  // profiles wipes the whole graph in one statement.
  //
  // compound-ledger (transactions) and compound-sessions (session_notes,
  // client_invitations) are separate DBs — we delete from them directly.
  // compound-audit (audit_log) is intentionally retained per the retention
  // policy and gets anonymized on schedule by the nightly cron rather than
  // hard-deleted here.
  try {
    const env = await getEnvAsync();
    await Promise.allSettled([
      // compound-core cascade — single DELETE wipes the user's whole row graph.
      env.DB_CORE.prepare("DELETE FROM profiles WHERE id = ?").bind(userId).run(),
      env.DB_LEDGER.prepare("DELETE FROM transactions WHERE user_id = ?").bind(userId).run(),
      env.DB_SESSIONS.prepare("DELETE FROM session_notes WHERE coach_id = ? OR client_id = ?").bind(userId, userId).run(),
      env.DB_SESSIONS.prepare("DELETE FROM client_invitations WHERE coach_id = ? OR accepted_by_user_id = ?").bind(userId, userId).run(),
    ]);
  } catch (err) {
    // Log but don't abort — auth.users will still be deleted below so the
    // user is effectively gone. Orphan rows in D1 are recoverable via a
    // cleanup script if needed.
    console.error("[deletion] D1 wipe failed:", err instanceof Error ? err.message : err);
  }

  // ── Step 4: Delete the auth user (last — point of no return) ───────────────
  const { error: deleteError } = await admin.auth.admin.deleteUser(userId);
  if (deleteError) {
    // Treat "user not found" as success — supports idempotency under retries.
    if (/not.?found|no rows|user_not_found/i.test(deleteError.message)) {
      void auditAction({
        userId: null,
        action: "account_deletion.completed",
        resourceType: "user",
        resourceId:   userId,
        success:      true,
        metadata:     { idempotent: true, deleted_user_id: userId },
      });
      return { ok: true, plaidItemsRevoked, plaidItemsFailed };
    }

    void auditAction({
      userId,
      action:       "account_deletion.failed",
      resourceType: "user",
      resourceId:   userId,
      success:      false,
      metadata:     { reason: deleteError.message },
    });
    throw new Error(`hardDeleteUser deleteUser failed: ${deleteError.message}`);
  }

  void auditAction({
    userId: null,
    action: "account_deletion.completed",
    resourceType: "user",
    resourceId:   userId,
    success:      true,
    metadata:     { deleted_user_id: userId, email },
  });

  // ── Step 4: Final confirmation email ───────────────────────────────────────
  if (email) {
    void sendDeletionCompletedEmail(email).catch((err) => {
      console.error("[deletion] completion email failed:", err instanceof Error ? err.message : err);
    });
  }

  return { ok: true, plaidItemsRevoked, plaidItemsFailed };
}

// ── findDueDeletions ─────────────────────────────────────────────────────────

/**
 * Returns userIds whose deletion grace period has expired. The cron worker
 * iterates these and calls hardDeleteUser() for each.
 */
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
