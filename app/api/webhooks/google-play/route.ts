/**
 * POST /api/webhooks/google-play — Real-time developer notifications (RTDN).
 *
 * The Google twin of /api/webhooks/apple, with one transport difference:
 * Play publishes RTDN events to a Cloud Pub/Sub topic, and a PUSH
 * SUBSCRIPTION delivers them here as JSON with a base64 `message.data`.
 * Delivery is at-least-once → dedup via webhook_events
 * (source='google-play', payload_hash = message.messageId) with the same
 * status-aware retry semantics as Apple/Paddle.
 *
 * Auth: the push subscription is configured with OIDC token auth — Google
 * signs a JWT (iss accounts.google.com) whose audience is this route's URL;
 * we verify it against Google's JWKS via `jose`. Defense-in-depth only: the
 * decoded body is an untrusted HINT regardless (lib/billing/google/sync.ts
 * fetches authoritative state from the Play Developer API), so a forged POST
 * could only trigger a re-fetch of real state.
 *
 * Notification TYPES are never branched on for business logic — every
 * subscription notification triggers the same fetch-truth-then-write sync
 * (the API answer already reflects whatever the notification announced).
 * The Play Console "send test notification" button is acked + recorded, no
 * sync.
 *
 * ACK CONTRACT: a written-but-unacknowledged purchase (the 3-day
 * auto-refund guard failed) marks the event FAILED on purpose — Pub/Sub
 * redelivers, the sync re-runs idempotently, and the acknowledge retries.
 * NOTE FOR ROLLOUT: this path must be in the Cloudflare "Webhook Fix" WAF
 * skip rule — Pub/Sub's servers can't solve SBFM challenges (same
 * precedent as Apple/Sanity).
 */

import { NextResponse, type NextRequest } from "next/server";
import type { createRemoteJWKSet as createRemoteJWKSetFn } from "jose";
import { getEnvAsync } from "@/lib/cf-context";
import { logger } from "@/lib/log";
import { writeMetric } from "@/lib/analytics/metric";
import { writeAuditLog } from "@/lib/audit";
import { googlePlayConfig } from "@/lib/billing/google/play-api";
import { syncGoogleSubscription } from "@/lib/billing/google/sync";
import {
  recordWebhookEvent,
  markEventProcessed,
  markEventFailed,
} from "@/lib/queue/webhook-events";

const log = logger.child({ module: "api.webhooks.google-play" });

/** RTDN subscriptionNotification.notificationType int → name (logging only). */
const SUBSCRIPTION_NOTIFICATION_TYPES: Record<number, string> = {
  1:  "SUBSCRIPTION_RECOVERED",
  2:  "SUBSCRIPTION_RENEWED",
  3:  "SUBSCRIPTION_CANCELED",
  4:  "SUBSCRIPTION_PURCHASED",
  5:  "SUBSCRIPTION_ON_HOLD",
  6:  "SUBSCRIPTION_IN_GRACE_PERIOD",
  7:  "SUBSCRIPTION_RESTARTED",
  8:  "SUBSCRIPTION_PRICE_CHANGE_CONFIRMED",
  9:  "SUBSCRIPTION_DEFERRED",
  10: "SUBSCRIPTION_PAUSED",
  11: "SUBSCRIPTION_PAUSE_SCHEDULE_CHANGED",
  12: "SUBSCRIPTION_REVOKED",
  13: "SUBSCRIPTION_EXPIRED",
  19: "SUBSCRIPTION_PRICE_CHANGE_UPDATED",
  20: "SUBSCRIPTION_PENDING_PURCHASE_CANCELED",
};

interface DeveloperNotification {
  version?:         string;
  packageName?:     string;
  eventTimeMillis?: string;
  subscriptionNotification?: {
    version?:          string;
    notificationType?: number;
    purchaseToken?:    string;
    subscriptionId?:   string;
  };
  voidedPurchaseNotification?: {
    purchaseToken?: string;
    orderId?:       string;
    productType?:   number;
  };
  testNotification?: { version?: string };
}

interface PubSubEnvelope {
  message?: {
    data?:        string;
    messageId?:   string;
    publishTime?: string;
  };
  subscription?: string;
}

/** Base64 decode tolerant of url-safe alphabet + missing padding. */
function decodeBase64Json<T>(data: string): T | null {
  try {
    let s = data.replace(/\s+/g, "").replace(/-/g, "+").replace(/_/g, "/");
    const remainder = s.length % 4;
    if (remainder === 2) s += "==";
    else if (remainder === 3) s += "=";
    const bin = atob(s);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return JSON.parse(new TextDecoder().decode(bytes)) as T;
  } catch {
    return null;
  }
}

/**
 * Verify the Pub/Sub push OIDC token. Returns true when valid, false when
 * missing/invalid. Skipped (true) only when no audience is configured —
 * GOOGLE_PLAY_RTDN_AUDIENCE defaults to the prod route URL in wrangler, so
 * a deployed worker always verifies.
 */
async function verifyOidcToken(req: NextRequest, audience: string | null): Promise<boolean> {
  if (!audience) return true;
  const header = req.headers.get("authorization");
  const token = header?.startsWith("Bearer ") ? header.slice(7) : null;
  if (!token) return false;
  try {
    const { jwtVerify, createRemoteJWKSet } = await import("jose");
    const jwks = getGoogleJwks(createRemoteJWKSet);
    await jwtVerify(token, jwks, {
      issuer:   ["accounts.google.com", "https://accounts.google.com"],
      audience,
    });
    return true;
  } catch (err) {
    log.warn("google_play_oidc_invalid", { err });
    return false;
  }
}

type RemoteJwks = ReturnType<typeof createRemoteJWKSetFn>;
let jwksCache: RemoteJwks | null = null;
function getGoogleJwks(create: typeof createRemoteJWKSetFn): RemoteJwks {
  // jose caches fetched keys inside the set; keep one set per isolate.
  jwksCache ??= create(new URL("https://www.googleapis.com/oauth2/v3/certs"));
  return jwksCache;
}

export async function POST(req: NextRequest) {
  // Feature-dark: without config we could not verify anything against the
  // Play API, so nothing may be processed. 503 → Pub/Sub retries (and a
  // correctly-unconfigured project publishes nothing here anyway).
  const cfg = googlePlayConfig();
  if (!cfg) {
    return NextResponse.json({ error: "Not configured" }, { status: 503 });
  }

  if (!(await verifyOidcToken(req, cfg.rtdnAudience))) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  let envelope: PubSubEnvelope;
  try {
    envelope = (await req.json()) as PubSubEnvelope;
  } catch {
    return NextResponse.json({ error: "Malformed envelope" }, { status: 400 });
  }
  const messageId = envelope.message?.messageId;
  const data      = envelope.message?.data;
  if (!messageId || !data) {
    log.warn("google_play_webhook_malformed", { hasMessage: envelope.message != null });
    return NextResponse.json({ error: "Malformed envelope" }, { status: 400 });
  }

  const hint = decodeBase64Json<DeveloperNotification>(data);
  if (!hint) {
    log.warn("google_play_webhook_undecodable", { messageId });
    // Ack — redelivering an undecodable message forever helps nobody.
    return NextResponse.json({ received: true, dropped: true });
  }

  // Someone else's package (misconfigured topic) — ack, don't retry-loop.
  if (hint.packageName && hint.packageName !== cfg.packageName) {
    log.warn("google_play_wrong_package", { messageId, packageName: hint.packageName });
    return NextResponse.json({ received: true, dropped: true });
  }

  const subNotification = hint.subscriptionNotification;
  const webhookType = hint.testNotification
    ? "TEST"
    : subNotification
      ? (SUBSCRIPTION_NOTIFICATION_TYPES[subNotification.notificationType ?? -1] ??
         `SUBSCRIPTION_UNKNOWN_${subNotification.notificationType}`)
      : hint.voidedPurchaseNotification
        ? "VOIDED_PURCHASE"
        : "UNKNOWN";

  // Record immediately on receipt — every inbound notification gets a
  // webhook_events row regardless of handler success (Paddle-route pattern).
  let webhookRowId: string;
  try {
    const record = await recordWebhookEvent({
      source:      "google-play",
      payloadHash: messageId,
      webhookType,
      rawPayload:  JSON.stringify(hint),
    });
    if (record.isDuplicate) {
      const priorStatus = record.existingStatus;
      // Status-aware dedup, identical to the Paddle/Apple routes: processed /
      // processing short-circuit; dead_letter acks with a distinct alert;
      // failed / received REPROCESS so a transient error is never permanent.
      if (priorStatus === "processed" || priorStatus === "processing") {
        const env = await getEnvAsync().catch(() => null);
        if (env) writeMetric(env, "billing.webhook.duplicate", { label1: `google.${webhookType}` });
        return NextResponse.json({ received: true, duplicate: true });
      }
      if (priorStatus === "dead_letter") {
        log.error("webhook_event_dead_letter_retry", {
          messageId,
          webhookType,
          err: new Error(`Pub/Sub retried dead-lettered message ${messageId} (${webhookType})`),
          fingerprint: ["billing", "webhook_event_dead_letter_retry"],
        });
        const env = await getEnvAsync().catch(() => null);
        if (env) writeMetric(env, "billing.webhook.duplicate", { label1: `google.${webhookType}`, label2: "dead_letter" });
        return NextResponse.json({ received: true, duplicate: true });
      }
      webhookRowId = record.eventId;
      log.warn("webhook_event_reprocessing", { messageId, webhookType, priorStatus });
    } else {
      webhookRowId = record.eventId;
    }
  } catch (err) {
    log.error("webhook_record_insert_failed", { messageId, err });
    return NextResponse.json({ error: "Processing failed" }, { status: 500 });
  }

  try {
    const purchaseToken =
      subNotification?.purchaseToken ?? hint.voidedPurchaseNotification?.purchaseToken ?? null;

    if (hint.testNotification) {
      log.info("google_play_test_notification", { messageId });
    } else if (!purchaseToken) {
      // Data-carrying notification with no token — nothing to sync against;
      // ack so Pub/Sub stops retrying, but alert (shouldn't happen).
      log.error("google_play_notification_without_token", {
        messageId,
        webhookType,
        fingerprint: ["billing", "google_play_notification_without_token"],
      });
    } else {
      const env = await getEnvAsync();
      // Benign non-written outcomes (unknown_product, pending,
      // provider_conflict, unmatched, not_found) are already logged loudly
      // inside sync — ack them; only a THROW marks the event failed…
      const result = await syncGoogleSubscription(env, purchaseToken);
      // …EXCEPT an unacknowledged write: fail the event so Pub/Sub
      // redelivery retries the acknowledge before Google's 3-day refund.
      if (result.outcome === "written" && !result.acknowledged) {
        throw new Error("purchase written but acknowledge failed — retry via redelivery");
      }
    }

    await markEventProcessed(webhookRowId);

    {
      const env = await getEnvAsync().catch(() => null);
      if (env) writeMetric(env, "billing.webhook.processed", { label1: `google.${webhookType}` });
    }

    void writeAuditLog(req, {
      userId:       null,
      action:       "subscription.updated",
      resourceType: "subscription",
      resourceId:   messageId,
      success:      true,
      metadata:     { provider: "google", notificationType: webhookType },
    });

    return NextResponse.json({ received: true });
  } catch (err) {
    log.error("google_play_webhook_handler_failed", { messageId, webhookType, err });
    await markEventFailed(webhookRowId, err instanceof Error ? err.message : String(err)).catch(() => {});
    return NextResponse.json({ error: "Processing failed" }, { status: 500 });
  }
}
