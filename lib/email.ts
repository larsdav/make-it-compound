import { Resend } from "resend";
import { SITE_NAME, SITE_URL } from "@/lib/constants";
import { copy } from "@/lib/copy";
import { getEnvAsync } from "@/lib/cf-context";
import { currentPeriodMonth } from "@/lib/admin/metrics";
import { escapeHtml } from "@/lib/html";
import { logger } from "@/lib/log";
import { suppressOutboundMessaging } from "@/lib/prod-guard";
import { TRIAL_DAYS } from "@/schemas/domain/subscription";
import { COACH_PLANS } from "@/lib/coach/plans";

const log = logger.child({ module: "email" });

export async function createResendClient() {
  // Prefer the Cloudflare context env — secrets land there on the Workers
  // runtime. process.env is a fallback for jest + any non-Workers context.
  let apiKey: string | undefined = process.env.RESEND_API_KEY;
  let source = "process.env";
  let cfEnvAvailable = false;
  let cfKeyPresent = false;
  if (!apiKey) {
    try {
      const env = await getEnvAsync();
      cfEnvAvailable = !!env;
      const cfKey = (env as unknown as { RESEND_API_KEY?: string }).RESEND_API_KEY;
      cfKeyPresent = typeof cfKey === "string" && cfKey.length > 0;
      apiKey = cfKey;
      source = "cf-context";
    } catch (err) {
      log.error("get_env_threw_resolving_resend_key", { err });
    }
  }
  if (!apiKey) {
    // Diagnostic log so the next failure tells us exactly where the chain
    // broke instead of just "Missing RESEND_API_KEY". Doesn't log the key
    // itself — only whether it was found and via which source.
    log.error("resend_api_key_lookup_failed", {
      hasProcessEnv:  typeof process.env.RESEND_API_KEY === "string",
      processEnvLen:  process.env.RESEND_API_KEY?.length ?? 0,
      cfEnvAvailable,
      cfKeyPresent,
      source,
    });
    throw new Error("Missing RESEND_API_KEY env var");
  }
  return new Resend(apiKey);
}

interface TrackedSendInput {
  to:       string | string[];
  subject:  string;
  html:     string;
  /** Override the default sender. Defaults to noreply@makeitcompound.com. */
  from?:    string;
  /** Optional plain-text override; defaults to htmlToText(html). */
  text?:    string;
  /**
   * Extra headers. We pass `List-Unsubscribe` here for newsletter sends —
   * transactional emails (magic links, billing, security) MUST NOT include
   * unsubscribe headers per CAN-SPAM, so callers opt in explicitly.
   */
  headers?: Record<string, string>;
  /** Resend attachment list — currently only the data-export uses this. */
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  attachments?: Array<{ filename: string; content: string | any }>;
  idempotencyKey?: string;
  /**
   * "cloudflare" routes through the Email Sending binding (EMAIL_SEND) with
   * an automatic Resend fallback on any failure. Reserved for ADMIN-ONLY
   * alert mail (sends to the verified admin address are free + quota-exempt
   * on Cloudflare). User-facing transactional mail stays on Resend — do not
   * widen this without revisiting the provider split (2026-07-07).
   * Incompatible with `attachments` (binding payload shape differs) — such
   * sends fall back to Resend.
   */
  via?: "cloudflare";
}

/**
 * Wrap Resend's send with two pieces every site needs:
 *   1. Plain-text fallback derived from the HTML (deliverability + a11y).
 *   2. Send-counter bookkeeping (admin dashboard reads it).
 *
 * Throws on Resend errors so the caller's existing try/catch keeps working.
 */
export async function trackedSend(input: TrackedSendInput): Promise<void> {
  // Outbound email is suppressed on the deployed dev worker — only production
  // ever reaches real inboxes (see suppressOutboundMessaging). The caller's
  // bookkeeping (dedup markers, counters) is intentionally skipped too: nothing
  // was sent, so nothing should be recorded. Supabase magic-link/OTP auth mail
  // is unaffected (it doesn't route through here), so dev sign-in still works.
  if (suppressOutboundMessaging()) {
    // Keyed `recipient` (not `to`) so lib/log's SENSITIVE_KEY redactor catches
    // the address — `to` isn't in its pattern, so the raw email leaked to tail.
    log.info("email_suppressed_non_prod", { recipient: input.to, subject: input.subject });
    return;
  }

  const fromDomain = input.from ?? process.env.RESEND_FROM_EMAIL ?? "noreply@makeitcompound.com";
  const text       = input.text ?? htmlToText(input.html);

  // Cloudflare path — admin-only alerts. Any failure (binding absent, beta
  // hiccup, quota, suppressed recipient) falls through to Resend below so an
  // alert is never lost to the cheaper provider. Skips the Resend send
  // counter on success: that counter tracks Resend plan usage.
  if (input.via === "cloudflare" && !input.attachments) {
    try {
      const { sendViaCloudflare } = await import("@/lib/email/cloudflare-send");
      const env = await getEnvAsync();
      if (env.EMAIL_SEND) {
        const bare  = fromDomain.match(/<([^>]+)>/)?.[1] ?? fromDomain;
        const name  = fromDomain.includes("<") ? (fromDomain.split("<")[0] ?? "").trim() || SITE_NAME : SITE_NAME;
        await sendViaCloudflare(env.EMAIL_SEND, {
          to: input.to,
          from: { email: bare, name },
          subject: input.subject,
          html: input.html,
          text,
          headers: input.headers,
        });
        return;
      }
    } catch (err) {
      log.warn("cf_email_failed_falling_back_to_resend", { err, subject: input.subject });
    }
  }

  const resend = await createResendClient();

  const { error } = await resend.emails.send(
    {
      from:        fromDomain.includes("<") ? fromDomain : `${SITE_NAME} <${fromDomain}>`,
      to:          input.to,
      subject:     input.subject,
      html:        input.html,
      text,
      headers:     input.headers,
      attachments: input.attachments,
    },
    input.idempotencyKey ? { idempotencyKey: input.idempotencyKey } : undefined,
  );
  if (error) throw new Error(`Email send failed: ${error.message}`);
  await trackEmailSend();
}

/**
 * Derive a plain-text fallback from the HTML body. Every transactional email
 * MUST include a text alternative — spam filters down-rank HTML-only mail,
 * and accessibility tools depend on it. The conversion is intentionally
 * simple (strip tags, collapse whitespace, decode the handful of entities
 * we actually emit) rather than pulling in an HTML-to-text dependency.
 */
export function htmlToText(html: string): string {
  return html
    .replace(/<\s*style[^>]*>[\s\S]*?<\/\s*style>/gi, "")
    .replace(/<\s*head[^>]*>[\s\S]*?<\/\s*head>/gi, "")
    .replace(/<\s*script[^>]*>[\s\S]*?<\/\s*script>/gi, "")
    .replace(/<\s*br\s*\/?>/gi, "\n")
    .replace(/<\s*\/\s*(p|div|li|h[1-6]|tr)\s*>/gi, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, "\"")
    .replace(/&#039;|&apos;/g, "'")
    .replace(/[ \t]+/g, " ")
    .replace(/\n[ \t]+/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/**
 * Increment of the monthly Resend send counter (table `email_send_counters`).
 * Called after every successful email send so the admin cost dashboard and
 * the threshold alerter have an in-DB view of our Resend usage.
 *
 * The DB write is wrapped in `ctx.waitUntil()` so it survives the worker
 * tear-down that happens when the caller's Server Action returns — without
 * waitUntil, a fire-and-forget promise on Cloudflare Workers is killed the
 * moment the request handler resolves, and the counter never increments.
 *
 * Falls back to awaiting the write if no execution context is available
 * (e.g. unit tests). Failures are swallowed — losing a count is acceptable
 * and we never want to fail a successful email send because of telemetry.
 */
async function trackEmailSend(): Promise<void> {
  // Best-effort counter bookkeeping. The Cloudflare context accessor below
  // resolves ONLY inside the main (OpenNext) worker's request context. When
  // this same email helper runs from the CONSUMER worker (fanout/cron email
  // sends — e.g. the coach activation reminder), there is no OpenNext context
  // and getCloudflareContext throws. That throw MUST NOT bubble: trackedSend
  // has ALREADY sent the email, and the error was propagating up to the queue
  // handler, which retried the message and RE-SENT the email (the per-coach
  // dedup marker is written only after a successful send). Swallow it — losing
  // a count is acceptable (the consumer's own queue path bumps the counter via
  // env directly, and the Resend webhook is the source of truth when set).
  type CounterEnv = {
    DB_AUDIT: { prepare: (q: string) => { bind: (...a: unknown[]) => { run: () => Promise<unknown> } } };
    RESEND_WEBHOOK_SECRET?: string;
  };
  let env: CounterEnv;
  let waitUntil: ((p: Promise<unknown>) => void) | undefined;
  try {
    const { getCloudflareContext } = await import("@opennextjs/cloudflare");
    const cfCtx = await getCloudflareContext({ async: true });
    env = cfCtx.env as unknown as CounterEnv;
    waitUntil = cfCtx.ctx?.waitUntil ? cfCtx.ctx.waitUntil.bind(cfCtx.ctx) : undefined;
  } catch {
    return;
  }

  // When the Resend webhook is configured, the `/api/webhooks/resend`
  // handler is the source of truth for the counter (bumps once per
  // `email.sent` Svix delivery, dedup'd by svix-id). Skip the local
  // increment so the count isn't doubled.
  if (env.RESEND_WEBHOOK_SECRET) return;

  const month = currentPeriodMonth();

  const write = env.DB_AUDIT
    .prepare(
      `INSERT INTO email_send_counters (period_month, count)
       VALUES (?, 1)
       ON CONFLICT(period_month) DO UPDATE SET
         count = count + 1,
         updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')`,
    )
    .bind(month)
    .run()
    .catch((err) => {
      log.warn("track_send_write_failed", { err });
    });

  if (waitUntil) {
    waitUntil(write as Promise<unknown>);
  } else {
    await write;
  }
}

// ── Branded email shell ──────────────────────────────────────────────────────

const SITE_HOST = SITE_URL.replace(/^https?:\/\//, "");

/** Which brand tagline an email shell shows, by recipient. */
export type EmailAudience = "consumer" | "coach";

/**
 * The one branded shell every transactional email shares: the OTP / magic-link
 * look — logo mark (hosted PNG; SVG doesn't render in Gmail/Outlook) +
 * "Compound" wordmark + tagline above a white card with a brand accent bar,
 * and a "Sent by Make It Compound" footer. `innerHtml` is the card body only
 * (headline + paragraphs + CTA). Kept visually identical (by hand) to the
 * `wrap()` shell in src/workers/queue-consumer.ts + lib/email/templates/* —
 * the consumer worker can't import this module without pulling in half the app.
 * `audience` picks the tagline: emails whose RECIPIENT is a coach pass
 * `"coach"` (→ `copy.taglineCoach`); everything else keeps the customer
 * tagline. Client-recipient mail ABOUT a coach is still `"consumer"`.
 */
export function emailChrome(innerHtml: string, footerExtraHtml = "", audience: EmailAudience = "consumer"): string {
  const tagline = audience === "coach" ? copy.taglineCoach : copy.tagline;
  return `<!DOCTYPE html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head><body style="margin:0;padding:0;background:#FBFAF4;font-family:-apple-system,'Segoe UI',sans-serif;color:#11281F">
<div style="max-width:560px;margin:0 auto;padding:40px 16px">
  <div style="text-align:center;margin-bottom:24px">
    <img src="${SITE_URL}/icon-192.png" width="46" height="46" alt="${SITE_NAME}" style="display:block;margin:0 auto 10px;border-radius:12px" />
    <div style="font-size:19px;font-weight:800;letter-spacing:-0.01em;color:#0E5A41">Compound</div>
    <div style="margin-top:5px;font-size:12.5px;font-style:italic;color:#5B7567">${tagline}</div>
  </div>
  <div style="background:#fff;border:1px solid #EAEFEC;border-radius:16px;overflow:hidden;box-shadow:0 1px 4px rgba(17,40,31,0.05)">
    <div style="height:4px;background:linear-gradient(90deg,#0E5A41 0%,#1C8A64 55%,#5FC79B 100%)"></div>
    <div style="padding:36px 32px">
      ${innerHtml}
    </div>
  </div>
  <div style="text-align:center;padding:22px 8px 0">
    ${footerExtraHtml}
    <p style="margin:0;font-size:12px;color:#A8B5AF;line-height:1.6">© ${new Date().getFullYear()} ${SITE_NAME} · <a href="${SITE_URL}" style="color:#5B7567;text-decoration:none">${SITE_HOST}</a></p>
  </div>
</div>
</body></html>`;
}

/** Email-safe CTA button (bulletproof table cell). `gold` for high-intent
 *  invites (matches the existing gold invite buttons), `primary` evergreen
 *  for everything else. */
export function emailBtn(href: string, label: string, variant: "primary" | "gold" = "primary"): string {
  const bg    = variant === "gold" ? "#D9952B" : "#0E5A41";
  const color = variant === "gold" ? "#11281F" : "#ffffff";
  return `<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin:0 auto"><tr><td bgcolor="${bg}" style="border-radius:12px"><a href="${href}" style="display:inline-block;padding:13px 30px;font-size:15px;font-weight:700;color:${color};text-decoration:none;border-radius:12px">${label}</a></td></tr></table>`;
}

export async function sendInviteEmail(
  email: string,
  inviteUrl: string,
  firstName?: string | null,
) {
  const greeting = firstName ? `Hi ${escapeHtml(firstName)},` : "Hi there,";

  let inviteToken: string | null = null;
  try { inviteToken = new URL(inviteUrl).searchParams.get("invite"); } catch { /* relative URL */ }
  await trackedSend({
    to: email,
    subject: `You've been invited to ${SITE_NAME}`,
    idempotencyKey: inviteToken ? `invite/${inviteToken}` : `invite/${email}/${new Date().toISOString().slice(0, 10)}`,
    html: emailChrome(
      `<h1 style="margin:0 0 14px;font-size:22px;font-weight:700;color:#11281F;letter-spacing:-0.3px">You&apos;re invited</h1>
      <p style="margin:0 0 26px;font-size:15px;color:#5B7567;line-height:1.65">
        ${greeting} Your financial coaching portal is ready. Click the button below to create your account and get started.
      </p>
      <div style="text-align:center">${emailBtn(inviteUrl, "Accept invitation →", "gold")}</div>
      <p style="margin:26px 0 0;font-size:13px;color:#A8B5AF;text-align:center;line-height:1.6">
        This link expires in 14 days. If you didn&apos;t expect this email, you can safely ignore it.
      </p>
      <p style="margin:8px 0 0;font-size:12px;color:#CBD8CF;text-align:center;word-break:break-all">
        ${inviteUrl}
      </p>`,
    ),
  });
}

// ── Coach payments (invoicing — v1 track-only) ───────────────────────────────

export interface CoachInvoiceEmailInput {
  to: string;
  coachName: string;
  /** Pre-formatted amount, e.g. "$120.00". */
  amount: string;
  memo?: string | null;
  /** The coach's own out-of-band collection link (PayPal/Venmo/etc.). */
  payLinkUrl?: string | null;
  invoiceId: string;
}

/**
 * Notify a client that their coach has issued an invoice. v1 is TRACK-ONLY:
 * Compound does NOT collect the money — the CTA points at the coach's own
 * payment link when present, else the client's in-app invoice view. Idempotency
 * is keyed on the invoice id so a resend on the same day dedupes.
 */
export async function sendCoachInvoiceEmail(input: CoachInvoiceEmailInput): Promise<void> {
  const hasPayLink = !!input.payLinkUrl?.trim();
  const payUrl = hasPayLink ? input.payLinkUrl!.trim() : `${SITE_URL}/app/settings/billing`;
  const ctaLabel = hasPayLink ? "Pay your coach →" : "View invoice →";
  const memoHtml = input.memo?.trim()
    ? `<p style="margin:0 0 22px;font-size:15px;color:#5B7567;line-height:1.65">${escapeHtml(input.memo.trim())}</p>`
    : "";

  await trackedSend({
    to: input.to,
    subject: `${escapeHtml(input.coachName)} sent you an invoice`,
    idempotencyKey: `coach-invoice/${input.invoiceId}/${new Date().toISOString().slice(0, 10)}`,
    html: emailChrome(
      `<h1 style="margin:0 0 14px;font-size:22px;font-weight:700;color:#11281F;letter-spacing:-0.3px">New invoice</h1>
      <p style="margin:0 0 8px;font-size:15px;color:#5B7567;line-height:1.65">
        ${escapeHtml(input.coachName)} has sent you an invoice for
      </p>
      <p style="margin:0 0 22px;font-size:30px;font-weight:700;color:#11281F">${escapeHtml(input.amount)}</p>
      ${memoHtml}
      <div style="text-align:center">${emailBtn(payUrl, ctaLabel, "gold")}</div>
      <p style="margin:26px 0 0;font-size:12px;color:#A8B5AF;line-height:1.6">
        Payment is collected by your coach directly. You can also find this invoice
        any time in the ${SITE_NAME} app under Settings → Billing, or right on your
        dashboard. Questions? Reply to your coach in the app.
      </p>`,
    ),
  });
}

// ── Account-lifecycle emails ─────────────────────────────────────────────────

/**
 * Sent immediately after the user requests deletion. Confirms the 7-day grace
 * window, names the date the account will be erased, and gives a cancel CTA.
 */
export async function sendDeletionScheduledEmail(
  email: string,
  scheduledAt: string,
  timeZone: string = "UTC",
): Promise<void> {
  const cancelUrl  = `${SITE_URL}/auth/deletion-scheduled`;
  // Pin to the user's timezone so the named deletion date matches their
  // calendar — this builder runs server-side (Workers = UTC) with no browser.
  const formatted  = new Date(scheduledAt).toLocaleDateString("en-US", {
    weekday: "long", year: "numeric", month: "long", day: "numeric", timeZone,
  });

  await trackedSend({
    to:      email,
    subject: `Your ${SITE_NAME} account is scheduled for deletion`,
    idempotencyKey: `deletion-scheduled/${email}/${scheduledAt.slice(0, 10)}`,
    html: emailChrome(
      `<h1 style="margin:0 0 14px;font-size:22px;font-weight:700;color:#11281F;letter-spacing:-0.3px">Deletion scheduled</h1>
      <p style="margin:0 0 16px;font-size:15px;color:#5B7567;line-height:1.65">
        Your account is scheduled for permanent deletion on
        <strong style="color:#11281F">${formatted}</strong>.
      </p>
      <p style="margin:0 0 26px;font-size:15px;color:#5B7567;line-height:1.65">
        We've signed you out of all active sessions. If you change your mind,
        you have 7 days to cancel by signing back in and clicking the cancel
        link.
      </p>
      <div style="text-align:center">${emailBtn(cancelUrl, "Cancel deletion")}</div>
      <p style="margin:26px 0 0;font-size:12px;color:#A8B5AF;line-height:1.6">
        After ${formatted}, your transactions, accounts, budgets, goals, and any
        connected banks will be permanently erased. This cannot be undone.
      </p>`,
    ).trim(),
  });
}

/**
 * Sent after the hard-delete completes. Final confirmation that everything
 * has been erased — no action required.
 */
export async function sendDeletionCompletedEmail(email: string): Promise<void> {
  await trackedSend({
    to:      email,
    subject: `Your ${SITE_NAME} account has been deleted`,
    idempotencyKey: `deletion-completed/${email}/${new Date().toISOString().slice(0, 10)}`,
    html: emailChrome(
      `<h1 style="margin:0 0 14px;font-size:22px;font-weight:700;color:#11281F;letter-spacing:-0.3px">Account deleted</h1>
      <p style="margin:0 0 16px;font-size:15px;color:#5B7567;line-height:1.65">
        Your ${SITE_NAME} account and all associated data have been permanently
        erased — transactions, accounts, budgets, goals, and any linked bank
        connections.
      </p>
      <p style="margin:0;font-size:15px;color:#5B7567;line-height:1.65">
        Thanks for being with us. If you decide to return, you're always welcome to sign up again.
      </p>`,
    ).trim(),
  });
}

// ── Billing emails ───────────────────────────────────────────────────────────

function billingEmail(
  email: string,
  subject: string,
  headline: string,
  bodyHtml: string,
  ctaHref: string,
  ctaLabel: string,
  idempotencyKey?: string,
  audience: EmailAudience = "consumer",
): Promise<void> {
  return trackedSend({
    to:      email,
    subject,
    idempotencyKey,
    html: emailChrome(
      `<h1 style="margin:0 0 14px;font-size:22px;font-weight:700;color:#11281F;letter-spacing:-0.3px">${headline}</h1>
      ${bodyHtml}
      <div style="text-align:center;margin-top:26px">${emailBtn(ctaHref, ctaLabel)}</div>`,
      "",
      audience,
    ).trim(),
  });
}

export function sendTrialEndingEmail(email: string, trialEndIso: string | null, timeZone: string = "UTC"): Promise<void> {
  const dateStr = trialEndIso ? new Date(trialEndIso).toLocaleDateString("en-US", { weekday: "long", month: "long", day: "numeric", timeZone }) : "soon";
  return billingEmail(
    email,
    `Your ${SITE_NAME} trial ends ${dateStr}`,
    "Your trial is ending soon",
    `<p style="margin:0 0 16px;font-size:15px;color:#5B7567;line-height:1.6">Your ${TRIAL_DAYS}-day free trial ends on <strong>${dateStr}</strong>. Your card on file will be charged then to keep your budget and connected accounts active — no action needed. If you'd rather not continue, you can cancel anytime before that date.</p>`,
    `${SITE_URL}/app/settings/billing`,
    "Manage subscription",
    `trial-ending/${email}/${trialEndIso?.slice(0, 7) ?? new Date().toISOString().slice(0, 7)}`,
  );
}

export function sendPaymentFailedEmail(email: string): Promise<void> {
  return billingEmail(
    email,
    `${SITE_NAME}: Payment failed`,
    "We could not process your payment",
    `<p style="margin:0 0 16px;font-size:15px;color:#5B7567;line-height:1.6">Your most recent payment didn't go through. Update your payment method to keep access to your account.</p>`,
    `${SITE_URL}/app/settings/billing`,
    "Update payment method",
    `payment-failed/${email}/${new Date().toISOString().slice(0, 7)}`,
  );
}

export function sendSubscriptionCancelledEmail(email: string): Promise<void> {
  return billingEmail(
    email,
    `${SITE_NAME}: Subscription cancelled`,
    "Your subscription is cancelled",
    `<p style="margin:0 0 16px;font-size:15px;color:#5B7567;line-height:1.6">Your subscription has been cancelled. Your data is still safe — if you'd like to come back, you can resubscribe any time.</p>`,
    `${SITE_URL}/pricing`,
    "Resubscribe",
    `sub-cancelled/${email}/${new Date().toISOString().slice(0, 7)}`,
  );
}

export function sendSubscriptionRenewedEmail(email: string): Promise<void> {
  return billingEmail(
    email,
    `${SITE_NAME}: Subscription renewed`,
    "Your subscription has renewed",
    `<p style="margin:0 0 16px;font-size:15px;color:#5B7567;line-height:1.6">Thanks for sticking with us — your subscription has renewed for another period.</p>`,
    `${SITE_URL}/app`,
    "Open dashboard",
    `sub-renewed/${email}/${new Date().toISOString().slice(0, 7)}`,
  );
}

export function sendCoachConnectedEmail(
  email: string,
  partnerName: string,
  side: "customer" | "coach",
): Promise<void> {
  const subject = side === "customer"
    ? `You connected with your coach ${partnerName}`
    : `A new client (${partnerName}) connected with you`;
  const headline = side === "customer"
    ? `You're now connected with ${partnerName}`
    : `${partnerName} connected with you`;
  const body = side === "customer"
    ? `<p style="margin:0 0 16px;font-size:15px;color:#5B7567;line-height:1.6">${partnerName} can now view your budget, transactions, and accounts (read-only). They can't make any changes, and you can disconnect any time from your settings.</p>`
    : `<p style="margin:0 0 16px;font-size:15px;color:#5B7567;line-height:1.6">${partnerName} added your coach code and is now connected. Their data is available from your coach dashboard.</p>`;
  return billingEmail(
    email,
    subject,
    headline,
    body,
    side === "customer" ? `${SITE_URL}/app/settings/coach` : `${SITE_URL}/coach`,
    side === "customer" ? "Manage coach" : "View clients",
    `coach-connected/${side}/${email}/${new Date().toISOString().slice(0, 10)}`,
    side === "coach" ? "coach" : "consumer",
  );
}

export function sendCoachDisconnectedEmail(
  email: string,
  partnerName: string,
  side: "customer" | "coach",
): Promise<void> {
  const subject = side === "customer"
    ? `Coach ${partnerName} disconnected`
    : `${partnerName} disconnected from you`;
  const headline = side === "customer"
    ? `You disconnected from ${partnerName}`
    : `${partnerName} disconnected`;
  const body = side === "customer"
    ? `<p style="margin:0 0 16px;font-size:15px;color:#5B7567;line-height:1.6">${partnerName} no longer has access to your budget or transactions. Your data is intact — only the connection was severed.</p>`
    : `<p style="margin:0 0 16px;font-size:15px;color:#5B7567;line-height:1.6">${partnerName} removed the connection. They no longer appear in your coach dashboard.</p>`;
  return billingEmail(
    email,
    subject,
    headline,
    body,
    `${SITE_URL}/app/settings/coach`,
    "Open settings",
    `coach-disconnected/${side}/${email}/${new Date().toISOString().slice(0, 10)}`,
    side === "coach" ? "coach" : "consumer",
  );
}

// ── Compound for Coaches emails ──────────────────────────────────────────────

/**
 * Coach-initiated "check in" email to a client who's gone quiet. Triggered
 * manually from the coach dashboard's per-row Nudge button. Tone: warm,
 * concrete, no pitch — the goal is to get them back into the app, not to
 * sell them on more coaching.
 */
export async function sendCoachNudgeEmail(input: {
  clientEmail:  string;
  clientName:   string | null;
  coachName:    string;
  daysInactive: number | null;
}): Promise<void> {
  const firstName = (input.clientName ?? "there").split(" ")[0];
  const daysLine  = input.daysInactive === null
    ? `It's been a minute since you've checked in.`
    : `It's been about ${input.daysInactive} days since you've checked in on your numbers.`;
  await billingEmail(
    input.clientEmail,
    `Quick check-in from ${input.coachName}`,
    `Hey ${firstName}`,
    `<p style="margin:0 0 16px;font-size:15px;color:#5B7567;line-height:1.6">${daysLine} Compound has been quietly tracking everything for you — your transactions are categorized, your budget is up to date, and there might be a few wins (or surprises) waiting.</p>
     <p style="margin:0 0 16px;font-size:15px;color:#5B7567;line-height:1.6">Take five minutes to scroll through your dashboard. I'll see what you see, and we can talk about it next session.</p>`,
    `${SITE_URL}/app`,
    "Open Compound",
    `coach-nudge/${input.clientEmail}/${new Date().toISOString().slice(0, 10)}`,
  );
}

/**
 * Coach-initiated setup nudge — sent to a client who connected to a coach but
 * hasn't finished their budget setup. Methodology-neutral copy by contract
 * (specs/budget-methods.md); the CTA deep-links into the setup flow.
 */
export async function sendClientSetupNudgeEmail(input: {
  clientEmail: string;
  clientName:  string | null;
  coachName:   string;
}): Promise<void> {
  const firstName = (input.clientName ?? "there").split(" ")[0];
  await billingEmail(
    input.clientEmail,
    `${input.coachName} invited you to finish your budget setup`,
    `Hi ${escapeHtml(firstName ?? "there")}`,
    `<p style="margin:0 0 16px;font-size:15px;color:#5B7567;line-height:1.6">${escapeHtml(input.coachName)} is ready to review your budget together — you just need to finish setting up in Compound. It takes about 5 minutes.</p>`,
    // Method-aware entry: /app/onboarding/method redirects straight into the
    // client's resolved method flow (Sprint 2).
    `${SITE_URL}/app/onboarding/method`,
    "Finish setup →",
    `setup-nudge/${input.clientEmail}/${new Date().toISOString().slice(0, 10)}`,
  );
}

/**
 * Sent to a client when their coach changes their budget method with
 * force-reset — the previous setup is cleared and the new method's setup
 * flow needs to be run. CTA goes through /app/onboarding/method, which
 * redirects into the assigned method's flow.
 */
export async function sendClientSetupResetEmail(input: {
  clientEmail: string;
  clientName:  string | null;
  coachName:   string;
}): Promise<void> {
  const firstName = (input.clientName ?? "there").split(" ")[0];
  await billingEmail(
    input.clientEmail,
    `${input.coachName} updated your budget approach`,
    `Hi ${escapeHtml(firstName ?? "there")}`,
    `<p style="margin:0 0 16px;font-size:15px;color:#5B7567;line-height:1.6">${escapeHtml(input.coachName)} switched you to a new budgeting approach in Compound, so your budget setup needs a fresh start. It takes about 5 minutes — your connected accounts and history are untouched.</p>`,
    `${SITE_URL}/app/onboarding/method`,
    "Redo my setup →",
    `setup-reset/${input.clientEmail}/${new Date().toISOString().slice(0, 10)}`,
  );
}

/**
 * Sent to a client when their coach customizes the custom-method template
 * for them (per-client snapshot override, Sprint 4). Their bucket structure
 * changed in place — no setup redo needed; recent transactions are re-sorted
 * automatically.
 */
export async function sendClientTemplateUpdatedEmail(input: {
  clientEmail: string;
  clientName:  string | null;
  coachName:   string;
}): Promise<void> {
  const firstName = (input.clientName ?? "there").split(" ")[0];
  await billingEmail(
    input.clientEmail,
    `${input.coachName} updated your budget plan`,
    `Hi ${escapeHtml(firstName ?? "there")}`,
    `<p style="margin:0 0 16px;font-size:15px;color:#5B7567;line-height:1.6">${escapeHtml(input.coachName)} adjusted the buckets in your budget plan. Your recent transactions are being re-sorted into the updated buckets automatically — take a look when you have a moment.</p>`,
    `${SITE_URL}/app`,
    "See my updated plan →",
    `template-updated/${input.clientEmail}/${new Date().toISOString().slice(0, 10)}`,
  );
}

/**
 * Sent to the coach when a connected client changes their own budget method
 * (Sprint 5 self-serve change). Nothing is lost — the old setup is archived,
 * not deleted — but the coach should review the new setup next session. The
 * CTA deep-links to the client's row on the coach dashboard, which also
 * carries the "method changed — review recommended" banner until dismissed.
 */
export async function sendClientMethodChangedEmail(input: {
  coachEmail:     string;
  coachName:      string | null;
  clientName:     string | null;
  clientId:       string;
  /** Methodology-neutral display names (BUDGET_METHOD_INFO), not slugs. */
  fromMethodName: string | null;
  toMethodName:   string;
}): Promise<void> {
  const clientName = input.clientName ?? "A client";
  const changeLine = input.fromMethodName
    ? `switched from <strong>${escapeHtml(input.fromMethodName)}</strong> to <strong>${escapeHtml(input.toMethodName)}</strong>`
    : `switched to <strong>${escapeHtml(input.toMethodName)}</strong>`;
  const dateStr = new Date().toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric", timeZone: "UTC" });
  await billingEmail(
    input.coachEmail,
    `${clientName} changed their budget method`,
    `Hi ${escapeHtml(input.coachName ?? "there")}`,
    `<p style="margin:0 0 16px;font-size:15px;color:#5B7567;line-height:1.6">${escapeHtml(clientName)} ${changeLine} on ${dateStr}.</p>
     <p style="margin:0 0 16px;font-size:15px;color:#5B7567;line-height:1.6">Their transaction history and previous setup are archived — nothing is lost. You may want to review their new setup in your next session.</p>`,
    `${SITE_URL}/coach?client=${encodeURIComponent(input.clientId)}`,
    `View ${clientName}'s profile →`,
    `method-changed/${input.clientId}/${new Date().toISOString().slice(0, 10)}`,
    "coach",
  );
}

/**
 * Sent to the coach the moment a connected client completes budget setup.
 * The CTA deep-links to the client's row on the coach dashboard.
 */
export async function sendClientSetupCompletedEmail(input: {
  coachEmail: string;
  clientName: string | null;
  clientId:   string;
}): Promise<void> {
  const name = input.clientName ?? "A client";
  await billingEmail(
    input.coachEmail,
    `${name} completed their budget setup`,
    `Plan ready to review`,
    `<p style="margin:0 0 16px;font-size:15px;color:#5B7567;line-height:1.6">${escapeHtml(name)} just finished their budget setup in Compound. Their plan is ready to review.</p>`,
    `${SITE_URL}/coach?client=${encodeURIComponent(input.clientId)}`,
    "View their plan →",
    `setup-completed/${input.clientId}`,
    "coach",
  );
}

/**
 * Sent immediately after a coach signs up. The CTA points at /coach/onboarding
 * where they select a plan.
 */
export async function sendCoachApprovedEmail(input: {
  email:         string;
  coachName:     string;
  connectionCode: string;
  /** Display name of the method seeded from their application answer ("Three
   *  buckets", "Custom", …). Omitted when they answered "Not sure yet". */
  methodName?: string | null;
}): Promise<void> {
  const methodBlock = input.methodName
    ? `<p style="margin:0 0 16px;font-size:15px;color:#5B7567;line-height:1.6">Based on your application, we've set up your account around <strong>${escapeHtml(input.methodName)}</strong> as your budgeting method. You can change it any time from your settings.</p>`
    : "";
  await billingEmail(
    input.email,
    `Welcome to Compound for Coaches`,
    `You're in, ${input.coachName.split(" ")[0]}`,
    `<p style="margin:0 0 16px;font-size:15px;color:#5B7567;line-height:1.6">Compound for Coaches gives you a live view of every client's budget and transactions — so every session starts with facts, not guesses.</p>
     <p style="margin:0 0 16px;font-size:15px;color:#5B7567;line-height:1.6"><strong>Your coach code:</strong> <code style="background:#FBFAF4;padding:3px 6px;border-radius:4px;color:#0E5A41">${input.connectionCode}</code></p>
     ${methodBlock}
     <p style="margin:0 0 8px;font-size:15px;color:#5B7567;line-height:1.6"><strong>Your first three steps:</strong></p>
     <ol style="margin:0 0 16px;padding-left:20px;font-size:14px;color:#5B7567;line-height:1.7">
       <li><a href="${SITE_URL}/login?next=${encodeURIComponent("/coach/settings/methodology")}" style="color:#0E5A41">Confirm your methodology settings</a></li>
       <li><a href="${SITE_URL}/login?next=${encodeURIComponent("/coach/invite")}" style="color:#0E5A41">Invite your first client</a></li>
       <li><a href="${SITE_URL}/login?next=${encodeURIComponent("/coach")}" style="color:#0E5A41">Explore your dashboard</a></li>
     </ol>
     <p style="margin:0 0 16px;font-size:15px;color:#5B7567;line-height:1.6">Pick a plan to unlock your dashboard:</p>
     <ul style="margin:0 0 16px;padding-left:20px;font-size:14px;color:#5B7567;line-height:1.6">
       ${COACH_PLANS.map((p) => `<li>${p.name} — $${p.priceUsd}/mo, ${p.clients} — the Compound app included for every one of them</li>`).join("\n       ")}
     </ul>`,
    // Route through magic-link sign-in — the applicant has no session yet, and
    // /coach/onboarding 404s for unauthenticated callers (anti-enumeration in
    // middleware.ts). /login?next= sends the link, then /auth/confirm lands
    // them on onboarding signed in.
    `${SITE_URL}/login?next=${encodeURIComponent("/coach/onboarding")}`,
    "Choose your plan",
    `coach-approved/${input.email}`,
    "coach",
  );
}

/**
 * Sent to the applicant immediately after they submit a coach application.
 * Confirms receipt and sets the expectation of a 2-business-day review.
 * Deliberately contains NO connection code — that only ships in the approval email.
 */
export async function sendCoachApplicationReceivedEmail(input: {
  email:     string;
  coachName: string;
}): Promise<void> {
  await billingEmail(
    input.email,
    `We received your coaching application`,
    `Application received, ${input.coachName.split(" ")[0]}`,
    `<p style="margin:0 0 16px;font-size:15px;color:#5B7567;line-height:1.6">Thanks for applying to Compound for Coaches. We review every application to confirm credentials before granting access to client financial data.</p>
     <p style="margin:0 0 16px;font-size:15px;color:#5B7567;line-height:1.6">You'll hear back from us within <strong>2 business days</strong>. In the meantime there's nothing else you need to do.</p>
     <p style="margin:0;font-size:14px;color:#A8B5AF;line-height:1.6">Questions? Reply to this email and we'll help.</p>`,
    `${SITE_URL}/coaches/apply`,
    "Back to the site",
    `coach-application-received/${input.email}`,
    "coach",
  );
}

/**
 * Sent to the applicant when an admin rejects their coach application.
 * Includes the admin's stated reason and invites them to reapply in future.
 */
export async function sendCoachApplicationRejectedEmail(input: {
  email:     string;
  coachName: string;
  reason:    string;
}): Promise<void> {
  const reasonBlock = input.reason
    ? `<p style="margin:0 0 16px;font-size:15px;color:#5B7567;line-height:1.6"><strong>Reason:</strong> ${escapeHtml(input.reason)}</p>`
    : "";
  await billingEmail(
    input.email,
    `Update on your Compound for Coaches application`,
    `Application update`,
    `<p style="margin:0 0 16px;font-size:15px;color:#5B7567;line-height:1.6">Thank you for your interest in Compound for Coaches. After reviewing your application, we're unable to approve it at this time.</p>
     ${reasonBlock}
     <p style="margin:0 0 16px;font-size:15px;color:#5B7567;line-height:1.6">If your circumstances change or you'd like to discuss this, please reply to this email — we're happy to help.</p>`,
    `${SITE_URL}/coaches`,
    "Learn more about Compound",
    `coach-application-rejected/${input.email}/${new Date().toISOString().slice(0, 10)}`,
    "coach",
  );
}

/**
 * Sent to ADMIN_ALERT_EMAIL when a new coach application is submitted.
 * Includes credential type and a direct link to the admin review queue.
 */
export async function sendAdminCoachApplicationEmail(input: {
  applicantName:       string;
  applicantEmail:      string;
  practiceDescription: string;
}): Promise<void> {
  const env = await getEnvAsync();
  const adminEmail = (env as unknown as { ADMIN_ALERT_EMAIL?: string }).ADMIN_ALERT_EMAIL;
  if (!adminEmail) return;

  await trackedSend({
    to:      adminEmail,
    via:     "cloudflare",
    subject: `New coach application — ${input.applicantName}`,
    idempotencyKey: `admin-coach-application/${input.applicantEmail}/${new Date().toISOString().slice(0, 10)}`,
    html: emailChrome(
      `<h1 style="margin:0 0 16px;font-size:22px;font-weight:700;color:#11281F;letter-spacing:-0.3px">New coach application</h1>
      <table style="width:100%;font-size:14px;color:#5B7567;border-collapse:collapse;margin:0 0 24px">
        <tr><td style="padding:6px 0;font-weight:600;color:#11281F;width:140px">Name</td><td>${escapeHtml(input.applicantName)}</td></tr>
        <tr><td style="padding:6px 0;font-weight:600;color:#11281F">Email</td><td>${escapeHtml(input.applicantEmail)}</td></tr>
      </table>
      <p style="font-size:13px;font-weight:600;color:#11281F;margin:0 0 6px">How they currently help people with money:</p>
      <blockquote style="margin:0 0 26px;padding:12px 16px;border-left:3px solid #D9952B;background:#FBFAF4;font-size:14px;color:#5B7567;line-height:1.65">
        ${escapeHtml(input.practiceDescription)}
      </blockquote>
      <div style="text-align:center">${emailBtn(`${SITE_URL}/admin/coaches/applications`, "Review application →")}</div>`,
    ).trim(),
  });
}

/**
 * Sent by the daily cron to coaches who were approved 7+ days ago but never
 * picked a plan at /coach/onboarding. One-shot per coach — dedup is enforced
 * by the caller via KV (`coach:activation_reminder:<coachId>`).
 */
export async function sendCoachActivationReminderEmail(input: {
  email:          string;
  coachName:      string;
  daysApproved:   number;
}): Promise<void> {
  const firstName = input.coachName.split(" ")[0];
  await billingEmail(
    input.email,
    `Your coach dashboard is waiting`,
    `Hey ${firstName} — pick a plan to get started`,
    `<p style="margin:0 0 16px;font-size:15px;color:#5B7567;line-height:1.6">You were approved as a coach ${input.daysApproved} days ago but haven't picked a plan yet. The dashboard is one click away.</p>
     <ul style="margin:0 0 16px;padding-left:20px;font-size:14px;color:#5B7567;line-height:1.6">
       ${COACH_PLANS.map((p) => `<li><strong>${p.name} — $${p.priceUsd}/mo</strong>, ${p.clients}</li>`).join("\n       ")}
     </ul>
     <p style="margin:0 0 16px;font-size:15px;color:#5B7567;line-height:1.6">Your plan covers your own Compound app — so you can run the tool on your own money while you onboard your first client.</p>`,
    // Sign-in first — see note in sendCoachApprovedEmail. A coach returning
    // days later almost certainly has no live session, so linking straight to
    // /coach/onboarding would 404.
    `${SITE_URL}/login?next=${encodeURIComponent("/coach/onboarding")}`,
    "Choose your plan",
    // Keyed on `daysApproved` — the ONE thing that varies the body — NOT the
    // calendar date. The KV "once-ever" marker is written only after a
    // successful send, so a lost/failed send leaves the coach a candidate again.
    // A per-CALENDAR-DAY key collided because `daysApproved` rolls over at the
    // coach's `approved_at` time-of-day, not UTC midnight: two attempts within
    // one UTC day (the cron runs ~02:00 UTC, plus queue retries) could straddle
    // the increment, producing the SAME key with a DIFFERENT body ("idempotency
    // key used but request body modified"). Keying on `daysApproved` makes every
    // retry with the same body truly idempotent, and a genuinely new body (the
    // next day's higher count) a fresh, non-colliding request.
    `coach-activation-reminder/${input.email}/${input.daysApproved}`,
    "coach",
  );
}

/**
 * Sent to a client when a coach invites them. The CTA includes the token in
 * the signup URL; clicking it lands at /signup?invite=<token>.
 */
export async function sendClientInvitationEmail(input: {
  toEmail:      string;
  coachName:    string;
  inviteUrl:    string;
  personalMessage: string | null;
}): Promise<void> {
  const personalBlock = input.personalMessage
    ? `<blockquote style="margin:12px 0 16px;padding:12px 16px;border-left:3px solid #D9952B;background:#FBFAF4;font-size:14px;color:#5B7567;font-style:italic">${escapeHtml(input.personalMessage)}</blockquote>`
    : "";

  let coachInviteToken: string | null = null;
  try { coachInviteToken = new URL(input.inviteUrl).searchParams.get("invite"); } catch { /* relative URL */ }
  await trackedSend({
    to:      input.toEmail,
    subject: `${input.coachName} invited you to Compound`,
    idempotencyKey: coachInviteToken ? `coach-invite/${coachInviteToken}` : `coach-invite/${input.toEmail}/${new Date().toISOString().slice(0, 10)}`,
    html: emailChrome(
      `<h1 style="margin:0 0 14px;font-size:22px;font-weight:700;color:#11281F;letter-spacing:-0.3px">${escapeHtml(input.coachName)} invited you to Compound</h1>
      <p style="margin:0 0 12px;font-size:15px;color:#5B7567;line-height:1.65">${escapeHtml(input.coachName)} uses Compound to support their coaching clients. Click below to set up your free account and connect with your coach.</p>
      ${personalBlock}
      <div style="text-align:center;margin-top:22px">${emailBtn(input.inviteUrl, "Accept invitation →", "gold")}</div>
      <p style="margin:26px 0 0;font-size:12px;color:#A8B5AF;text-align:center;line-height:1.6">This link expires in 7 days. If you didn&apos;t expect this email, you can safely ignore it.</p>`,
    ).trim(),
  });
}

// ── Onboarding + Plaid + activity emails ────────────────────────────────────

/**
 * Sent once after the user completes onboarding. Pure welcome — no upsell
 * (the trial-ending email handles billing prompts later).
 */
export function sendWelcomeEmail(email: string, firstName: string | null): Promise<void> {
  const greeting = firstName ? `Welcome, ${escapeHtml(firstName)}` : "Welcome to Compound";
  return billingEmail(
    email,
    `Welcome to ${SITE_NAME}`,
    greeting,
    `<p style="margin:0 0 16px;font-size:15px;color:#5B7567;line-height:1.6">You're set up. From here you can connect a bank, build a budget, set goals, and (if you want) connect with a financial coach.</p>
     <p style="margin:0 0 16px;font-size:15px;color:#5B7567;line-height:1.6">A few good first moves:</p>
     <ul style="margin:0 0 16px;padding-left:20px;font-size:14px;color:#5B7567;line-height:1.7">
       <li>Connect your primary checking account so transactions start landing automatically.</li>
       <li>Set a few budget categories. You can refine them as the real spend data comes in.</li>
       <li>Pick one savings goal — even small ones compound.</li>
     </ul>`,
    `${SITE_URL}/app`,
    "Open Compound",
    `welcome/${email}`,
  );
}

/**
 * Sent after a Plaid Link onSuccess + token exchange. Reassures the user
 * the connection worked and tells them what to expect over the next
 * 24 hours (transactions backfill via /transactions/get).
 */
export function sendBankConnectionSuccessEmail(input: {
  email:           string;
  institutionName: string;
  accountCount:    number;
  /**
   * Stable Plaid item id. Folded into the idempotency key so each bank gets
   * its own daily dedup slot — without it, connecting a second bank the same
   * day reuses `bank-connected/<email>/<date>` with a different body
   * (institution + account count), which Resend rejects. Falls back to a slug
   * of the institution name.
   */
  itemId?:         string;
}): Promise<void> {
  const scope = (input.itemId ?? input.institutionName)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 64) || "bank";
  return billingEmail(
    input.email,
    `${input.institutionName} connected to ${SITE_NAME}`,
    `${input.institutionName} is connected`,
    `<p style="margin:0 0 16px;font-size:15px;color:#5B7567;line-height:1.6">We linked ${input.accountCount} account${input.accountCount === 1 ? "" : "s"} from ${input.institutionName}. Your last 90 days of transactions will appear in the next few minutes — new transactions land within minutes of posting.</p>
     <p style="margin:0 0 16px;font-size:15px;color:#5B7567;line-height:1.6">Your bank credentials are never sent to or stored by Compound — Plaid handles the connection. You can disconnect any time from your Accounts page.</p>`,
    `${SITE_URL}/app/accounts`,
    "View accounts",
    `bank-connected/${input.email}/${scope}/${new Date().toISOString().slice(0, 10)}`,
  );
}

/**
 * Sent when a Plaid Item flips to needs_reauth (the bank revoked tokens,
 * password changed, MFA expired, etc.). Pairs with the in-app
 * `<ReauthBanner>` and a `plaid_reauth_required` notification.
 */
export function sendBankReauthRequiredEmail(input: {
  email:           string;
  institutionName: string;
  /**
   * Stable Plaid item id. Folded into the idempotency key so each bank gets
   * its own once-per-month dedup slot — without it, a second bank flipping to
   * needs_reauth in the same month reuses `bank-reauth/<email>/<month>` with a
   * different `institutionName` in the body, which Resend rejects ("request
   * body was modified"). Falls back to a slug of the institution name.
   */
  itemId?:         string;
}): Promise<void> {
  const scope = (input.itemId ?? input.institutionName)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 64) || "bank";
  return billingEmail(
    input.email,
    `${SITE_NAME}: ${input.institutionName} needs a quick reconnect`,
    "Your bank connection needs a quick reconnect",
    `<p style="margin:0 0 16px;font-size:15px;color:#5B7567;line-height:1.6">Your ${input.institutionName} connection has expired — banks ask us to reconnect periodically (a password change, MFA refresh, or quarterly security policy). Until you reconnect, no new transactions will sync from that bank.</p>
     <p style="margin:0 0 16px;font-size:15px;color:#5B7567;line-height:1.6">Reconnecting takes ~30 seconds and won't lose any of your data.</p>`,
    `${SITE_URL}/app/accounts`,
    "Reconnect now",
    `bank-reauth/${input.email}/${scope}/${new Date().toISOString().slice(0, 7)}`,
  );
}

/**
 * Sent when the spending anomaly detector notices one or more categories
 * running significantly above the 3-month average. Framed as a friendly
 * budget heads-up — NOT a security alert.
 *
 * Idempotency key is per-user per-month per-tier-signature: at most one
 * summary email fires per calendar month for a given set of category
 * escalation tiers. A category crossing a higher band later in the month
 * changes `tierSig` and so sends a fresh email, while a re-sync at the same
 * tiers stays deduped. Omitting `tierSig` falls back to once-per-month.
 */
export function sendSpendingAnomalyEmail(input: {
  email:    string;
  category: string;   // e.g. "Gas" (single) or "Spending up across categories" (multi)
  detail:   string;   // 1-line human-readable summary
  tierSig?: string;   // stable per-run signature of triggered (category, tier) pairs
}): Promise<void> {
  // Resend caps idempotency keys at 256 chars; the prefix + email + month
  // leave plenty of room, but bound the signature defensively.
  const sig = (input.tierSig ?? "").slice(0, 120);
  return billingEmail(
    input.email,
    `${SITE_NAME}: Spending alert for ${new Date().toLocaleString("default", { month: "long" })}`,
    "Heads up on your spending this month",
    `<p style="margin:0 0 16px;font-size:15px;color:#5B7567;line-height:1.6">We noticed some categories running higher than usual:</p>
     <blockquote style="margin:0 0 16px;padding:12px 16px;border-left:3px solid #D9952B;background:#FBFAF4;font-size:14px;color:#5B7567">
       <strong>${escapeHtml(input.category)}.</strong> ${escapeHtml(input.detail)}
     </blockquote>
     <p style="margin:0 0 16px;font-size:15px;color:#5B7567;line-height:1.6">This is just a heads-up — no action required. Review your transactions if you'd like to adjust your budget.</p>`,
    `${SITE_URL}/app/transactions`,
    "Review transactions",
    `spending-anomaly/${input.email}/${new Date().toISOString().slice(0, 7)}${sig ? `/${sig}` : ""}`,
  );
}

// ── Data-export email ────────────────────────────────────────────────────────

/**
 * Sent when an async data-export job finishes. The payload is attached as
 * either `export.json` or `export.csv`. Resend caps attachments at ~40 MB —
 * for larger exports we'd need to switch to a signed URL.
 */
export async function sendDataExportEmail(
  email: string,
  payload: {
    format:       "json" | "csv";
    rowCounts:    Record<string, number>;
    downloadUrl:  string;
    expiresAt:    Date;
  },
  timeZone: string = "UTC",
): Promise<void> {
  const totalRows  = Object.values(payload.rowCounts).reduce((s, n) => s + n, 0);
  const expiresLabel = payload.expiresAt.toLocaleDateString("en-US", {
    year: "numeric", month: "long", day: "numeric", timeZone,
  });

  const rowSummary = Object.entries(payload.rowCounts)
    .filter(([, count]) => count > 0)
    .map(([table, count]) => `<li style="margin:2px 0">${table}: <strong>${count}</strong></li>`)
    .join("");

  await trackedSend({
    to:      email,
    subject: `Your ${SITE_NAME} data export`,
    idempotencyKey: `data-export/${email}/${new Date().toISOString().slice(0, 10)}`,
    html: emailChrome(
      `<h1 style="margin:0 0 14px;font-size:22px;font-weight:700;color:#11281F;letter-spacing:-0.3px">Your data export is ready</h1>
      <p style="margin:0 0 22px;font-size:15px;color:#5B7567;line-height:1.65">
        We&rsquo;ve packaged every record we hold for your account &mdash;
        ${totalRows.toLocaleString()} rows in total &mdash; into a ${payload.format.toUpperCase()} file.
      </p>
      <div style="text-align:center;margin-bottom:24px">${emailBtn(payload.downloadUrl, "Download your export")}</div>
      <p style="margin:0 0 16px;font-size:13px;color:#A8B5AF;line-height:1.6">
        The link expires on <strong>${expiresLabel}</strong>. You&rsquo;ll need
        to be signed in to download. If the link expires, request a new export
        from <a href="${SITE_URL}/app/settings/data" style="color:#0E5A41">Settings &rarr; Data &amp; privacy</a>.
      </p>
      ${rowSummary ? `<details style="margin:0 0 16px"><summary style="font-size:13px;color:#5B7567;cursor:pointer">What&rsquo;s included</summary><ul style="margin:8px 0 0;padding-left:20px;font-size:13px;color:#5B7567">${rowSummary}</ul></details>` : ""}
      <p style="margin:0;font-size:13px;color:#A8B5AF;line-height:1.6">
        This file contains financial information &mdash; keep it somewhere safe.
      </p>`,
    ).trim(),
  });
}
