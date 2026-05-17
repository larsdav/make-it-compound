/**
 * Domain schemas for background-job tables.
 *
 *   webhook_events           — raw webhook storage + idempotency
 *   transactions_sync_queue  — work items for Plaid /transactions/sync
 *   failed_webhooks          — dead-letter
 */

import { z } from "zod";
import { uuid, isoTimestamp } from "@/schemas/primitives";

// ── Enums (mirror the SQL types) ──────────────────────────────────────────────

export const webhookEventStatusSchema = z.enum([
  "received",
  "processing",
  "processed",
  "failed",
  "dead_letter",
]);

export const syncJobStatusSchema = z.enum([
  "pending",
  "processing",
  "completed",
  "failed",
  "dead_letter",
]);

export const syncJobTriggerSchema = z.enum([
  "webhook",
  "reconciliation",
  "manual",
  "initial",
]);

// ── Records ───────────────────────────────────────────────────────────────────

export const webhookEventSchema = z.object({
  id:               uuid,
  source:           z.string(),
  payload_hash:     z.string(),
  webhook_type:     z.string().nullable(),
  webhook_code:     z.string().nullable(),
  item_id:          z.string().nullable(),
  raw_payload:      z.unknown(),
  signature_header: z.string().nullable(),
  status:           webhookEventStatusSchema,
  attempts:         z.number().int().min(0),
  last_attempt_at:  isoTimestamp.nullable(),
  last_error:       z.string().nullable(),
  received_at:      isoTimestamp,
  processed_at:     isoTimestamp.nullable(),
});

export const transactionsSyncJobSchema = z.object({
  id:               uuid,
  plaid_item_id:    z.string(),
  user_id:          uuid.nullable(),
  trigger:          syncJobTriggerSchema,
  webhook_event_id: uuid.nullable(),
  status:           syncJobStatusSchema,
  scheduled_at:     isoTimestamp,
  started_at:       isoTimestamp.nullable(),
  completed_at:     isoTimestamp.nullable(),
  attempts:         z.number().int().min(0),
  last_error:       z.string().nullable(),
  cursor_before:    z.string().nullable(),
  cursor_after:     z.string().nullable(),
  stats:            z.unknown().nullable(),
  created_at:       isoTimestamp,
  updated_at:       isoTimestamp,
});

// ── Per-trigger inputs ────────────────────────────────────────────────────────

export const enqueueSyncSchema = z.object({
  plaid_item_id:    z.string().min(1).max(200),
  user_id:          uuid.nullable().optional(),
  trigger:          syncJobTriggerSchema,
  webhook_event_id: uuid.nullable().optional(),
  /** Optional delay in seconds before the job becomes eligible. */
  delay_seconds:    z.number().int().min(0).max(86_400).optional(),
});

export type EnqueueSyncInput = z.infer<typeof enqueueSyncSchema>;

// ── Sync-result stats (recorded on completion) ────────────────────────────────

export const syncStatsSchema = z.object({
  added:    z.number().int().min(0),
  modified: z.number().int().min(0),
  removed:  z.number().int().min(0),
});

export type SyncStats = z.infer<typeof syncStatsSchema>;
