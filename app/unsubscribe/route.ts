/**
 * /unsubscribe?token=…&channel=newsletter
 *
 * One handler covers two callers:
 *   • Humans clicking the link in an email  → GET, browser renders the
 *     confirmation HTML directly from the response.
 *   • RFC 8058 List-Unsubscribe-Post=One-Click → POST from the mail client.
 *     Same logic; just returns a 200 with a tiny HTML body.
 *
 * Token validation is strict (48-char hex). The route never reveals
 * whether the token resolved or not for security — it always returns 200
 * with a friendly confirmation, so a stolen-token-fishing attack can't use
 * the response to enumerate live profiles.
 *
 * Transactional emails (magic link, billing, security alerts) are never
 * gated by `notification_prefs`. This unsubscribe only affects marketing /
 * newsletter / product-update channels.
 */

import { NextResponse, type NextRequest } from "next/server";
import { getEnvAsync } from "@/lib/cf-context";
import { SITE_NAME } from "@/lib/constants";

const TOKEN_REGEX = /^[a-f0-9]{48}$/i;
// `coach_nurture` resolves against coach_nurture_enrollments (compound-audit)
// — toolkit LEADS have no profiles row; their emails carry the row's stored
// 48-hex token instead (same format). See lib/marketing/nurture.ts.
// `coach_reengagement` is the same pattern for the applied-but-no-plan drip
// (coach_reengagement_enrollments — recipients ARE users, but the channel
// opt-out is per-enrollment-token and permanent). See
// lib/marketing/reengagement.ts.
type Channel = "newsletter" | "product_updates" | "coach_nurture" | "coach_reengagement";

function parseChannel(raw: string | null): Channel {
  if (raw === "product_updates") return "product_updates";
  if (raw === "coach_nurture") return "coach_nurture";
  if (raw === "coach_reengagement") return "coach_reengagement";
  return "newsletter";
}

async function handleUnsubscribe(token: string | null, channel: Channel): Promise<{
  heading: string;
  body:    string;
}> {
  if (!token || !TOKEN_REGEX.test(token)) {
    return {
      heading: "Invalid unsubscribe link",
      body:    "That link isn't in the expected format. If you signed up with us, reply to any of our emails and we'll unsubscribe you manually.",
    };
  }

  const env = await getEnvAsync();

  // Coach-nurture drip leads (no account): stamp the enrollment row's
  // unsubscribed_at — the daily cron never selects it again — and best-effort
  // opt the Resend contact out of the Newsletter topic so broadcasts stop
  // too. Same anti-enumeration contract: unknown tokens render the identical
  // confirmation.
  if (channel === "coach_nurture") {
    const { unsubscribeCoachNurtureByToken } = await import("@/lib/marketing/nurture");
    const email = await unsubscribeCoachNurtureByToken(env.DB_AUDIT, token.toLowerCase());
    if (email) {
      try {
        const { setMarketingSubscription } = await import("@/lib/marketing/audience");
        await setMarketingSubscription(email, "newsletter", false);
      } catch { /* best-effort — the local opt-out already persisted */ }
    }
    return {
      heading: "You're unsubscribed",
      body:    `You won't receive any more emails from this series — or any other marketing email from ${SITE_NAME}. The Client Onboarding Kit is still yours to keep.`,
    };
  }

  // Coach re-engagement drip (applied-but-no-plan applicants): stamp the
  // enrollment row's unsubscribed_at — the daily cron never selects it again,
  // permanently. Same anti-enumeration contract: unknown tokens render the
  // identical confirmation. No Resend-topic mirror here — applicants weren't
  // opted into a broadcast topic by applying, and transactional application
  // emails (approval/rejection) must keep flowing regardless.
  if (channel === "coach_reengagement") {
    const { unsubscribeCoachReengagementByToken } = await import("@/lib/marketing/reengagement");
    await unsubscribeCoachReengagementByToken(env.DB_AUDIT, token.toLowerCase());
    return {
      heading: "You're unsubscribed",
      body:    `You won't receive any more emails from this series. Emails about your coach application itself — approval, account, and billing notices — will continue, since those are required to operate your account.`,
    };
  }

  const profile = await env.DB_CORE
    .prepare("SELECT id FROM profiles WHERE unsubscribe_token = ? LIMIT 1")
    .bind(token)
    .first<{ id: string }>();

  // Always render the same confirmation so existence isn't observable.
  if (profile) {
    // Marketing channels are canonicalised on notification_preferences now
    // (migration 0054). Upsert a defaults row then flip the requested column.
    const col = channel === "product_updates" ? "product_updates_enabled" : "newsletter_enabled";
    await env.DB_CORE
      .prepare(
        `INSERT INTO notification_preferences (id, user_id) VALUES (?, ?)
         ON CONFLICT(user_id) DO NOTHING`,
      )
      .bind(crypto.randomUUID(), profile.id)
      .run();
    await env.DB_CORE
      .prepare(
        `UPDATE notification_preferences SET ${col} = 0,
           updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
         WHERE user_id = ?`,
      )
      .bind(profile.id)
      .run();

    // Best-effort Resend mirror so the mail actually stops. Resolve the user's
    // email via Supabase admin; Resend failures are swallowed inside the
    // helper. Never block the confirmation render on this.
    try {
      const { createAdminClient } = await import("@/lib/auth/admin");
      const { data } = await createAdminClient().auth.admin.getUserById(profile.id);
      const email = data.user?.email;
      if (email) {
        const { setMarketingSubscription } = await import("@/lib/marketing/audience");
        await setMarketingSubscription(email, channel, false);
      }
    } catch { /* best-effort — local opt-out already persisted */ }
  }

  return {
    heading: "You're unsubscribed",
    body:    `You won't receive any more ${channel === "product_updates" ? "product update" : "newsletter"} emails from ${SITE_NAME}. Transactional emails — sign-in links, billing receipts, account security alerts — will continue, since those are required to operate your account.`,
  };
}

function renderHtml(heading: string, body: string): string {
  return `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${heading} · ${SITE_NAME}</title>
<style>
  body { font-family: -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif; background:#FBFAF4; margin:0; padding:48px 16px; color:#11281F; }
  .card { max-width: 480px; margin: 0 auto; background:#fff; border-radius:16px; box-shadow:0 1px 4px rgba(0,0,0,.06); padding:40px 32px; }
  .eyebrow { font-size:11px; font-weight:700; letter-spacing:.18em; color:#D9952B; text-transform:uppercase; margin:0 0 8px; }
  h1 { font-size:22px; font-weight:700; margin:0 0 16px; color:#11281F; }
  p { font-size:14px; line-height:1.6; color:#5B7567; margin:0 0 12px; }
  a { color:#0E5A41; }
</style></head>
<body><div class="card">
  <p class="eyebrow">${SITE_NAME}</p>
  <h1>${heading}</h1>
  <p>${body}</p>
  <p>Changed your mind? Sign in to your settings to re-subscribe any time.</p>
</div></body></html>`;
}

export async function GET(req: NextRequest): Promise<NextResponse> {
  const url     = new URL(req.url);
  const token   = url.searchParams.get("token");
  const channel = parseChannel(url.searchParams.get("channel"));
  const { heading, body } = await handleUnsubscribe(token, channel);
  return new NextResponse(renderHtml(heading, body), {
    status: 200,
    headers: { "content-type": "text/html; charset=utf-8", "x-robots-tag": "noindex, nofollow" },
  });
}

export async function POST(req: NextRequest): Promise<NextResponse> {
  // Some mail clients send the token / channel in form-encoded body
  // (RFC 8058) rather than the URL. Read both.
  const url      = new URL(req.url);
  let token      = url.searchParams.get("token");
  let channelRaw = url.searchParams.get("channel");
  const contentType = req.headers.get("content-type") ?? "";
  if (contentType.includes("application/x-www-form-urlencoded") || contentType.includes("multipart/form-data")) {
    const fd = await req.formData();
    token      = (fd.get("token")   as string | null) ?? token;
    channelRaw = (fd.get("channel") as string | null) ?? channelRaw;
  }
  const { heading, body } = await handleUnsubscribe(token, parseChannel(channelRaw));
  return new NextResponse(renderHtml(heading, body), {
    status: 200,
    headers: { "content-type": "text/html; charset=utf-8", "x-robots-tag": "noindex, nofollow" },
  });
}
