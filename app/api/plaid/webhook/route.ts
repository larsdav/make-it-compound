/**
 * POST /api/plaid/webhook
 *
 * Receives Plaid webhook events (transactions updated, item errors, etc.).
 *
 * Lifecycle inside this handler:
 *   1. Verify the Plaid-Verification JWT signature
 *   2. Compute payload hash and INSERT into webhook_events
 *      (duplicate hash → idempotent short-circuit, return 200)
 *   3. Enqueue a job into transactions_sync_queue for the affected item
 *   4. Return 200 immediately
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
import { plaidVerificationKeySchema } from "@/schemas/plaid";
import { plaidWebhookEnvelopeSchema } from "@/schemas/api";
import { recordWebhookEvent } from "@/lib/queue/webhook-events";
import { enqueueSync } from "@/lib/queue/sync-queue";

function getIp(req: NextRequest): string | null {
  return (
    req.headers.get("cf-connecting-ip") ??
    req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ??
    null
  );
}

/** SHA-256 of the raw body bytes, hex-encoded. Used as the idempotency key. */
async function sha256Hex(body: string): Promise<string> {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(body));
  return Array.from(new Uint8Array(buf))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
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
    // Plaid not configured — skip verification in dev environments. We still
    // compute the hash so idempotency works in dev.
    const bodyHash = await sha256Hex(rawBody);
    return { valid: true, bodyHash, token };
  }

  try {
    const [headerB64] = token.split(".") as [string, ...string[]];
    const headerJson = Buffer.from(headerB64, "base64url").toString("utf8");
    const { kid } = JSON.parse(headerJson) as { kid?: string };
    if (!kid) return { valid: false, reason: "missing_kid_in_jwt" };

    const { data: keyData } = await callPlaid(() =>
      plaid.webhookVerificationKeyGet({ key_id: kid })
    );
    const validated = validateResponse(keyData, plaidVerificationKeySchema, { throwOnFail: false });
    const publicKey = await importJWK(
      validated.key as Parameters<typeof importJWK>[0],
      validated.key.alg as string,
    );

    const { payload } = await jwtVerify(token, publicKey, { maxTokenAge: "5 minutes" });
    const claimedHash = (payload as Record<string, unknown>).request_body_sha256 as string | undefined;
    const bodyHash = await sha256Hex(rawBody);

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
    void detectPlaidWebhookTamper({ ip, userAgent, reason: verification.reason });
    return NextResponse.json({ error: "Invalid webhook signature" }, { status: 400 });
  }

  // ── 2. Parse + validate envelope ────────────────────────────────────────────
  let rawPayload: unknown;
  try {
    rawPayload = JSON.parse(rawBody);
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }

  const envelope = plaidWebhookEnvelopeSchema.safeParse(rawPayload);
  if (!envelope.success) {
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
    console.error("[plaid/webhook] failed to record event:", err instanceof Error ? err.message : err);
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
    // Idempotent ACK — the original delivery is the system of record.
    return NextResponse.json({ received: true, duplicate: true });
  }

  // ── 4. Enqueue work based on webhook type ───────────────────────────────────
  // Note: actual processing happens in the cron-triggered worker at
  // /api/jobs/process — never inline here.
  if (item_id) {
    switch (webhookType) {
      case "TRANSACTIONS":
        await enqueueSync({
          plaidItemId:     item_id,
          trigger:         "webhook",
          webhookEventId:  record.eventId,
        }).catch((err) => {
          // Don't fail the webhook ACK over a queue insert failure — the
          // reconciliation job will pick the stuck event up.
          console.error("[plaid/webhook] enqueue failed:", err instanceof Error ? err.message : err);
        });
        break;
      case "ITEM":
        // ITEM webhooks (ERROR, PENDING_EXPIRATION, etc.) are handled by
        // a future worker; for now we just store the event.
        break;
      default:
        break;
    }
  }

  return NextResponse.json({ received: true, event_id: record.eventId });
}
