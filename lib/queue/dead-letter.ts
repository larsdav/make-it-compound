/**
 * Dead-letter handling for webhooks that fail processing repeatedly.
 *
 * After MAX_ATTEMPTS failed attempts, a webhook_events row is moved to
 * failed_webhooks (a separate audit-friendly table) and an admin alert
 * is sent. The original webhook_events row is marked dead_letter so it
 * never gets retried.
 */

import { createAdminClient } from "@/lib/supabase/admin";
import { createResendClient } from "@/lib/email";
import { SITE_NAME } from "@/lib/constants";
import { markEventDeadLetter, getWebhookEvent } from "@/lib/queue/webhook-events";
import type { Json } from "@/supabase/types";

/** Maximum delivery attempts before a webhook is dead-lettered. */
export const MAX_WEBHOOK_ATTEMPTS = 3;

export interface MoveToDeadLetterInput {
  eventId:    string;
  source:     string;
  payloadHash: string;
  rawPayload: unknown;
  attempts:   number;
  lastError:  string;
}

/**
 * Move a webhook event to the dead-letter table and mark the source event
 * accordingly. The admin alert is sent after the rows are committed so a
 * failed email doesn't roll back the state transition.
 */
export async function moveToDeadLetter(input: MoveToDeadLetterInput): Promise<{ failedWebhookId: string }> {
  const admin = createAdminClient();

  const { data, error } = await admin
    .from("failed_webhooks")
    .insert({
      webhook_event_id: input.eventId,
      source:           input.source,
      payload_hash:     input.payloadHash,
      raw_payload:      input.rawPayload as Json,
      attempts:         input.attempts,
      last_error:       input.lastError,
    })
    .select("id")
    .single();

  if (error) throw new Error(`moveToDeadLetter insert failed: ${error.message}`);

  await markEventDeadLetter(input.eventId);

  // Best-effort admin alert; success doesn't roll back if it fails.
  void alertAdminDeadLetter(data.id).catch((err) => {
    console.error("[dead-letter] admin alert failed:", err instanceof Error ? err.message : err);
  });

  return { failedWebhookId: data.id };
}

/**
 * Send an admin email alert about a dead-lettered webhook and mark the row
 * as notified. Idempotent — if admin_notified is already true, this is a no-op.
 */
export async function alertAdminDeadLetter(failedWebhookId: string): Promise<{ sent: boolean; reason?: string }> {
  const admin = createAdminClient();

  // Re-fetch under service role so we have everything we need for the email.
  const { data: failed, error } = await admin
    .from("failed_webhooks")
    .select("id, source, payload_hash, attempts, last_error, failed_at, admin_notified, webhook_event_id")
    .eq("id", failedWebhookId)
    .single();

  if (error || !failed) return { sent: false, reason: "not_found" };
  if (failed.admin_notified) return { sent: false, reason: "already_notified" };

  const recipient = process.env.ADMIN_ALERT_EMAIL;
  if (!recipient) return { sent: false, reason: "no_admin_email_configured" };

  // Pull the underlying webhook event for context (type/code/item).
  const event = failed.webhook_event_id
    ? await getWebhookEvent(failed.webhook_event_id)
    : null;

  const subject = `[${SITE_NAME}] Webhook dead-lettered (${failed.source})`;
  const html = `
<!DOCTYPE html>
<html>
<body style="font-family:sans-serif;background:#FAF8F4;padding:40px 16px;color:#1A1A18">
  <div style="max-width:560px;margin:0 auto;background:#fff;border-radius:16px;padding:32px">
    <h1 style="margin:0 0 12px;font-size:20px;color:#b91c1c">Webhook delivery failed</h1>
    <p style="margin:0 0 16px;font-size:14px;line-height:1.6;color:#475569">
      A webhook from <strong>${failed.source}</strong> failed processing
      <strong>${failed.attempts}</strong> times and has been moved to the
      dead-letter table for manual review.
    </p>
    <table style="width:100%;font-size:13px;border-collapse:collapse;margin:16px 0">
      <tr><td style="padding:4px 0;color:#6b7280">Failed webhook ID</td><td style="padding:4px 0"><code>${failed.id}</code></td></tr>
      <tr><td style="padding:4px 0;color:#6b7280">Event ID</td><td style="padding:4px 0"><code>${failed.webhook_event_id ?? "(unlinked)"}</code></td></tr>
      <tr><td style="padding:4px 0;color:#6b7280">Webhook type</td><td style="padding:4px 0">${event?.webhook_type ?? "n/a"}</td></tr>
      <tr><td style="padding:4px 0;color:#6b7280">Webhook code</td><td style="padding:4px 0">${event?.webhook_code ?? "n/a"}</td></tr>
      <tr><td style="padding:4px 0;color:#6b7280">Plaid item</td><td style="padding:4px 0"><code>${event?.item_id ?? "n/a"}</code></td></tr>
      <tr><td style="padding:4px 0;color:#6b7280">Failed at</td><td style="padding:4px 0">${failed.failed_at}</td></tr>
    </table>
    <p style="margin:16px 0 8px;font-size:13px;color:#6b7280">Last error:</p>
    <pre style="background:#fef2f2;border-radius:8px;padding:12px;font-size:12px;color:#991b1b;white-space:pre-wrap;word-break:break-word">${escapeHtml(failed.last_error ?? "")}</pre>
    <p style="margin:24px 0 0;font-size:12px;color:#9ca3af">
      Inspect the row in the <code>failed_webhooks</code> table to replay or discard.
    </p>
  </div>
</body>
</html>`.trim();

  try {
    const resend     = createResendClient();
    const fromDomain = process.env.RESEND_FROM_EMAIL ?? "noreply@makeitcompound.com";
    await resend.emails.send({
      from:    `${SITE_NAME} Alerts <${fromDomain}>`,
      to:      recipient,
      subject,
      html,
    });
  } catch (err) {
    return { sent: false, reason: err instanceof Error ? err.message : "resend_failed" };
  }

  // Mark as notified so a duplicate retry doesn't re-email.
  await admin.rpc("mark_failed_webhook_notified", { p_id: failedWebhookId });
  return { sent: true };
}

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}
