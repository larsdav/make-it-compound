/**
 * Account-deletion lifecycle helpers.
 *
 *   • scheduleDeletion(userId)  — mark grace window + revoke sessions + email
 *   • cancelDeletion(userId)    — clear grace fields if still within window
 *   • hardDeleteUser(userId)    — revoke Plaid, sign out, delete auth user
 *     Used by the cron worker and by direct admin tooling.
 *     Idempotent: missing rows / sessions / Plaid items are not errors.
 */

import { createAdminClient } from "@/lib/supabase/admin";
import { createPlaidClient, callPlaid, classifyPlaidError } from "@/lib/plaid";
import { decryptPlaidAccessToken } from "@/lib/encryption";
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
  const admin = createAdminClient();

  // Check current state. If a future scheduled time exists, return it.
  const { data: existing } = await admin
    .from("profiles")
    .select("deletion_scheduled_at")
    .eq("id", userId)
    .single();

  if (existing?.deletion_scheduled_at && new Date(existing.deletion_scheduled_at).getTime() > Date.now()) {
    return { ok: true, scheduledAt: existing.deletion_scheduled_at, alreadyScheduled: true };
  }

  const now = new Date();
  const scheduledAt = new Date(now.getTime() + DELETION_GRACE_PERIOD_MS).toISOString();

  const { error } = await admin
    .from("profiles")
    .update({
      deletion_requested_at: now.toISOString(),
      deletion_scheduled_at: scheduledAt,
    })
    .eq("id", userId);

  if (error) throw new Error(`scheduleDeletion update failed: ${error.message}`);

  // Revoke all sessions so the user is signed out everywhere immediately.
  // signOut("others") would leave the current session alive; we want global.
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
  const admin = createAdminClient();

  const { data: existing } = await admin
    .from("profiles")
    .select("deletion_scheduled_at")
    .eq("id", userId)
    .single();

  if (!existing?.deletion_scheduled_at) {
    return { ok: false, reason: "not_scheduled" };
  }
  if (new Date(existing.deletion_scheduled_at).getTime() <= Date.now()) {
    return { ok: false, reason: "grace_period_expired" };
  }

  const { error } = await admin
    .from("profiles")
    .update({
      deletion_requested_at: null,
      deletion_scheduled_at: null,
    })
    .eq("id", userId);

  if (error) throw new Error(`cancelDeletion update failed: ${error.message}`);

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
  let plaidItemsRevoked = 0;
  let plaidItemsFailed  = 0;

  const { data: plaidItems } = await admin
    .from("plaid_items")
    .select("id, access_token_encrypted, item_id")
    .eq("user_id", userId);

  if (plaidItems && plaidItems.length > 0) {
    let plaidClient: ReturnType<typeof createPlaidClient> | null = null;
    try { plaidClient = createPlaidClient(); } catch { /* Plaid not configured */ }

    if (plaidClient) {
      for (const item of plaidItems) {
        try {
          const accessToken = decryptPlaidAccessToken(
            Buffer.from(item.access_token_encrypted as unknown as string, "hex").toString("utf8")
          );
          await callPlaid(() => plaidClient!.itemRemove({ access_token: accessToken }));
          plaidItemsRevoked++;
          void auditAction({
            userId,
            action:       "plaid.disconnect",
            resourceType: "plaid_item",
            resourceId:   item.id,
            success:      true,
          });
        } catch (err) {
          plaidItemsFailed++;
          const { category, errorCode } = classifyPlaidError(err);
          void auditAction({
            userId,
            action:       "plaid.disconnect",
            resourceType: "plaid_item",
            resourceId:   item.id,
            success:      false,
            metadata:     { error_category: category, error_code: errorCode },
          });
        }
      }
    }
  }

  // ── Step 2: Sign out all sessions ──────────────────────────────────────────
  await admin.auth.admin.signOut(userId, "global").catch(() => {/* best effort */});

  // ── Step 3: Delete the auth user (cascades through profiles → owned rows) ─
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
  const admin = createAdminClient();
  const { data, error } = await admin
    .from("profiles")
    .select("id")
    .not("deletion_scheduled_at", "is", null)
    .lt("deletion_scheduled_at", new Date().toISOString())
    .limit(limit);

  if (error) throw new Error(`findDueDeletions failed: ${error.message}`);
  return (data ?? []).map((r) => r.id);
}
