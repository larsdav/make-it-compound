/**
 * POST /api/plaid/webhook
 *
 * Receives Plaid webhook events (transactions updated, item errors, etc.).
 *
 * Security: Plaid signs every webhook with a JWT. We verify the signature
 * using Plaid's /webhook_verification_key/get endpoint before processing
 * any payload. An invalid signature fires an anomaly alert and returns 400.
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

function getIp(req: NextRequest): string | null {
  return (
    req.headers.get("cf-connecting-ip") ??
    req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ??
    null
  );
}

/**
 * Verify the Plaid-Verification JWT in the request header.
 *
 * Plaid sends a `Plaid-Verification` header containing a JWT. The JWT's
 * `kid` claim identifies which key to fetch from Plaid's JWKS endpoint.
 * We decode the header, fetch the key, then verify the JWT and check that
 * the body hash matches `request_body_sha256` in the JWT payload.
 *
 * We use the `jose` library which is edge-compatible (no Node crypto APIs).
 */
async function verifyPlaidSignature(req: NextRequest, rawBody: string): Promise<{ valid: boolean; reason?: string }> {
  const token = req.headers.get("plaid-verification");
  if (!token) return { valid: false, reason: "missing_plaid_verification_header" };

  let plaid: ReturnType<typeof createPlaidClient>;
  try {
    plaid = createPlaidClient();
  } catch {
    // Plaid not configured — skip verification in dev environments
    return { valid: true };
  }

  try {
    // Decode the JWT header to get the key ID
    const [headerB64] = token.split(".") as [string, ...string[]];
    const headerJson = Buffer.from(headerB64, "base64url").toString("utf8");
    const { kid } = JSON.parse(headerJson) as { kid?: string };
    if (!kid) return { valid: false, reason: "missing_kid_in_jwt" };

    // Fetch the verification key from Plaid — wrapped with retry + timeout,
    // and validate the response shape so a Plaid API change can't silently
    // break signature verification.
    const { data: keyData } = await callPlaid(() =>
      plaid.webhookVerificationKeyGet({ key_id: kid })
    );
    const validated = validateResponse(keyData, plaidVerificationKeySchema, { throwOnFail: false });
    const key = validated.key;

    const publicKey = await importJWK(key as Parameters<typeof importJWK>[0], key.alg as string);

    const { payload } = await jwtVerify(token, publicKey, {
      maxTokenAge: "5 minutes", // reject stale webhooks
    });

    // Verify body hash
    const encoder = new TextEncoder();
    const bodyBytes = encoder.encode(rawBody);
    const hashBuffer = await crypto.subtle.digest("SHA-256", bodyBytes);
    const hashHex = Array.from(new Uint8Array(hashBuffer))
      .map(b => b.toString(16).padStart(2, "0"))
      .join("");

    const claimedHash = (payload as Record<string, unknown>).request_body_sha256 as string | undefined;
    if (claimedHash !== hashHex) {
      return { valid: false, reason: "body_hash_mismatch" };
    }

    return { valid: true };
  } catch (err) {
    return { valid: false, reason: err instanceof Error ? err.message : "verification_exception" };
  }
}

export async function POST(req: NextRequest) {
  const rawBody = await req.text();
  const ip = getIp(req);
  const userAgent = req.headers.get("user-agent");

  const { valid, reason } = await verifyPlaidSignature(req, rawBody);

  if (!valid) {
    void detectPlaidWebhookTamper({ ip, userAgent, reason });
    return NextResponse.json({ error: "Invalid webhook signature" }, { status: 400 });
  }

  let rawPayload: unknown;
  try {
    rawPayload = JSON.parse(rawBody);
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }

  // Validate the webhook envelope — type, code, and item_id all bounded.
  const envelope = plaidWebhookEnvelopeSchema.safeParse(rawPayload);
  if (!envelope.success) {
    return NextResponse.json({ error: "Invalid webhook payload" }, { status: 400 });
  }

  const { webhook_type: webhookType, webhook_code: webhookCode, item_id } = envelope.data;

  void writeAuditLog(req, {
    userId: null,
    action: "plaid.sync",
    resourceType: "plaid_item",
    resourceId: item_id,
    success: true,
    metadata: { webhook_type: webhookType, webhook_code: webhookCode },
  });

  // Route to the appropriate handler based on webhook type.
  // Handlers are added here as Plaid sync is built out.
  switch (webhookType) {
    case "TRANSACTIONS":
      // TODO: trigger transactions sync for the item_id
      break;
    case "ITEM":
      if (webhookCode === "ERROR") {
        // TODO: mark plaid_item as needs_reauth
      }
      break;
    default:
      break;
  }

  return NextResponse.json({ received: true });
}
