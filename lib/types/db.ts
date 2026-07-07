/**
 * Shared row/enum types for the D1-backed data layer.
 *
 * Lives here (not `supabase/types.ts`) since the migration to Cloudflare D1.
 * Anything that used to come from the Supabase-generated types is now
 * declared by hand — D1 has no codegen but the surface is small enough.
 *
 * Only types currently imported by app code are included. Add new types
 * here as you need them; do NOT re-introduce a Supabase generated-types
 * file.
 */

export type Json =
  | string
  | number
  | boolean
  | null
  | { [key: string]: Json | undefined }
  | Json[];

// ── Subscriptions (consumer + coach) ─────────────────────────────────────────

export type SubscriptionPlan = "legacy_free" | "free_trial" | "monthly" | "annual";
export type SubscriptionStatus =
  | "trialing" | "active" | "past_due" | "cancelled" | "paused";

// ── Compound for Coaches ─────────────────────────────────────────────────────

export type CoachApplicationStatus =
  | "pending" | "approved" | "rejected" | "withdrawn";
export type CoachSubscriptionPlan = "starter" | "growth" | "pro";
export type ClientInvitationStatus =
  | "pending" | "accepted" | "expired" | "revoked";

export interface ClientInvitation {
  id: string;
  coach_id: string;
  invited_email: string;
  personal_message: string | null;
  status: ClientInvitationStatus;
  // SHA-256 hash of the issued token, not the raw token. Optional because
  // list queries omit it from SELECT — the hash isn't useful to consumers.
  token?: string;
  expires_at: string;
  accepted_at: string | null;
  accepted_by_user_id: string | null;
  created_at: string;
}

// ── Notifications ────────────────────────────────────────────────────────────

export type NotificationType =
  | "plaid_reauth_required"
  | "plaid_sync_failed"
  | "plaid_connected"
  | "unusual_activity"
  | "data_export_ready"
  | "account_deletion_scheduled"
  | "account_deletion_cancelled"
  | "coach_connected"
  | "coach_disconnected"
  | "subscription_payment_failed"
  | "subscription_trial_ending"
  | "subscription_superseded"
  | "spending_anomaly"
  | "monthly_report"
  | "recurring_detected"
  | "budget_threshold_warning"
  | "budget_threshold_over"
  | "coach_message"
  | "coach_invoice"
  // Milestone celebrations (WS-4, migration 0119) — gated by the
  // milestones_enabled preference; once-ever via deterministic dedupe ids.
  | "goal_completed"
  | "goal_halfway"
  | "debt_paid_off"
  | "net_worth_milestone"
  | "system";

export interface Notification {
  id: string;
  user_id: string;
  type: NotificationType;
  title: string;
  body: string | null;
  action_url: string | null;
  metadata: Json | null;
  read_at: string | null;
  dismissed_at: string | null;
  created_at: string;
}

// ── Data exports ─────────────────────────────────────────────────────────────

export type DataExportFormat = "json" | "csv";
export type DataExportStatus =
  | "pending" | "processing" | "completed" | "failed" | "dead_letter";

export interface DataExport {
  id: string;
  user_id: string;
  format: DataExportFormat;
  status: DataExportStatus;
  requested_at: string;
  started_at: string | null;
  completed_at: string | null;
  attempts: number;
  last_error: string | null;
  row_counts: Json | null;
  recipient_email: string | null;
  file_url: string | null;
  file_size_bytes: number | null;
}

// ── Webhook events / sync jobs (bridge tables, slated for Phase 8 removal) ──

export type WebhookEventStatus =
  | "received" | "processing" | "processed" | "failed" | "dead_letter";

export interface WebhookEvent {
  id: string;
  source: string;
  payload_hash: string;
  webhook_type: string | null;
  webhook_code: string | null;
  item_id: string | null;
  raw_payload: Json;
  signature_header: string | null;
  status: WebhookEventStatus;
  attempts: number;
  last_attempt_at: string | null;
  last_error: string | null;
  received_at: string;
  processed_at: string | null;
}

export type SyncJobStatus =
  | "pending" | "processing" | "completed" | "failed" | "dead_letter";
export type SyncJobTrigger =
  | "webhook" | "reconciliation" | "manual" | "initial";

export interface TransactionsSyncJob {
  id: string;
  plaid_item_id: string;
  user_id: string | null;
  trigger: SyncJobTrigger;
  webhook_event_id: string | null;
  status: SyncJobStatus;
  scheduled_at: string;
  started_at: string | null;
  completed_at: string | null;
  attempts: number;
  last_error: string | null;
  cursor_before: string | null;
  cursor_after: string | null;
  stats: Json | null;
  created_at: string;
  updated_at: string;
}
