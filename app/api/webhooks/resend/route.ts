/**
 * POST /api/webhooks/resend
 *
 * Resend uses the Svix webhook standard. Every request includes:
 *   • `svix-id`         unique per delivery
 *   • `svix-timestamp`  unix seconds at delivery time
 *   • `svix-signature`  "v1,<base64sig> v1,<base64sig> ..." (multiple sigs
 *                       supported during key rotation)
 *
 * The HMAC-SHA256 secret comes from the env var `RESEND_WEBHOOK_SECRET`
 * (format: `whsec_<base64>` — we decode the base64 part). The signed
 * content is `${svix_id}.${svix_timestamp}.${rawBody}`.
 *
 * Event types we record (Resend's enum):
 *   email.sent, email.delivered, email.delivery_delayed,
 *   email.opened, email.clicked, email.bounced, email.complained
 *
 * Bounce + complaint events also trigger an admin notification so the
 * platform admin sees deliverability problems without grepping logs.
 */

import { NextResponse, type NextRequest } from "next/server";
import { createHmac, timingSafeEqual } from "node:crypto";
import { createAdminClient } from "@/lib/supabase/admin";
import { notify } from "@/lib/notifications";

const REPLAY_WINDOW_SECONDS = 5 * 60;

interface ResendEvent {
  type:       string;
  created_at: string;          // ISO
  data?: {
    email_id?:  string;
    to?:        string | string[];
    subject?:   string;
    [k: string]: unknown;
  };
}

function verifySvixSignature(rawBody: string, headers: Headers, secret: string): boolean {
  const svixId        = headers.get("svix-id");
  const svixTimestamp = headers.get("svix-timestamp");
  const svixSignature = headers.get("svix-signature");
  if (!svixId || !svixTimestamp || !svixSignature) return false;

  // Replay protection — reject anything outside ±5 min.
  const tsSec = parseInt(svixTimestamp, 10);
  if (!Number.isFinite(tsSec)) return false;
  const nowSec = Math.floor(Date.now() / 1000);
  if (Math.abs(nowSec - tsSec) > REPLAY_WINDOW_SECONDS) return false;

  // The webhook secret is base64-encoded after the `whsec_` prefix.
  const rawSecret = secret.startsWith("whsec_") ? secret.slice(6) : secret;
  let keyBuf: Buffer;
  try {
    keyBuf = Buffer.from(rawSecret, "base64");
  } catch {
    return false;
  }
  if (keyBuf.length === 0) return false;

  const signedPayload = `${svixId}.${svixTimestamp}.${rawBody}`;
  const computed = createHmac("sha256", keyBuf).update(signedPayload).digest("base64");
  const computedBuf = Buffer.from(computed, "base64");

  // svix-signature can be space-delimited list of versions like
  // "v1,<sig1> v1,<sig2>". We accept the request if ANY v1 entry matches.
  for (const entry of svixSignature.split(" ")) {
    const [version, providedSig] = entry.split(",");
    if (version !== "v1" || !providedSig) continue;
    let providedBuf: Buffer;
    try {
      providedBuf = Buffer.from(providedSig, "base64");
    } catch {
      continue;
    }
    if (providedBuf.length === computedBuf.length && timingSafeEqual(providedBuf, computedBuf)) {
      return true;
    }
  }
  return false;
}

export async function POST(req: NextRequest): Promise<NextResponse> {
  const secret = process.env.RESEND_WEBHOOK_SECRET;
  // No secret configured = no webhook accepted. 404 instead of 503 so the
  // route can't be enumerated.
  if (!secret) return new NextResponse(null, { status: 404 });

  const rawBody = await req.text();

  if (!verifySvixSignature(rawBody, req.headers, secret)) {
    // Distinct status so legitimate misconfiguration shows up in our logs
    // without giving an attacker enumeration signal.
    return NextResponse.json({ error: "Invalid signature" }, { status: 400 });
  }

  let event: ResendEvent;
  try {
    event = JSON.parse(rawBody) as ResendEvent;
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }

  const admin = createAdminClient();
  const recipient = Array.isArray(event.data?.to) ? event.data?.to[0] : event.data?.to;

  // Idempotent insert via the (resend_id, event_type, occurred_at) unique
  // constraint. Svix retries on non-2xx, so we want duplicates to no-op.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const payload = event as unknown as any;
  const { error } = await admin.from("email_events").insert({
    resend_id:  event.data?.email_id ?? null,
    event_type: event.type,
    recipient:  recipient ?? "unknown",
    subject:    event.data?.subject ?? null,
    payload,
    occurred_at: event.created_at,
  });
  // Unique-violation is fine (duplicate retry); other errors get logged.
  if (error && !/duplicate key|unique/i.test(error.message)) {
    console.error("[resend/webhook] insert failed:", error.message);
  }

  // Bounce / complaint → tell the admin in-app so they spot deliverability
  // problems without grepping the email_events table.
  if (event.type === "email.bounced" || event.type === "email.complained") {
    const adminEmail = process.env.ADMIN_EMAIL?.toLowerCase();
    if (adminEmail) {
      const { data: { users } } = await admin.auth.admin.listUsers({ perPage: 1000 });
      const adminUser = users.find((u) => u.email?.toLowerCase() === adminEmail);
      if (adminUser) {
        void notify({
          userId:    adminUser.id,
          type:      "system",
          title:     `Email ${event.type === "email.bounced" ? "bounced" : "complaint"} — ${recipient ?? "?"}`,
          body:      event.data?.subject ?? "Open the admin email log for full details.",
          actionUrl: "/admin/audit",
          metadata:  { resend_event: event.type, recipient },
        });
      }
    }
  }

  return NextResponse.json({ received: true });
}
