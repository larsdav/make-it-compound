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
 * Bounce + complaint events are logged as warnings (no in-app notification)
 * AND — since 2026-07-07 — written to the KV suppression list
 * (lib/email/bounce-suppression.ts): PERMANENT bounces suppress deferrable
 * digest mail for 90d, complaints for 365d. Transient bounces never suppress.
 * On that SAME permanent-bounce/complaint condition — since 2026-07-10 — the
 * address is also best-effort removed from the Resend marketing Contact list
 * (lib/marketing/audience.ts removeMarketingContact, the same helper account
 * deletion uses) so a dead/complained address doesn't keep billing as a
 * Contact forever. Failure never fails the webhook ack.
 */

import { NextResponse, type NextRequest } from "next/server";
import { createHmac, timingSafeEqual } from "node:crypto";
import { Resend } from "resend";
import { getEnvAsync } from "@/lib/cf-context";
import { markEmailSuppressed } from "@/lib/email/bounce-suppression";
import { removeMarketingContact } from "@/lib/marketing/audience";
import { logger } from "@/lib/log";

const log = logger.child({ module: "api.webhooks.resend" });

/**
 * Keep the in-app newsletter / product-update toggles
 * (notification_preferences) in lock-step with Resend when a subscriber
 * changes their state via Resend's hosted unsubscribe page (the
 * {{{RESEND_UNSUBSCRIBE_URL}}} link in marketing mail). Without this, an app
 * user who unsubscribes from the hosted page would still see the in-app toggle
 * as "on". Best-effort — newsletter-only subscribers (no app account) are
 * skipped, and any failure just leaves the local toggle until the next change.
 */
/**
 * Resolve an app user id from an email via an INDEXED D1 lookup:
 * `WHERE LOWER(email) = ?` is satisfied by the EXPRESSION index
 * idx_profiles_email_lower ON profiles(LOWER(email)) (migration 0123), so it
 * seeks rather than scans and has no row ceiling. (A plain index on the raw
 * column — idx_profiles_email, migration 0073 — cannot serve a LOWER(email)
 * predicate; before 0123 this query fell back to a full table scan of
 * profiles.)
 *
 * No Supabase admin `listUsers()` fallback (removed 2026-07-10): that scan is
 * capped at `perPage:1000` — Supabase's own page ceiling — and reading page 1
 * only silently reintroduced the exact >1000-user cap this indexed lookup was
 * built to fix (the bug the D1 index itself replaced, now hiding one call
 * deeper). A miss or lookup error here returns null; the only caller
 * (`reconcileMarketingPrefs`) already treats null as "newsletter-only
 * subscriber — no local prefs to sync" and returns early, so this degrades
 * gracefully instead of silently mis-scanning past the 1000th user.
 */
async function resolveUserIdByEmail(
  db: import("@cloudflare/workers-types").D1Database,
  email: string,
): Promise<string | null> {
  const lower = email.toLowerCase();
  try {
    const row = await db
      .prepare("SELECT id FROM profiles WHERE LOWER(email) = ? LIMIT 1")
      .bind(lower)
      .first<{ id: string }>();
    return row?.id ?? null;
  } catch (err) {
    log.warn("resolve_user_id_by_email_failed", { err });
    return null;
  }
}

async function reconcileMarketingPrefs(
  env: Record<string, unknown>,
  email: string,
): Promise<void> {
  const apiKey = (env.RESEND_MARKETING_API_KEY as string | undefined) ?? process.env.RESEND_MARKETING_API_KEY;
  const newsletterTopic = (env.RESEND_TOPIC_NEWSLETTER_ID as string | undefined) ?? process.env.RESEND_TOPIC_NEWSLETTER_ID;
  const productTopic = (env.RESEND_TOPIC_PRODUCT_UPDATES_ID as string | undefined) ?? process.env.RESEND_TOPIC_PRODUCT_UPDATES_ID;
  const db = env.DB_CORE as import("@cloudflare/workers-types").D1Database | undefined;
  if (!apiKey || !db) return;

  const resend = new Resend(apiKey);

  // Authoritative current state from Resend (don't trust the webhook payload's
  // exact shape): the global unsubscribe flag + per-topic subscriptions.
  const [contact, topics] = await Promise.all([
    resend.contacts.get({ email }).catch(() => null),
    resend.contacts.topics.list({ email }).catch(() => null),
  ]);
  const globallyUnsubbed = contact?.data?.unsubscribed === true;
  const topicList = (topics?.data?.data ?? []) as Array<{ id: string; subscription: "opt_in" | "opt_out" }>;
  const topicState = (id?: string): boolean | null => {
    if (!id) return null;
    const t = topicList.find((x) => x.id === id);
    return t ? t.subscription === "opt_in" : null;
  };

  // Resolve the app user by email via the indexed LOWER(email) lookup.
  const userId = await resolveUserIdByEmail(db, email);
  if (!userId) return; // newsletter-only subscriber — no local prefs to sync

  const newsletterOn = globallyUnsubbed ? false : topicState(newsletterTopic);
  const productOn = globallyUnsubbed ? false : topicState(productTopic);

  const sets: string[] = [];
  const vals: number[] = [];
  if (newsletterOn !== null) { sets.push("newsletter_enabled = ?"); vals.push(newsletterOn ? 1 : 0); }
  if (productOn !== null) { sets.push("product_updates_enabled = ?"); vals.push(productOn ? 1 : 0); }
  if (sets.length === 0) return;

  await db.prepare(
    `INSERT INTO notification_preferences (id, user_id) VALUES (?, ?)
     ON CONFLICT(user_id) DO NOTHING`,
  ).bind(crypto.randomUUID(), userId).run();
  await db.prepare(
    `UPDATE notification_preferences SET ${sets.join(", ")},
       updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
     WHERE user_id = ?`,
  ).bind(...vals, userId).run();
  log.info("marketing_prefs_reconciled", { newsletterOn, productOn, globallyUnsubbed });
}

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

export async function POST(req: NextRequest): Promise<Response> {
  // Read CF env first — secrets are NOT available via process.env on the
  // Cloudflare Workers runtime; they must come from the context binding.
  const env = await getEnvAsync();

  // Rotation support: accept current + previous secret. Set
  // RESEND_WEBHOOK_SECRET_PREVIOUS during the rotation window; leave it
  // unset once the new endpoint is fully cut over.
  const secrets = [
    env.RESEND_WEBHOOK_SECRET,
    env.RESEND_WEBHOOK_SECRET_PREVIOUS,
  ].filter((s): s is string => typeof s === "string" && s.length > 0);
  // No secret configured = no webhook accepted. 404 instead of 503 so the
  // route can't be enumerated.
  if (secrets.length === 0) return new NextResponse(null, { status: 404 });

  const rawBody = await req.text();

  const signatureValid = secrets.some((s) => verifySvixSignature(rawBody, req.headers, s));
  if (!signatureValid) {
    // Distinct status so legitimate misconfiguration shows up in our logs
    // without giving an attacker enumeration signal.
    log.warn("signature_invalid", { svixId: req.headers.get("svix-id") });
    return NextResponse.json({ error: "Invalid signature" }, { status: 400 });
  }

  let event: ResendEvent;
  try {
    event = JSON.parse(rawBody) as ResendEvent;
  } catch {
    log.warn("json_parse_failed", { svixId: req.headers.get("svix-id"), bodyLength: rawBody.length });
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }
  const recipient = Array.isArray(event.data?.to) ? event.data?.to[0] : event.data?.to;

  log.info("event_received", { svixId: req.headers.get("svix-id"), eventType: event.type, emailId: event.data?.email_id, recipient });

  // Use svix-id as the row id so a duplicate webhook delivery (Svix
  // retries on any non-2xx) silently no-ops via INSERT OR IGNORE.
  const svixId = req.headers.get("svix-id")!;
  let inserted = false;
  try {
    const res = await env.DB_AUDIT
      .prepare(
        `INSERT OR IGNORE INTO email_events
           (id, resend_id, event_type, recipient, subject, payload, occurred_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(
        svixId,
        event.data?.email_id ?? null,
        event.type,
        recipient ?? "unknown",
        event.data?.subject ?? null,
        JSON.stringify(event),
        event.created_at,
      )
      .run();
    inserted = (res.meta?.changes ?? 0) > 0;
  } catch (err) {
    log.error("insert_failed", { err });
  }

  // Bump the monthly send counter on the first delivery of an `email.sent`
  // event only. Skipping when `inserted=false` keeps the counter accurate
  // through Svix retries.
  if (inserted && event.type === "email.sent") {
    // Bucket by the SEND time (event.created_at), not processing time. Svix
    // retries/delivery can lag minutes-to-hours, so a `new Date()` month would
    // miscount sends made just before a month boundary — and diverge from the
    // inline trackEmailSend() path, which keys off the send month.
    const created = event.created_at ? new Date(event.created_at) : null;
    const month = (created && !Number.isNaN(created.getTime()) ? created : new Date())
      .toISOString().slice(0, 7);
    try {
      await env.DB_AUDIT
        .prepare(
          `INSERT INTO email_send_counters (period_month, count)
           VALUES (?, 1)
           ON CONFLICT(period_month) DO UPDATE SET
             count = count + 1,
             updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')`,
        )
        .bind(month)
        .run();
    } catch (err) {
      log.error("counter_bump_failed", { err });
    }
  }

  // Bounce / complaint → warn log + KV suppression mark. The consumer's
  // sendQueuedEmail skips MARKETING_TYPES to suppressed addresses on both
  // providers; transactional mail is unaffected. Only PERMANENT bounces
  // suppress — transient (full mailbox, greylist) is normal churn. Resend's
  // payload carries the SES-style classification at data.bounce.type; an
  // absent/unknown type is treated as transient (fail open, log it).
  if (event.type === "email.bounced" || event.type === "email.complained") {
    const bounceType = (event.data?.bounce as { type?: string } | undefined)?.type;
    log.warn("email_deliverability_event", {
      eventType:  event.type,
      emailId:    event.data?.email_id,
      recipient,
      subject:    event.data?.subject,
      bounceType: bounceType ?? null,
    });
    const isComplaint = event.type === "email.complained";
    const isPermanentBounce = typeof bounceType === "string" && bounceType.toLowerCase() === "permanent";
    if (recipient && (isComplaint || isPermanentBounce)) {
      await markEmailSuppressed(
        env.KV_CACHE,
        recipient,
        isComplaint ? "complaint" : "bounce",
        event.created_at,
      );
      // Best-effort: also drop the address from the Resend marketing audience
      // (Contacts) so a permanently-dead/complained address doesn't keep
      // billing as a Contact forever — mirrors the account-deletion call to
      // the same helper. Awaited-with-swallowed-error (the "fire-and-forget
      // on Workers" idiom used by reconcileMarketingPrefs below) so this can
      // never fail the webhook ack; a removal failure just leaves the
      // (already-suppressed, so never emailed again) Contact in place until
      // the next bounce/complaint retries it.
      await removeMarketingContact(recipient)
        .catch((err) => log.error("marketing_contact_remove_failed", { recipient, err }));
    }
  }

  // Contact change (e.g. hosted topic-unsubscribe) → reconcile the in-app
  // newsletter / product-update toggles. Await so it isn't killed at response
  // teardown on Workers. Best-effort inside the helper.
  if (event.type === "contact.updated" || event.type === "contact.created") {
    const contactEmail = (event.data?.email as string | undefined) ?? (typeof recipient === "string" ? recipient : undefined);
    if (contactEmail) {
      await reconcileMarketingPrefs(env as unknown as Record<string, unknown>, contactEmail)
        .catch((err) => log.error("reconcile_marketing_prefs_failed", { err }));
    }
  }

  return NextResponse.json({ received: true });
}
