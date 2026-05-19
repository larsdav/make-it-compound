/**
 * Webhook event ingestion + idempotency â€” D1 edition.
 *
 * Inserts are keyed on `(source, payload_hash)` UNIQUE. A duplicate delivery
 * is a no-op; we return the existing row id with `isDuplicate=true`.
 *
 * Lives in `compound-audit` D1 (append-only, archived by daily cron).
 */

import { getEnvAsync } from "@/lib/cf-context";
import type { WebhookEvent, WebhookEventStatus } from "@/lib/types/db";

export interface RecordWebhookInput {
  source: string;
  payloadHash: string;
  webhookType?: string | null;
  webhookCode?: string | null;
  itemId?: string | null;
  rawPayload: unknown;
  signatureHeader?: string | null;
}

export interface RecordWebhookResult {
  eventId: string;
  isDuplicate: boolean;
  existingStatus?: WebhookEventStatus;
}

export async function recordWebhookEvent(input: RecordWebhookInput): Promise<RecordWebhookResult> {
  const env = await getEnvAsync();
  const id = crypto.randomUUID();

  // Insert-or-nothing.
  try {
    const res = await env.DB_AUDIT
      .prepare(
        `INSERT INTO webhook_events
           (id, source, payload_hash, webhook_type, webhook_code, item_id,
            raw_payload, signature_header)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (source, payload_hash) DO NOTHING`,
      )
      .bind(
        id,
        input.source,
        input.payloadHash,
        input.webhookType ?? null,
        input.webhookCode ?? null,
        input.itemId ?? null,
        JSON.stringify(input.rawPayload),
        input.signatureHeader ?? null,
      )
      .run();

    if ((res.meta?.changes ?? 0) === 1) {
      return { eventId: id, isDuplicate: false };
    }
  } catch (err) {
    throw new Error(`recordWebhookEvent insert failed: ${err instanceof Error ? err.message : String(err)}`);
  }

  // Duplicate path â€” fetch the existing row.
  const existing = await env.DB_AUDIT
    .prepare(
      `SELECT id, status FROM webhook_events
       WHERE source = ? AND payload_hash = ? LIMIT 1`,
    )
    .bind(input.source, input.payloadHash)
    .first<{ id: string; status: WebhookEventStatus }>();
  if (!existing) throw new Error("recordWebhookEvent: duplicate insert but lookup failed");

  return { eventId: existing.id, isDuplicate: true, existingStatus: existing.status };
}

// â”€â”€ State transitions â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

export async function markEventProcessing(eventId: string): Promise<void> {
  const env = await getEnvAsync();
  await env.DB_AUDIT
    .prepare(
      `UPDATE webhook_events
       SET status = 'processing', last_attempt_at = ?
       WHERE id = ?`,
    )
    .bind(new Date().toISOString(), eventId)
    .run();
}

export async function markEventProcessed(eventId: string): Promise<void> {
  const env = await getEnvAsync();
  await env.DB_AUDIT
    .prepare(
      `UPDATE webhook_events
       SET status = 'processed', processed_at = ?, last_error = NULL
       WHERE id = ?`,
    )
    .bind(new Date().toISOString(), eventId)
    .run();
}

export async function markEventFailed(eventId: string, error: string): Promise<number> {
  const env = await getEnvAsync();
  await env.DB_AUDIT
    .prepare(
      `UPDATE webhook_events
       SET status = 'failed', last_attempt_at = ?, last_error = ?,
           attempts = attempts + 1
       WHERE id = ?`,
    )
    .bind(new Date().toISOString(), error, eventId)
    .run();
  const row = await env.DB_AUDIT
    .prepare("SELECT attempts FROM webhook_events WHERE id = ? LIMIT 1")
    .bind(eventId)
    .first<{ attempts: number }>();
  return row?.attempts ?? 0;
}

export async function markEventDeadLetter(eventId: string): Promise<void> {
  const env = await getEnvAsync();
  await env.DB_AUDIT
    .prepare("UPDATE webhook_events SET status = 'dead_letter' WHERE id = ?")
    .bind(eventId)
    .run();
}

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
  const env = await getEnvAsync();
  const row = await env.DB_AUDIT
    .prepare(`SELECT ${WEBHOOK_EVENT_COLUMNS} FROM webhook_events WHERE id = ? LIMIT 1`)
    .bind(eventId)
    .first<WebhookEvent & { raw_payload: string }>();
  if (!row) return null;
  // raw_payload is JSON-as-TEXT in D1.
  let parsed: unknown = row.raw_payload;
  try { parsed = JSON.parse(row.raw_payload); } catch { /* leave as-is */ }
  return { ...row, raw_payload: parsed as WebhookEvent["raw_payload"] };
}
