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
import { type NextRequest } from "next/server";
import type { Json } from "@/lib/types/db";

export type AuditAction =
  // Auth
  | "auth.login"
  | "auth.login_failed"
  | "auth.logout"
  | "auth.mfa_enrolled"
  | "auth.mfa_removed"
  // Financial reads
  | "account.read"
  | "transaction.read"
  | "budget.read"
  | "analytics.read"
  // Financial writes
  | "account.create"
  | "account.update"
  | "account.delete"
  | "transaction.create"
  | "transaction.update"
  | "transaction.delete"
  | "transaction.bulk_update"
  | "budget.upsert"
  | "goal.create"
  | "goal.update"
  | "goal.delete"
  | "debt.create"
  | "debt.update"
  | "debt.delete"
  // Plaid
  | "plaid.connect"
  | "plaid.disconnect"
  | "plaid.sync"
  | "plaid.webhook_received"
  | "plaid.webhook_dead_lettered"
  | "plaid.sync_job_completed"
  | "plaid.sync_job_failed"
  | "plaid.reconciliation"
  // Profile / settings
  | "profile.update"
  | "profile.avatar.update"
  | "profile.avatar.delete"
  | "settings.update"
  // Onboarding
  | "onboarding.step_advanced"
  | "onboarding.completed"
  | "onboarding.answers_saved"
  // Household share links
  | "share_link.created"
  | "share_link.revoked"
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
  // Subscription / billing
  | "subscription.created"
  | "subscription.updated"
  | "subscription.cancelled"
  | "subscription.payment_failed"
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
  | "admin.summary_email_sent"
  | "admin.feature_flag.create"
  | "admin.feature_flag.toggle"
  | "admin.feature_flag.delete"
  | "admin.plaid_orphan.resolve"
  | "cost_alert.fired"
  // Compound for Coaches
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
  | "coach.accepting_clients_toggled"
  | "ADMIN_coach.suspend"
  | "ADMIN_coach.client_limit_overridden";

export type ResourceType =
  | "account"
  | "transaction"
  | "budget"
  | "goal"
  | "debt"
  | "plaid_item"
  | "profile"
  | "user"
  | "category"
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
  | "share_link";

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

export async function writeAuditLog(
  req: NextRequest | null,
  entry: AuditEntry,
): Promise<void> {
  try {
    const { ip, userAgent } = extractRequestContext(req);
    const env = await getEnvAsync();
    await env.DB_AUDIT
      .prepare(
        `INSERT INTO audit_log
           (id, user_id, action, resource_type, resource_id,
            ip_address, user_agent, success, metadata)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(
        crypto.randomUUID(),
        entry.userId,
        entry.action,
        entry.resourceType ?? null,
        entry.resourceId ?? null,
        ip,
        userAgent,
        entry.success === false ? 0 : 1,
        JSON.stringify(entry.metadata ?? {}),
      )
      .run();
  } catch {
    // Never let audit failure break primary operation.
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
    const env = await getEnvAsync();
    await env.DB_AUDIT
      .prepare(
        `INSERT INTO audit_log
           (id, user_id, action, resource_type, resource_id,
            ip_address, user_agent, success, metadata)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(
        crypto.randomUUID(),
        entry.userId,
        entry.action,
        entry.resourceType ?? null,
        entry.resourceId ?? null,
        ip,
        userAgent,
        entry.success === false ? 0 : 1,
        JSON.stringify(entry.metadata ?? {}),
      )
      .run();
  } catch {
    // `next/headers` throws when called outside a request context (cron,
    // queue consumer, etc.). Fall through to the request-less writer.
    return writeAuditLog(null, entry);
  }
}
