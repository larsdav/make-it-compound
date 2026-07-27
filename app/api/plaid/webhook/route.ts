/**
 * POST /api/plaid/webhook
 *
 * Receives Plaid webhook events (transactions updated, item errors, etc.).
 *
 * Lifecycle inside this handler:
 *   1. Verify the Plaid-Verification JWT signature
 *   2. Compute payload hash and INSERT into webhook_events
 *      (duplicate hash → idempotent short-circuit, return 200)
 *   3. Hand the affected item to PLAID_QUEUE, or handle the code inline
 *   4. Resolve the webhook_events row for anything step 3 did NOT queue —
 *      nothing downstream would, and reconciliation would turn it into a
 *      sync we never asked for
 *   5. Return 200 immediately
 *
 * The actual sync runs out-of-band via the cron-triggered worker at
 * POST /api/jobs/process. We never block the webhook on Plaid API work.
 *
 * Reference: https://plaid.com/docs/api/webhooks/webhook-verification/
 */

import { NextResponse, type NextRequest } from "next/server";
import { importJWK, jwtVerify } from "jose";
import { createPlaidClient, callPlaid } from "@/lib/plaid";
import { detectPlaidWebhookTamper } from "@/lib/anomaly";
import { writeAuditLog } from "@/lib/audit";
import { validateResponse } from "@/lib/validate";
import { plaidVerificationKeySchema, type PlaidVerificationKey } from "@/schemas/plaid";
import { plaidWebhookEnvelopeSchema } from "@/schemas/api";
import { recordWebhookEvent, markEventProcessed } from "@/lib/queue/webhook-events";
import {
  getCachedWebhookVerificationKey,
  setCachedWebhookVerificationKey,
  invalidateCachedWebhookVerificationKey,
} from "@/lib/plaid/webhook-jwk-cache";
import { getEnvAsync } from "@/lib/cf-context";
import { sha256Hex } from "@/lib/crypto";
import { getClientIp } from "@/lib/request";
import { logger } from "@/lib/log";

const log = logger.child({ module: "api.plaid.webhook" });

function getIp(req: NextRequest): string | null {
  const ip = getClientIp(req.headers);
  return ip === "unknown" ? null : ip;
}

/**
 * Verify the Plaid-Verification JWT in the request header.
 * Returns { valid, reason?, bodyHash? }. The bodyHash is the same SHA-256
 * the JWT signed — we surface it so the caller can reuse it as the
 * idempotency key instead of recomputing.
 */
async function verifyPlaidSignature(
  req: NextRequest,
  rawBody: string,
): Promise<{ valid: boolean; reason?: string; bodyHash?: string; token?: string }> {
  const token = req.headers.get("plaid-verification");
  if (!token) return { valid: false, reason: "missing_plaid_verification_header" };

  let plaid: ReturnType<typeof createPlaidClient>;
  try {
    plaid = createPlaidClient();
  } catch {
    // Plaid not configured. Any DEPLOYED worker must fail closed — an unverified
    // webhook can flip plaid_items state (e.g. needs_reauth), so we never accept
    // one we can't authenticate. Gate on ENVIRONMENT (set on BOTH the prod and
    // the deployed dev worker; unset only in local `npm run dev`) — NOT NODE_ENV,
    // which OpenNext forces to "production" on the dev worker too, so the old
    // NODE_ENV check failed OPEN on deployed dev. Local dev still skips
    // verification but computes the hash so idempotency works.
    if (process.env.ENVIRONMENT) {
      return { valid: false, reason: "plaid_client_unavailable" };
    }
    const bodyHash = await sha256Hex(rawBody);
    return { valid: true, bodyHash, token };
  }

  try {
    const [headerB64] = token.split(".") as [string, ...string[]];
    const headerJson = Buffer.from(headerB64, "base64url").toString("utf8");
    const { kid } = JSON.parse(headerJson) as { kid?: string };
    if (!kid) return { valid: false, reason: "missing_kid_in_jwt" };

    const bodyHash = await sha256Hex(rawBody);

    // Plaid recommends caching the verification key by kid — keys rotate
    // rarely, so fetching on every single webhook delivery is wasted work
    // (see lib/plaid/webhook-jwk-cache.ts).
    const fetchKey = async (): Promise<PlaidVerificationKey> => {
      const { data: keyData } = await callPlaid(() =>
        plaid.webhookVerificationKeyGet({ key_id: kid })
      );
      return validateResponse(keyData, plaidVerificationKeySchema, { throwOnFail: false });
    };
    const verifySignature = async (validated: PlaidVerificationKey): Promise<Record<string, unknown>> => {
      const publicKey = await importJWK(
        validated.key as Parameters<typeof importJWK>[0],
        validated.key.alg as string,
      );
      const { payload } = await jwtVerify(token, publicKey, { maxTokenAge: "5 minutes" });
      return payload as Record<string, unknown>;
    };

    let payload: Record<string, unknown>;
    const cached = getCachedWebhookVerificationKey(kid);
    if (cached) {
      try {
        payload = await verifySignature(cached);
      } catch {
        // Cached key failed signature verification — the rotation edge.
        // Drop it and refetch once before giving up; a second failure
        // propagates to the outer catch below.
        invalidateCachedWebhookVerificationKey(kid);
        const fresh = await fetchKey();
        setCachedWebhookVerificationKey(kid, fresh);
        payload = await verifySignature(fresh);
      }
    } else {
      const fresh = await fetchKey();
      setCachedWebhookVerificationKey(kid, fresh);
      payload = await verifySignature(fresh);
    }

    const claimedHash = payload.request_body_sha256 as string | undefined;
    if (claimedHash !== bodyHash) return { valid: false, reason: "body_hash_mismatch" };
    return { valid: true, bodyHash, token };
  } catch (err) {
    return { valid: false, reason: err instanceof Error ? err.message : "verification_exception" };
  }
}

export async function POST(req: NextRequest) {
  const rawBody   = await req.text();
  const ip        = getIp(req);
  const userAgent = req.headers.get("user-agent");

  // ── 1. Signature verification ───────────────────────────────────────────────
  const verification = await verifyPlaidSignature(req, rawBody);
  if (!verification.valid) {
    log.warn("signature_invalid", { reason: verification.reason, ip, userAgent });
    if (process.env.NODE_ENV === "production") {
      void detectPlaidWebhookTamper({ ip, userAgent, reason: verification.reason });
    }
    return NextResponse.json({ error: "Invalid webhook signature" }, { status: 400 });
  }

  // ── 2. Parse + validate envelope ────────────────────────────────────────────
  let rawPayload: unknown;
  try {
    rawPayload = JSON.parse(rawBody);
  } catch {
    log.warn("json_parse_failed", { ip, bodyLength: rawBody.length });
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }

  const envelope = plaidWebhookEnvelopeSchema.safeParse(rawPayload);
  if (!envelope.success) {
    log.warn("envelope_schema_invalid", { issues: envelope.error.issues.map((i) => i.message), ip });
    return NextResponse.json({ error: "Invalid webhook payload" }, { status: 400 });
  }

  const { webhook_type: webhookType, webhook_code: webhookCode, item_id } = envelope.data;

  // ── 3. Store raw payload (idempotent insert) ────────────────────────────────
  // The body hash from the JWT is the natural idempotency key. If we already
  // have this payload on file, return 200 without re-doing work.
  const payloadHash = verification.bodyHash ?? (await sha256Hex(rawBody));

  let record: Awaited<ReturnType<typeof recordWebhookEvent>>;
  try {
    record = await recordWebhookEvent({
      source:           "plaid",
      payloadHash,
      webhookType,
      webhookCode,
      itemId:           item_id ?? null,
      rawPayload,
      signatureHeader:  verification.token ?? null,
    });
  } catch (err) {
    // If we can't even store the event, we shouldn't acknowledge it —
    // Plaid will redeliver, which is the right behaviour here.
    log.error("record_event_failed", { err });
    return NextResponse.json({ error: "Failed to record webhook" }, { status: 500 });
  }

  void writeAuditLog(req, {
    userId:       null,
    action:       "plaid.webhook_received",
    resourceType: "webhook_event",
    resourceId:   record.eventId,
    success:      true,
    metadata: {
      webhook_type: webhookType,
      webhook_code: webhookCode,
      item_id,
      duplicate:    record.isDuplicate,
    },
  });

  if (record.isDuplicate) {
    // Status-aware duplicate handling (2026-07-01 — the Plaid twin of the
    // Paddle BILL-2 fix). Only a successfully-handled (`processed`) or
    // in-flight (`processing`) prior delivery is a true duplicate. A row stuck
    // at `failed` (the consumer's handler threw) or `received` (a prior
    // attempt died between recording and enqueueing) must be REPROCESSED on
    // Plaid's redelivery — short-circuiting on isDuplicate alone made a
    // transient failure permanent. Re-enqueueing is safe: sync is
    // cursor-idempotent, so a double trigger coalesces.
    const priorStatus = record.existingStatus;
    // Unknown status (helper predates the field / status read failed) keeps
    // the conservative pre-2026-07-01 short-circuit rather than risking an
    // unbounded reprocess loop.
    if (priorStatus == null || priorStatus === "processed" || priorStatus === "processing") {
      log.info("webhook_duplicate", { webhookType, webhookCode, itemId: item_id, eventId: record.eventId });
      return NextResponse.json({ received: true, duplicate: true });
    }
    if (priorStatus === "dead_letter") {
      // An operator explicitly gave up on this event. Acknowledge (200) so
      // Plaid stops retrying, but alert distinctly (the err makes it a Sentry
      // Issue) rather than silently reprocessing forever.
      log.error("webhook_event_dead_letter_retry", {
        webhookType, webhookCode, itemId: item_id, eventId: record.eventId,
        err: new Error(`Plaid retried dead-lettered webhook event ${record.eventId} (${webhookType}/${webhookCode})`),
        fingerprint: ["plaid", "webhook_event_dead_letter_retry"],
      });
      return NextResponse.json({ received: true, duplicate: true });
    }
    // `failed` / `received` → fall through and re-run the enqueue against the
    // EXISTING row so the consumer's markEventProcessed/Failed update it in place.
    log.warn("webhook_event_reprocessing", { webhookType, webhookCode, itemId: item_id, eventId: record.eventId, priorStatus });
  }

  log.info("webhook_received", { webhookType, webhookCode, itemId: item_id, eventId: record.eventId });

  // ── 4. Enqueue work based on webhook type ───────────────────────────────────
  // Sync only ever triggers via this branch — there is no scheduled
  // polling. Processing happens in the cron-triggered worker at
  // /api/jobs/process — never inline here.
  //
  // Set as soon as a branch decides this event belongs to PLAID_QUEUE —
  // BEFORE the send, not on its success. Attempted-and-failed must look the
  // same as handed-off here: the row stays 'received' so reconciliation can
  // retry it (that failure IS what the backstop is for). Every branch that
  // never attempts a send — a code we deliberately no-op, an ITEM webhook
  // handled inline below, an unknown type, a null item_id — is TERMINAL and
  // resolves the event itself after the switch.
  let queueHandoffAttempted = false;
  if (item_id) {
    switch (webhookType) {
      case "TRANSACTIONS":
        // SYNC_UPDATES_AVAILABLE is the modern code; HISTORICAL_UPDATE /
        // INITIAL_UPDATE / DEFAULT_UPDATE are legacy /transactions/get-era
        // codes that still arrive for some integrations. All four mean
        // "there are transactions to fetch" — enqueue.
        if (
          webhookCode === "SYNC_UPDATES_AVAILABLE" ||
          webhookCode === "INITIAL_UPDATE"         ||
          webhookCode === "HISTORICAL_UPDATE"      ||
          webhookCode === "DEFAULT_UPDATE"
        ) {
          // Send to the Cloudflare Queue. The consumer worker auto-fires
          // and runs lib/plaid/sync directly with its own env — no cron,
          // no D1 bridge table. The webhook_events table provides dedup
          // (record.eventId is hashed from the payload).
          const env = await getEnvAsync();
          queueHandoffAttempted = true;
          await env.PLAID_QUEUE.send({
            kind:           "webhook",
            webhookType,
            webhookCode,
            itemId:         item_id,
            webhookEventId: record.eventId,
            receivedAt:     new Date().toISOString(),
          }).catch((err) => {
            log.error("queue_send_failed", { itemId: item_id, err });
          });
        }
        // TRANSACTIONS_REMOVED also arrives via /sync's removed[] payload
        // so no extra handler needed here.
        break;

      case "HOLDINGS":
        // Plaid Investments — Plaid pings us when holdings change
        // (typically daily post-market-close) or after the initial pull
        // completes. Both webhook codes mean "call /investments/holdings/
        // get to refresh". The consumer worker routes to
        // syncInvestmentHoldings. Gated by PLAID_INVESTMENTS_ENABLED in
        // the sync function itself.
        if (webhookCode === "DEFAULT_UPDATE" || webhookCode === "HISTORICAL_UPDATE") {
          const env = await getEnvAsync();
          queueHandoffAttempted = true;
          await env.PLAID_QUEUE.send({
            kind:           "webhook",
            webhookType,
            webhookCode,
            itemId:         item_id,
            webhookEventId: record.eventId,
            receivedAt:     new Date().toISOString(),
          }).catch((err) => {
            log.error("queue_send_failed_holdings", { itemId: item_id, err });
          });
        }
        break;

      case "RECURRING_TRANSACTIONS":
        // Plaid detected new or updated recurring streams for this item.
        // DEFAULT_UPDATE fires when streams are added/modified after initial
        // detection; HISTORICAL_UPDATE fires after the first full analysis.
        if (webhookCode === "DEFAULT_UPDATE" || webhookCode === "HISTORICAL_UPDATE") {
          const env = await getEnvAsync();
          queueHandoffAttempted = true;
          await env.PLAID_QUEUE.send({
            kind:           "webhook",
            webhookType,
            webhookCode,
            itemId:         item_id,
            webhookEventId: record.eventId,
            receivedAt:     new Date().toISOString(),
          }).catch((err) => {
            log.error("queue_send_failed_recurring", { itemId: item_id, err });
          });
        }
        break;

      case "ITEM":
        if (webhookCode === "ERROR") {
          // Plaid bundles the underlying error in the payload.error object.
          // We pull it out and flip the Item state appropriately. The most
          // common case is ITEM_LOGIN_REQUIRED which surfaces a re-auth
          // banner to the user; other ERROR codes just get recorded.
          const errorPayload = (rawPayload as { error?: { error_code?: string; error_message?: string } }).error;
          const errorCode    = errorPayload?.error_code;
          const errorMessage = errorPayload?.error_message ?? "Unknown Plaid item error";
          await handleItemError(item_id, errorCode ?? "UNKNOWN", errorMessage);
        } else if (webhookCode === "PENDING_EXPIRATION" || webhookCode === "USER_PERMISSION_REVOKED") {
          // User-side revocation — the connection is dead. Flag as needs_reauth.
          await flagItemNeedsReauth(item_id, "User revoked access at Plaid.");
        } else if (webhookCode === "LOGIN_REPAIRED") {
          // User successfully re-authenticated via Plaid Link — clear the
          // needs_reauth state so the reconnect banner disappears.
          await handleLoginRepaired(item_id);
        }
        // NEW_ACCOUNTS_AVAILABLE / WEBHOOK_UPDATE_ACKNOWLEDGED: nothing to do.
        break;

      default:
        break;
    }
  }

  // ── 4. Resolve events nothing downstream will ever touch ────────────────────
  // Most Plaid webhook codes are terminal HERE: they're either handled inline
  // (the ITEM branch above) or a deliberate no-op (TRANSACTIONS_REMOVED — the
  // removals ride /sync's removed[]; RECURRING_TRANSACTIONS_UPDATE;
  // INVESTMENTS_TRANSACTIONS; NEW_ACCOUNTS_AVAILABLE;
  // WEBHOOK_UPDATE_ACKNOWLEDGED; any unrecognised type). Only the branches
  // that reach PLAID_QUEUE get a consumer to mark them processed.
  //
  // Leaving the rest at 'received' is not inert: reenqueueStuckEvents()
  // (lib/queue/reconciliation.ts) re-enqueues EVERY 'received' event older
  // than 30 min that carries an item_id, which schedules a full
  // /transactions/sync the webhook never asked for. In prod that fired for
  // every TRANSACTIONS_REMOVED (153) + RECURRING_TRANSACTIONS_UPDATE (42) +
  // INVESTMENTS_TRANSACTIONS (9) delivery since 2026-05-29 — each one a
  // redundant sync ~30-50 min after the webhook landed, and, for an Item with
  // no cursor, a full 24-month /transactions/get re-pull (+ Enrich cost).
  // Marking them processed here keeps reconciliation as what it's documented
  // to be: a backstop for events that genuinely fell through, not a second
  // sync trigger. A branch that ATTEMPTED a send and failed is excluded on
  // purpose — that IS the case reconciliation exists for.
  if (!queueHandoffAttempted) {
    await markEventProcessed(record.eventId).catch((err) =>
      log.warn("terminal_event_mark_failed", { eventId: record.eventId, webhookType, webhookCode, err }),
    );
  }

  return NextResponse.json({ received: true, event_id: record.eventId });
}

// ── ITEM-webhook helpers ────────────────────────────────────────────────────

/**
 * Apply a Plaid ITEM:ERROR webhook to plaid_items. ITEM_LOGIN_REQUIRED is
 * the one that drives the in-app re-auth banner; other error codes are
 * just recorded so the staleness check can find them.
 */
async function handleItemError(plaidItemId: string, errorCode: string, errorMessage: string): Promise<void> {
  const { getEnvAsync } = await import("@/lib/cf-context");
  const env = await getEnvAsync();
  const now = new Date().toISOString();

  if (errorCode === "ITEM_LOGIN_REQUIRED") {
    log.warn("item_login_required", { plaidItemId, errorCode });
    await env.DB_CORE
      .prepare(
        `UPDATE plaid_items SET
           status = 'needs_reauth',
           requires_reauth_at = ?,
           last_error_at = ?,
           last_error = ?,
           updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
         WHERE item_id = ? AND status != 'disconnected'`,
      )
      .bind(now, now, errorMessage, plaidItemId)
      .run();
    return;
  }

  // Record + leave status alone — sync attempts will retry.
  log.warn("item_error_recorded", { plaidItemId, errorCode, errorMessage });
  await env.DB_CORE
    .prepare(
      `UPDATE plaid_items SET last_error = ?, last_error_at = ?,
         updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
       WHERE item_id = ? AND status != 'disconnected'`,
    )
    .bind(errorMessage, now, plaidItemId)
    .run();
}

async function flagItemNeedsReauth(plaidItemId: string, reason: string): Promise<void> {
  log.warn("item_needs_reauth", { plaidItemId, reason });
  const { getEnvAsync } = await import("@/lib/cf-context");
  const env = await getEnvAsync();
  const now = new Date().toISOString();
  await env.DB_CORE
    .prepare(
      `UPDATE plaid_items SET
         status = 'needs_reauth',
         requires_reauth_at = ?,
         last_error_at = ?,
         last_error = ?,
         updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
       WHERE item_id = ? AND status != 'disconnected'`,
    )
    .bind(now, now, reason, plaidItemId)
    .run();
}

/**
 * Handle Plaid ITEM:LOGIN_REPAIRED webhook. The user successfully
 * re-authenticated via Plaid Link — restore the item to 'active' and
 * clear the requires_reauth_at timestamp so the reconnect banner disappears.
 */
async function handleLoginRepaired(plaidItemId: string): Promise<void> {
  log.info("item_login_repaired", { plaidItemId });
  const { getEnvAsync } = await import("@/lib/cf-context");
  const env = await getEnvAsync();

  // Look up the item owner so we can bust recurring caches.
  const item = await env.DB_CORE
    .prepare("SELECT user_id FROM plaid_items WHERE item_id = ? LIMIT 1")
    .bind(plaidItemId)
    .first<{ user_id: string }>();

  await env.DB_CORE
    .prepare(
      `UPDATE plaid_items SET
         status = 'active',
         requires_reauth_at = NULL,
         last_error = NULL,
         updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
       WHERE item_id = ? AND status != 'disconnected'`,
    )
    .bind(plaidItemId)
    .run();

  if (item) {
    // Notify the user that their connection has been repaired.
    try {
      const { notify } = await import("@/lib/notifications");
      void notify({
        userId:    item.user_id,
        type:      "plaid_connected",
        title:     "Bank connection restored",
        body:      "Your bank connection was successfully repaired. Your transactions will sync automatically.",
        actionUrl: "/app/accounts",
        dedupeId:  `login_repaired:${plaidItemId}`,
      }, env);
    } catch {
      // Non-fatal — item state is already fixed.
    }

    // Bust recurring/dashboard caches so the next load reflects the
    // restored connection.
    try {
      const { invalidateRecurringCaches } = await import("@/lib/recurring");
      await invalidateRecurringCaches(item.user_id, env);
    } catch {
      // Non-fatal — TTL will expire naturally.
    }
  }
}
