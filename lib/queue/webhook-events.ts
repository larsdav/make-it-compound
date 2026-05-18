/**
 * Webhook event ingestion + idempotency.
 *
 * Every inbound webhook is stored exactly once. We use the SHA-256 hash of
 * the raw request body (the same hash Plaid signs into request_body_sha256)
 * as the natural idempotency key. A duplicate delivery becomes a no-op insert
 * thanks to the UNIQUE constraint on webhook_events.payload_hash.
 *
 * Usage:
 *   const { eventId, isDuplicate } = await recordWebhookEvent({ ... });
 *   if (isDuplicate) return 200;  // Plaid replayed; we already handled it
 */

import { createAdminClient } from "@/lib/supabase/admin";
import type { WebhookEvent, WebhookEventStatus } from "@/supabase/types";

export interface RecordWebhookInput {
  source:           string;
  payloadHash:      string;
  webhookType?:     string | null;
  webhookCode?:     string | null;
  itemId?:          string | null;
  rawPayload:       unknown;
  signatureHeader?: string | null;
}

export interface RecordWebhookResult {
  eventId:      string;
  isDuplicate:  boolean;
  /** Status as it was *before* we tried to insert (only meaningful for duplicates). */
  existingStatus?: WebhookEventStatus;
}

/**
 * Insert a new webhook_events row keyed by payload_hash. If a row with the
 * same hash already exists, we don't overwrite it; we return its id and
 * isDuplicate=true so the caller can short-circuit.
 *
 * This is the linchpin of webhook idempotency: every subsequent step
 * (enqueue, process) happens at most once per unique payload hash.
 */
export async function recordWebhookEvent(input: RecordWebhookInput): Promise<RecordWebhookResult> {
  const admin = createAdminClient();

  // Step 1 — attempt insert. ON CONFLICT (payload_hash) DO NOTHING means
  // duplicates won't error; .select() then returns 0 rows for duplicates.
  const { data: inserted, error: insertError } = await admin
    .from("webhook_events")
    .insert({
      source:           input.source,
      payload_hash:     input.payloadHash,
      webhook_type:     input.webhookType     ?? null,
      webhook_code:     input.webhookCode     ?? null,
      item_id:          input.itemId          ?? null,
      raw_payload:      input.rawPayload as never,
      signature_header: input.signatureHeader ?? null,
    })
    .select("id")
    .maybeSingle();

  if (insertError) {
    // 23505 is unique_violation — the duplicate case
    const isUniqueViolation =
      insertError.code === "23505" ||
      /duplicate key|unique constraint/i.test(insertError.message);

    if (!isUniqueViolation) {
      throw new Error(`recordWebhookEvent insert failed: ${insertError.message}`);
    }
  }

  if (inserted) {
    return { eventId: inserted.id, isDuplicate: false };
  }

  // Step 2 — fetch the existing row id (and current status) for the caller.
  const { data: existing, error: lookupError } = await admin
    .from("webhook_events")
    .select("id, status")
    .eq("payload_hash", input.payloadHash)
    .single();

  if (lookupError || !existing) {
    throw new Error(
      `recordWebhookEvent: duplicate insert but lookup failed: ${lookupError?.message ?? "no row"}`
    );
  }

  return {
    eventId:        existing.id,
    isDuplicate:    true,
    existingStatus: existing.status,
  };
}

// ── State transitions ────────────────────────────────────────────────────────

export async function markEventProcessing(eventId: string): Promise<void> {
  const admin = createAdminClient();
  const { error } = await admin
    .from("webhook_events")
    .update({
      status:          "processing",
      last_attempt_at: new Date().toISOString(),
    })
    .eq("id", eventId);
  if (error) throw new Error(`markEventProcessing failed: ${error.message}`);
}

export async function markEventProcessed(eventId: string): Promise<void> {
  const admin = createAdminClient();
  const { error } = await admin
    .from("webhook_events")
    .update({
      status:       "processed",
      processed_at: new Date().toISOString(),
      last_error:   null,
    })
    .eq("id", eventId);
  if (error) throw new Error(`markEventProcessed failed: ${error.message}`);
}

export async function markEventFailed(eventId: string, error: string): Promise<number> {
  const admin = createAdminClient();
  const { data: updated, error: updateError } = await admin
    .from("webhook_events")
    .update({
      status:          "failed",
      last_attempt_at: new Date().toISOString(),
      last_error:      error,
    })
    .eq("id", eventId)
    .select("attempts")
    .single();
  if (updateError) throw new Error(`markEventFailed failed: ${updateError.message}`);
  return updated.attempts;
}

export async function markEventDeadLetter(eventId: string): Promise<void> {
  const admin = createAdminClient();
  const { error } = await admin
    .from("webhook_events")
    .update({ status: "dead_letter" })
    .eq("id", eventId);
  if (error) throw new Error(`markEventDeadLetter failed: ${error.message}`);
}

// Explicit columns — never SELECT * on a high-volume table. List mirrors the
// WebhookEvent type in supabase/types.ts; update both together.
const WEBHOOK_EVENT_COLUMNS = [
  "id",
  "source",
  "payload_hash",
  "webhook_type",
  "webhook_code",
  "item_id",
  "raw_payload",
  "signature_header",
  "status",
  "attempts",
  "last_attempt_at",
  "last_error",
  "received_at",
  "processed_at",
].join(", ");

export async function getWebhookEvent(eventId: string): Promise<WebhookEvent | null> {
  const admin = createAdminClient();
  const { data, error } = await admin
    .from("webhook_events")
    .select(WEBHOOK_EVENT_COLUMNS)
    .eq("id", eventId)
    .maybeSingle();
  if (error) throw new Error(`getWebhookEvent failed: ${error.message}`);
  return data as WebhookEvent | null;
}
