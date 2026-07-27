/**
 * POST /api/webhooks/apple — App Store Server Notifications V2.
 *
 * The Apple-side twin of /api/webhooks/paddle, sharing its dedup machinery
 * (webhook_events, source='apple', payload_hash = notificationUUID) and its
 * status-aware retry semantics. The body is treated as an untrusted HINT
 * (lib/billing/apple/notifications.ts): we extract the notification identity
 * + a transaction id, then lib/billing/apple/sync.ts fetches authoritative
 * state from the App Store Server API and performs the single-writer row
 * upsert. A forged POST can therefore only trigger a re-fetch of real state.
 *
 * Notification TYPES are never branched on for business logic — every
 * data-carrying notification triggers the same fetch-truth-then-write sync
 * (the API answer already reflects whatever the notification announced).
 * TEST notifications (the ASC "send test" button / the test endpoint) are
 * acked + recorded, no sync.
 *
 * Unlike the Paddle route there is NO BILLING_QUEUE mirror: the queue's
 * consumers expect Paddle envelope shapes; feeding them Apple JWS bodies
 * would be noise at best. Revisit if an observer ever needs Apple events.
 */

import { NextResponse, type NextRequest } from "next/server";
import { getEnvAsync } from "@/lib/cf-context";
import { logger } from "@/lib/log";
import { writeMetric } from "@/lib/analytics/metric";
import { writeAuditLog } from "@/lib/audit";
import { decodeAppleNotification } from "@/lib/billing/apple/notifications";
import { appleIapConfig } from "@/lib/billing/apple/server-api";
import { syncAppleSubscription } from "@/lib/billing/apple/sync";
import {
  recordWebhookEvent,
  markEventProcessed,
  markEventFailed,
} from "@/lib/queue/webhook-events";

const log = logger.child({ module: "api.webhooks.apple" });

export async function POST(req: NextRequest) {
  // Feature-dark: without config we could not verify anything against the
  // Server API, so nothing may be processed. 503 → Apple retries (and a
  // correctly-unconfigured ASC sends nothing here anyway).
  if (!appleIapConfig()) {
    return NextResponse.json({ error: "Not configured" }, { status: 503 });
  }

  const rawBody = await req.text();
  const hint = decodeAppleNotification(rawBody);
  if (!hint) {
    log.warn("apple_webhook_malformed", { bodyLength: rawBody.length });
    return NextResponse.json({ error: "Malformed notification" }, { status: 400 });
  }

  // Record immediately on receipt — every inbound notification gets a
  // webhook_events row regardless of handler success (Paddle-route pattern).
  let webhookRowId: string;
  try {
    const record = await recordWebhookEvent({
      source:      "apple",
      payloadHash: hint.notificationUUID,
      webhookType: hint.subtype ? `${hint.notificationType}.${hint.subtype}` : hint.notificationType,
      rawPayload:  rawBody,
    });
    if (record.isDuplicate) {
      const priorStatus = record.existingStatus;
      // Status-aware dedup, identical to the Paddle route: processed /
      // processing short-circuit; dead_letter acks with a distinct alert;
      // failed / received REPROCESS so a transient error is never permanent.
      if (priorStatus === "processed" || priorStatus === "processing") {
        const env = await getEnvAsync().catch(() => null);
        if (env) writeMetric(env, "billing.webhook.duplicate", { label1: `apple.${hint.notificationType}` });
        return NextResponse.json({ received: true, duplicate: true });
      }
      if (priorStatus === "dead_letter") {
        log.error("webhook_event_dead_letter_retry", {
          notificationUUID: hint.notificationUUID,
          notificationType: hint.notificationType,
          err: new Error(`Apple retried dead-lettered notification ${hint.notificationUUID} (${hint.notificationType})`),
          fingerprint: ["billing", "webhook_event_dead_letter_retry"],
        });
        const env = await getEnvAsync().catch(() => null);
        if (env) writeMetric(env, "billing.webhook.duplicate", { label1: `apple.${hint.notificationType}`, label2: "dead_letter" });
        return NextResponse.json({ received: true, duplicate: true });
      }
      webhookRowId = record.eventId;
      log.warn("webhook_event_reprocessing", {
        notificationUUID: hint.notificationUUID,
        notificationType: hint.notificationType,
        priorStatus,
      });
    } else {
      webhookRowId = record.eventId;
    }
  } catch (err) {
    log.error("webhook_record_insert_failed", { notificationUUID: hint.notificationUUID, err });
    return NextResponse.json({ error: "Processing failed" }, { status: 500 });
  }

  try {
    if (hint.notificationType === "TEST") {
      log.info("apple_test_notification", { notificationUUID: hint.notificationUUID });
    } else if (!hint.originalTransactionId) {
      // Data-carrying type with no extractable transaction — nothing to sync
      // against; ack so Apple stops retrying, but alert (shouldn't happen).
      log.error("apple_notification_without_transaction", {
        notificationUUID: hint.notificationUUID,
        notificationType: hint.notificationType,
        fingerprint: ["billing", "apple_notification_without_transaction"],
      });
    } else {
      const env = await getEnvAsync();
      // Benign non-written outcomes (unknown_product, family_shared,
      // provider_conflict, unmatched, not_found) are already logged loudly
      // inside sync — ack them; only a THROW marks the event failed.
      await syncAppleSubscription(env, hint.originalTransactionId);
    }

    await markEventProcessed(webhookRowId);

    {
      const env = await getEnvAsync().catch(() => null);
      if (env) writeMetric(env, "billing.webhook.processed", { label1: `apple.${hint.notificationType}` });
    }

    void writeAuditLog(req, {
      userId:       null,
      action:       "subscription.updated",
      resourceType: "subscription",
      resourceId:   hint.notificationUUID,
      success:      true,
      metadata:     { provider: "apple", notificationType: hint.notificationType },
    });

    return NextResponse.json({ received: true });
  } catch (err) {
    log.error("apple_webhook_handler_failed", {
      notificationUUID: hint.notificationUUID,
      notificationType: hint.notificationType,
      err,
    });
    await markEventFailed(webhookRowId, err instanceof Error ? err.message : String(err)).catch(() => {});
    return NextResponse.json({ error: "Processing failed" }, { status: 500 });
  }
}
