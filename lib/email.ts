import { Resend } from "resend";
import { SITE_NAME, SITE_URL } from "@/lib/constants";
import { getEnvAsync } from "@/lib/cf-context";
import { currentPeriodMonth } from "@/lib/admin/metrics";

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
      console.error(
        "[email] getEnvAsync threw while resolving RESEND_API_KEY:",
        err instanceof Error ? err.message : err,
      );
    }
  }
  if (!apiKey) {
    // Diagnostic log so the next failure tells us exactly where the chain
    // broke instead of just "Missing RESEND_API_KEY". Doesn't log the key
    // itself — only whether it was found and via which source.
    console.error("[email] RESEND_API_KEY lookup failed", {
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
}

/**
 * Wrap Resend's send with two pieces every site needs:
 *   1. Plain-text fallback derived from the HTML (deliverability + a11y).
 *   2. Send-counter bookkeeping (admin dashboard reads it).
 *
 * Throws on Resend errors so the caller's existing try/catch keeps working.
 */
export async function trackedSend(input: TrackedSendInput): Promise<void> {
  const resend     = await createResendClient();
  const fromDomain = input.from ?? process.env.RESEND_FROM_EMAIL ?? "noreply@makeitcompound.com";
  const text       = input.text ?? htmlToText(input.html);

  const { error } = await resend.emails.send({
    from:        fromDomain.includes("<") ? fromDomain : `${SITE_NAME} <${fromDomain}>`,
    to:          input.to,
    subject:     input.subject,
    html:        input.html,
    text,
    headers:     input.headers,
    attachments: input.attachments,
  });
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
  const { getCloudflareContext } = await import("@opennextjs/cloudflare");
  const cfCtx = await getCloudflareContext({ async: true });
  const env   = cfCtx.env as unknown as {
    DB_AUDIT: { prepare: (q: string) => { bind: (...a: unknown[]) => { run: () => Promise<unknown> } } };
    RESEND_WEBHOOK_SECRET?: string;
  };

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
      console.warn("[email] trackEmailSend write failed:", err instanceof Error ? err.message : err);
    });

  if (cfCtx.ctx?.waitUntil) {
    cfCtx.ctx.waitUntil(write as Promise<unknown>);
  } else {
    await write;
  }
}

export async function sendInviteEmail(
  email: string,
  inviteUrl: string,
  firstName?: string | null,
) {
  const greeting = firstName ? `Hi ${firstName},` : "Hi there,";

  await trackedSend({
    to: email,
    subject: `You've been invited to ${SITE_NAME}`,
    html: `
<!DOCTYPE html>
<html>
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head>
<body style="font-family:sans-serif;background:#FAF8F4;margin:0;padding:40px 16px">
  <div style="max-width:520px;margin:0 auto;background:#fff;border-radius:16px;overflow:hidden;box-shadow:0 1px 4px rgba(0,0,0,.08)">
    <div style="background:#085041;padding:28px 32px;text-align:center">
      <span style="font-size:20px;font-weight:700;color:#fff;letter-spacing:-.3px">
        Make It <span style="color:#EF9F27">Compound</span>
      </span>
    </div>
    <div style="padding:40px 32px">
      <h1 style="margin:0 0 12px;font-size:22px;font-weight:700;color:#1A1A18">You&apos;re Invited</h1>
      <p style="margin:0 0 24px;font-size:15px;color:#475569;line-height:1.6">
        ${greeting} Your financial coaching portal is ready. Click the button below to create your account and get started.
      </p>
      <div style="text-align:center;margin:32px 0">
        <a href="${inviteUrl}"
           style="display:inline-block;background:#EF9F27;color:#1A1A18;font-weight:700;font-size:15px;padding:14px 32px;border-radius:12px;text-decoration:none">
          Accept Invitation →
        </a>
      </div>
      <p style="margin:24px 0 0;font-size:13px;color:#94a3b8;text-align:center">
        This link expires in 14 days. If you didn&apos;t expect this email, you can safely ignore it.
      </p>
      <p style="margin:8px 0 0;font-size:12px;color:#cbd5e1;text-align:center;word-break:break-all">
        ${inviteUrl}
      </p>
    </div>
    <div style="background:#f8fafc;padding:20px 32px;text-align:center;border-top:1px solid #f1f5f9">
      <p style="margin:0;font-size:12px;color:#94a3b8">
        © ${new Date().getFullYear()} ${SITE_NAME} · <a href="${SITE_URL}" style="color:#085041;text-decoration:none">${SITE_URL.replace(/^https?:\/\//, "")}</a>
      </p>
    </div>
  </div>
</body>
</html>`,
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
): Promise<void> {
  const cancelUrl  = `${SITE_URL}/auth/deletion-scheduled`;
  const formatted  = new Date(scheduledAt).toLocaleDateString("en-US", {
    weekday: "long", year: "numeric", month: "long", day: "numeric",
  });

  await trackedSend({
    to:      email,
    subject: `Your ${SITE_NAME} account is scheduled for deletion`,
    html: `
<!DOCTYPE html>
<html>
<body style="font-family:sans-serif;background:#FAF8F4;margin:0;padding:40px 16px">
  <div style="max-width:520px;margin:0 auto;background:#fff;border-radius:16px;overflow:hidden;box-shadow:0 1px 4px rgba(0,0,0,.08)">
    <div style="background:#085041;padding:28px 32px;text-align:center">
      <span style="font-size:20px;font-weight:700;color:#fff;letter-spacing:-.3px">
        Make It <span style="color:#EF9F27">Compound</span>
      </span>
    </div>
    <div style="padding:40px 32px">
      <h1 style="margin:0 0 12px;font-size:22px;font-weight:700;color:#1A1A18">Deletion scheduled</h1>
      <p style="margin:0 0 16px;font-size:15px;color:#475569;line-height:1.6">
        Your account is scheduled for permanent deletion on
        <strong style="color:#1A1A18">${formatted}</strong>.
      </p>
      <p style="margin:0 0 24px;font-size:15px;color:#475569;line-height:1.6">
        We've signed you out of all active sessions. If you change your mind,
        you have 7 days to cancel by signing back in and clicking the cancel
        link.
      </p>
      <div style="text-align:center;margin:32px 0">
        <a href="${cancelUrl}"
           style="display:inline-block;background:#085041;color:#fff;font-weight:600;font-size:14px;padding:12px 28px;border-radius:12px;text-decoration:none">
          Cancel deletion
        </a>
      </div>
      <p style="margin:24px 0 0;font-size:12px;color:#94a3b8;line-height:1.6">
        After ${formatted}, your transactions, accounts, budgets, goals, and any
        connected banks will be permanently erased. This cannot be undone.
      </p>
    </div>
    <div style="background:#f8fafc;padding:20px 32px;text-align:center;border-top:1px solid #f1f5f9">
      <p style="margin:0;font-size:12px;color:#94a3b8">
        © ${new Date().getFullYear()} ${SITE_NAME}
      </p>
    </div>
  </div>
</body>
</html>`.trim(),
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
    html: `
<!DOCTYPE html>
<html>
<body style="font-family:sans-serif;background:#FAF8F4;margin:0;padding:40px 16px">
  <div style="max-width:520px;margin:0 auto;background:#fff;border-radius:16px;overflow:hidden;box-shadow:0 1px 4px rgba(0,0,0,.08)">
    <div style="background:#085041;padding:28px 32px;text-align:center">
      <span style="font-size:20px;font-weight:700;color:#fff;letter-spacing:-.3px">
        Make It <span style="color:#EF9F27">Compound</span>
      </span>
    </div>
    <div style="padding:40px 32px">
      <h1 style="margin:0 0 12px;font-size:22px;font-weight:700;color:#1A1A18">Account deleted</h1>
      <p style="margin:0 0 16px;font-size:15px;color:#475569;line-height:1.6">
        Your ${SITE_NAME} account and all associated data have been permanently
        erased — transactions, accounts, budgets, goals, and any linked bank
        connections.
      </p>
      <p style="margin:0;font-size:15px;color:#475569;line-height:1.6">
        Thanks for being with us. If you decide to return, you're always welcome to sign up again.
      </p>
    </div>
    <div style="background:#f8fafc;padding:20px 32px;text-align:center;border-top:1px solid #f1f5f9">
      <p style="margin:0;font-size:12px;color:#94a3b8">
        © ${new Date().getFullYear()} ${SITE_NAME}
      </p>
    </div>
  </div>
</body>
</html>`.trim(),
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
): Promise<void> {
  return trackedSend({
    to:      email,
    subject,
    html: `
<!DOCTYPE html><html><body style="font-family:sans-serif;background:#FAF8F4;margin:0;padding:40px 16px">
  <div style="max-width:520px;margin:0 auto;background:#fff;border-radius:16px;overflow:hidden;box-shadow:0 1px 4px rgba(0,0,0,.08)">
    <div style="background:#085041;padding:28px 32px;text-align:center">
      <span style="font-size:20px;font-weight:700;color:#fff;letter-spacing:-.3px">Make It <span style="color:#EF9F27">Compound</span></span>
    </div>
    <div style="padding:40px 32px">
      <h1 style="margin:0 0 12px;font-size:22px;font-weight:700;color:#1A1A18">${headline}</h1>
      ${bodyHtml}
      <div style="text-align:center;margin:32px 0 8px">
        <a href="${ctaHref}" style="display:inline-block;background:#085041;color:#fff;font-weight:600;font-size:14px;padding:12px 28px;border-radius:12px;text-decoration:none">${ctaLabel}</a>
      </div>
    </div>
    <div style="background:#f8fafc;padding:20px 32px;text-align:center;border-top:1px solid #f1f5f9">
      <p style="margin:0;font-size:12px;color:#94a3b8">© ${new Date().getFullYear()} ${SITE_NAME}</p>
    </div>
  </div>
</body></html>`.trim(),
  });
}

export function sendTrialEndingEmail(email: string, trialEndIso: string | null): Promise<void> {
  const dateStr = trialEndIso ? new Date(trialEndIso).toLocaleDateString("en-US", { weekday: "long", month: "long", day: "numeric" }) : "soon";
  return billingEmail(
    email,
    `Your ${SITE_NAME} trial ends ${dateStr}`,
    "Your free trial is ending soon",
    `<p style="margin:0 0 16px;font-size:15px;color:#475569;line-height:1.6">Your 14-day free trial ends on <strong>${dateStr}</strong>. Add a payment method to keep your account active and avoid losing access to your budget and connected accounts.</p>`,
    `${SITE_URL}/app/settings/billing`,
    "Add payment method",
  );
}

export function sendPaymentFailedEmail(email: string): Promise<void> {
  return billingEmail(
    email,
    `${SITE_NAME}: payment failed`,
    "We couldn't process your payment",
    `<p style="margin:0 0 16px;font-size:15px;color:#475569;line-height:1.6">Your most recent payment didn't go through. Update your payment method to keep access to your account.</p>`,
    `${SITE_URL}/app/settings/billing`,
    "Update payment method",
  );
}

export function sendSubscriptionCancelledEmail(email: string): Promise<void> {
  return billingEmail(
    email,
    `${SITE_NAME}: subscription cancelled`,
    "Your subscription is cancelled",
    `<p style="margin:0 0 16px;font-size:15px;color:#475569;line-height:1.6">Your subscription has been cancelled. Your data is still safe — if you'd like to come back, you can resubscribe any time.</p>`,
    `${SITE_URL}/pricing`,
    "Resubscribe",
  );
}

export function sendSubscriptionRenewedEmail(email: string): Promise<void> {
  return billingEmail(
    email,
    `${SITE_NAME}: subscription renewed`,
    "Your subscription has renewed",
    `<p style="margin:0 0 16px;font-size:15px;color:#475569;line-height:1.6">Thanks for sticking with us — your subscription has renewed for another period.</p>`,
    `${SITE_URL}/app`,
    "Open dashboard",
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
    ? `<p style="margin:0 0 16px;font-size:15px;color:#475569;line-height:1.6">${partnerName} can now view your budget, transactions, and accounts (read-only). They can't make any changes, and you can disconnect any time from your settings.</p>`
    : `<p style="margin:0 0 16px;font-size:15px;color:#475569;line-height:1.6">${partnerName} added your coach code and is now connected. Their data is available from your coach dashboard.</p>`;
  return billingEmail(
    email,
    subject,
    headline,
    body,
    side === "customer" ? `${SITE_URL}/app/settings/coach` : `${SITE_URL}/coach`,
    side === "customer" ? "Manage coach" : "View clients",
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
    ? `<p style="margin:0 0 16px;font-size:15px;color:#475569;line-height:1.6">${partnerName} no longer has access to your budget or transactions. Your data is intact — only the connection was severed.</p>`
    : `<p style="margin:0 0 16px;font-size:15px;color:#475569;line-height:1.6">${partnerName} removed the connection. They no longer appear in your coach dashboard.</p>`;
  return billingEmail(
    email,
    subject,
    headline,
    body,
    `${SITE_URL}/app/settings/coach`,
    "Open settings",
  );
}

// ── Compound for Coaches emails ──────────────────────────────────────────────

/**
 * Sent immediately after a coach submits at /coaches/apply. Reassures them
 * that someone will review and gives the rough timeline (1-3 days).
 */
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
    `<p style="margin:0 0 16px;font-size:15px;color:#475569;line-height:1.6">${daysLine} Compound has been quietly tracking everything for you — your transactions are categorized, your budget is up to date, and there might be a few wins (or surprises) waiting.</p>
     <p style="margin:0 0 16px;font-size:15px;color:#475569;line-height:1.6">Take five minutes to scroll through your dashboard. I'll see what you see, and we can talk about it next session.</p>`,
    `${SITE_URL}/app`,
    "Open Compound",
  );
}

export async function sendCoachApplicationReceivedEmail(email: string, applicantName: string): Promise<void> {
  await billingEmail(
    email,
    `We received your Compound for Coaches application`,
    `Thanks, ${applicantName.split(" ")[0]}`,
    `<p style="margin:0 0 16px;font-size:15px;color:#475569;line-height:1.6">We've received your application to join Compound for Coaches. We review applications within 1-3 business days and will email you the next step as soon as a decision is made.</p>
     <p style="margin:0 0 16px;font-size:15px;color:#475569;line-height:1.6">In the meantime, take a look at our coaching philosophy and the kind of support we expect each coach to provide to their clients.</p>`,
    `${SITE_URL}/for-coaches`,
    "Read the coaching philosophy",
  );
}

/**
 * Sent to ADMIN_EMAIL whenever a new application lands so they don't have
 * to refresh /admin/applications to know about it.
 */
export async function sendCoachApplicationAdminNotice(input: {
  adminEmail:    string;
  applicantName: string;
  applicantEmail: string;
  background:    string;
  motivation:    string;
}): Promise<void> {
  await trackedSend({
    to:      input.adminEmail,
    subject: `[Coach application] ${input.applicantName} (${input.applicantEmail})`,
    html: `
<!DOCTYPE html><html><body style="font-family:sans-serif;background:#FAF8F4;margin:0;padding:32px 16px">
  <div style="max-width:640px;margin:0 auto;background:#fff;border-radius:12px;overflow:hidden;box-shadow:0 1px 4px rgba(0,0,0,.06)">
    <div style="background:#085041;padding:20px 28px"><span style="font-size:16px;font-weight:700;color:#fff">Make It <span style="color:#EF9F27">Compound</span> · admin</span></div>
    <div style="padding:24px 28px">
      <h1 style="margin:0 0 8px;font-size:18px;color:#1A1A18">New coach application</h1>
      <p style="margin:0 0 12px;font-size:13px;color:#475569"><strong>${input.applicantName}</strong> &lt;${input.applicantEmail}&gt;</p>
      <h2 style="margin:16px 0 4px;font-size:13px;color:#1A1A18;text-transform:uppercase;letter-spacing:.05em">Background</h2>
      <p style="margin:0 0 12px;font-size:13px;color:#475569;white-space:pre-wrap">${escapeHtml(input.background)}</p>
      <h2 style="margin:16px 0 4px;font-size:13px;color:#1A1A18;text-transform:uppercase;letter-spacing:.05em">Why they want to join</h2>
      <p style="margin:0 0 12px;font-size:13px;color:#475569;white-space:pre-wrap">${escapeHtml(input.motivation)}</p>
      <p style="margin:16px 0 0;font-size:13px;color:#475569"><a href="${SITE_URL}/admin/applications" style="color:#085041">Open admin queue →</a></p>
    </div>
  </div>
</body></html>`.trim(),
  });
}

/**
 * Sent after admin approves a coach. The CTA points at /coach/onboarding
 * where they select a plan.
 */
export async function sendCoachApprovedEmail(input: {
  email:         string;
  coachName:     string;
  connectionCode: string;
}): Promise<void> {
  await billingEmail(
    input.email,
    `Welcome to Compound for Coaches`,
    `You're in, ${input.coachName.split(" ")[0]}`,
    `<p style="margin:0 0 16px;font-size:15px;color:#475569;line-height:1.6">Your application is approved. Compound for Coaches gives you a live view of every client's budget and transactions — so every session starts with facts, not guesses.</p>
     <p style="margin:0 0 16px;font-size:15px;color:#475569;line-height:1.6"><strong>Your coach code:</strong> <code style="background:#FAF8F4;padding:3px 6px;border-radius:4px;color:#085041">${input.connectionCode}</code></p>
     <p style="margin:0 0 16px;font-size:15px;color:#475569;line-height:1.6">Pick a plan to unlock your dashboard:</p>
     <ul style="margin:0 0 16px;padding-left:20px;font-size:14px;color:#475569;line-height:1.6">
       <li>Starter — $49/mo, up to 10 clients</li>
       <li>Growth — $99/mo, up to 30 clients</li>
       <li>Pro — $199/mo, unlimited clients</li>
     </ul>`,
    `${SITE_URL}/coach/onboarding`,
    "Choose your plan",
  );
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
    `<p style="margin:0 0 16px;font-size:15px;color:#475569;line-height:1.6">You were approved as a coach ${input.daysApproved} days ago but haven't picked a plan yet. The dashboard is one click away.</p>
     <ul style="margin:0 0 16px;padding-left:20px;font-size:14px;color:#475569;line-height:1.6">
       <li><strong>Starter — $49/mo</strong>, up to 10 clients</li>
       <li><strong>Growth — $99/mo</strong>, up to 30 clients</li>
       <li><strong>Pro — $199/mo</strong>, unlimited clients</li>
     </ul>
     <p style="margin:0 0 16px;font-size:15px;color:#475569;line-height:1.6">Your plan covers your own Compound app — so you can run the tool on your own money while you onboard your first client.</p>`,
    `${SITE_URL}/coach/onboarding`,
    "Choose your plan",
  );
}

export async function sendCoachRejectedEmail(input: {
  email:     string;
  coachName: string;
  reason:    string;
}): Promise<void> {
  await billingEmail(
    input.email,
    `Your Compound for Coaches application`,
    `Thanks for applying, ${input.coachName.split(" ")[0]}`,
    `<p style="margin:0 0 16px;font-size:15px;color:#475569;line-height:1.6">We've reviewed your application and won't be able to approve it at this time.</p>
     <p style="margin:0 0 16px;font-size:15px;color:#475569;line-height:1.6"><strong>Note from our team:</strong></p>
     <blockquote style="margin:0 0 16px;padding:12px 16px;border-left:3px solid #EF9F27;background:#FAF8F4;font-size:14px;color:#475569;font-style:italic">${escapeHtml(input.reason)}</blockquote>
     <p style="margin:0 0 16px;font-size:15px;color:#475569;line-height:1.6">You're welcome to reapply once your situation has changed — we'd love to hear from you again.</p>`,
    `${SITE_URL}/coaches/apply`,
    "Reapply later",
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
    ? `<blockquote style="margin:12px 0 16px;padding:12px 16px;border-left:3px solid #EF9F27;background:#FAF8F4;font-size:14px;color:#475569;font-style:italic">${escapeHtml(input.personalMessage)}</blockquote>`
    : "";

  await trackedSend({
    to:      input.toEmail,
    subject: `${input.coachName} invited you to Compound`,
    html: `
<!DOCTYPE html><html><body style="font-family:sans-serif;background:#FAF8F4;margin:0;padding:32px 16px">
  <div style="max-width:520px;margin:0 auto;background:#fff;border-radius:16px;overflow:hidden;box-shadow:0 1px 4px rgba(0,0,0,.08)">
    <div style="background:#085041;padding:28px 32px;text-align:center">
      <span style="font-size:20px;font-weight:700;color:#fff;letter-spacing:-.3px">Make It <span style="color:#EF9F27">Compound</span></span>
    </div>
    <div style="padding:40px 32px">
      <h1 style="margin:0 0 12px;font-size:22px;font-weight:700;color:#1A1A18">${escapeHtml(input.coachName)} invited you to Compound</h1>
      <p style="margin:0 0 12px;font-size:15px;color:#475569;line-height:1.6">${escapeHtml(input.coachName)} uses Compound to support their coaching clients. Click below to set up your free account and connect with your coach.</p>
      ${personalBlock}
      <div style="text-align:center;margin:24px 0">
        <a href="${input.inviteUrl}" style="display:inline-block;background:#EF9F27;color:#1A1A18;font-weight:700;font-size:15px;padding:14px 32px;border-radius:12px;text-decoration:none">Accept invitation →</a>
      </div>
      <p style="margin:24px 0 0;font-size:12px;color:#94a3b8;text-align:center">This link expires in 7 days. If you didn&apos;t expect this email, you can safely ignore it.</p>
    </div>
  </div>
</body></html>`.trim(),
  });
}

/**
 * Sent to the coach when a client accepts their invitation. Lets them know
 * the connection is live so they can prepare for the first session.
 */
export async function sendClientAcceptedInvitationEmail(input: {
  coachEmail: string;
  clientName: string;
}): Promise<void> {
  await billingEmail(
    input.coachEmail,
    `${input.clientName} accepted your invitation`,
    `${input.clientName} is now connected`,
    `<p style="margin:0 0 16px;font-size:15px;color:#475569;line-height:1.6">${escapeHtml(input.clientName)} accepted your invitation and is now connected to you in Compound. Their data will populate in your coach dashboard as they connect their bank and set up their budget.</p>`,
    `${SITE_URL}/coach`,
    "Open coach dashboard",
  );
}

// Minimal escaping for user-supplied text injected into the HTML emails above.
function escapeHtml(s: string): string {
  return s
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll("\"", "&quot;")
    .replaceAll("'", "&#039;");
}

// ── Onboarding + Plaid + activity emails ────────────────────────────────────

/**
 * Sent once after the user completes onboarding. Pure welcome — no upsell
 * (the trial-ending email handles billing prompts later).
 */
export function sendWelcomeEmail(email: string, firstName: string | null): Promise<void> {
  const greeting = firstName ? `Welcome, ${firstName}` : "Welcome to Compound";
  return billingEmail(
    email,
    `Welcome to ${SITE_NAME}`,
    greeting,
    `<p style="margin:0 0 16px;font-size:15px;color:#475569;line-height:1.6">You're set up. From here you can connect a bank, build a budget, set goals, and (if you want) connect with a financial coach.</p>
     <p style="margin:0 0 16px;font-size:15px;color:#475569;line-height:1.6">A few good first moves:</p>
     <ul style="margin:0 0 16px;padding-left:20px;font-size:14px;color:#475569;line-height:1.7">
       <li>Connect your primary checking account so transactions start landing automatically.</li>
       <li>Set a few budget categories. You can refine them as the real spend data comes in.</li>
       <li>Pick one savings goal — even small ones compound.</li>
     </ul>`,
    `${SITE_URL}/app`,
    "Open Compound",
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
}): Promise<void> {
  return billingEmail(
    input.email,
    `${input.institutionName} connected to ${SITE_NAME}`,
    `${input.institutionName} is connected`,
    `<p style="margin:0 0 16px;font-size:15px;color:#475569;line-height:1.6">We linked ${input.accountCount} account${input.accountCount === 1 ? "" : "s"} from ${input.institutionName}. Your last 90 days of transactions will appear in the next few minutes — new transactions land within minutes of posting.</p>
     <p style="margin:0 0 16px;font-size:15px;color:#475569;line-height:1.6">Your bank credentials are never sent to or stored by Compound — Plaid handles the connection. You can disconnect any time from your Accounts page.</p>`,
    `${SITE_URL}/app/accounts`,
    "View accounts",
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
}): Promise<void> {
  return billingEmail(
    input.email,
    `${SITE_NAME}: ${input.institutionName} needs a quick reconnect`,
    "Your bank connection needs a quick reconnect",
    `<p style="margin:0 0 16px;font-size:15px;color:#475569;line-height:1.6">Your ${input.institutionName} connection has expired — banks ask us to reconnect periodically (a password change, MFA refresh, or quarterly security policy). Until you reconnect, no new transactions will sync from that bank.</p>
     <p style="margin:0 0 16px;font-size:15px;color:#475569;line-height:1.6">Reconnecting takes ~30 seconds and won't lose any of your data.</p>`,
    `${SITE_URL}/app/accounts`,
    "Reconnect now",
  );
}

/**
 * Sent by the anomaly detector when something stands out — an unusually
 * large transaction, a burst of failed-login attempts, an admin reading
 * 1000+ rows in a minute. Generic on purpose: the email signals "go look
 * at the activity log" without leaking the kind of detail that would
 * help an attacker confirm what we noticed.
 */
export function sendUnusualActivityEmail(input: {
  email:    string;
  category: string;            // short label like "Bank charge", "Login attempts"
  detail:   string;            // 1-line summary the user will recognise
}): Promise<void> {
  return billingEmail(
    input.email,
    `${SITE_NAME}: unusual activity on your account`,
    "Heads up — we noticed something unusual",
    `<p style="margin:0 0 16px;font-size:15px;color:#475569;line-height:1.6">We flagged the following on your account:</p>
     <blockquote style="margin:0 0 16px;padding:12px 16px;border-left:3px solid #EF9F27;background:#FAF8F4;font-size:14px;color:#475569">
       <strong>${input.category}.</strong> ${input.detail}
     </blockquote>
     <p style="margin:0 0 16px;font-size:15px;color:#475569;line-height:1.6">If this was you, no action is needed. If it wasn't, sign in and review your account access log immediately — and change your sign-in email if you suspect compromise.</p>`,
    `${SITE_URL}/app/settings`,
    "Review account activity",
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
): Promise<void> {
  const totalRows  = Object.values(payload.rowCounts).reduce((s, n) => s + n, 0);
  const expiresLabel = payload.expiresAt.toLocaleDateString("en-US", {
    year: "numeric", month: "long", day: "numeric",
  });

  const rowSummary = Object.entries(payload.rowCounts)
    .filter(([, count]) => count > 0)
    .map(([table, count]) => `<li style="margin:2px 0">${table}: <strong>${count}</strong></li>`)
    .join("");

  await trackedSend({
    to:      email,
    subject: `Your ${SITE_NAME} data export`,
    html: `
<!DOCTYPE html>
<html>
<body style="font-family:sans-serif;background:#FAF8F4;margin:0;padding:40px 16px">
  <div style="max-width:520px;margin:0 auto;background:#fff;border-radius:16px;overflow:hidden;box-shadow:0 1px 4px rgba(0,0,0,.08)">
    <div style="background:#085041;padding:28px 32px;text-align:center">
      <span style="font-size:20px;font-weight:700;color:#fff;letter-spacing:-.3px">
        Make It <span style="color:#EF9F27">Compound</span>
      </span>
    </div>
    <div style="padding:40px 32px">
      <h1 style="margin:0 0 12px;font-size:22px;font-weight:700;color:#1A1A18">Your data export is ready</h1>
      <p style="margin:0 0 20px;font-size:15px;color:#475569;line-height:1.6">
        We&rsquo;ve packaged every record we hold for your account &mdash;
        ${totalRows.toLocaleString()} rows in total &mdash; into a ${payload.format.toUpperCase()} file.
      </p>
      <p style="margin:0 0 24px;text-align:center">
        <a href="${payload.downloadUrl}"
           style="display:inline-block;padding:12px 24px;background:#085041;color:#fff;text-decoration:none;border-radius:12px;font-weight:600;font-size:14px">
          Download your export
        </a>
      </p>
      <p style="margin:0 0 16px;font-size:13px;color:#94a3b8;line-height:1.6">
        The link expires on <strong>${expiresLabel}</strong>. You&rsquo;ll need
        to be signed in to download. If the link expires, request a new export
        from <a href="${SITE_URL}/app/settings/data" style="color:#085041">Settings &rarr; Data &amp; privacy</a>.
      </p>
      ${rowSummary ? `<details style="margin:0 0 16px"><summary style="font-size:13px;color:#475569;cursor:pointer">What&rsquo;s included</summary><ul style="margin:8px 0 0;padding-left:20px;font-size:13px;color:#475569">${rowSummary}</ul></details>` : ""}
      <p style="margin:0;font-size:13px;color:#94a3b8;line-height:1.6">
        This file contains financial information &mdash; keep it somewhere safe.
      </p>
    </div>
    <div style="background:#f8fafc;padding:20px 32px;text-align:center;border-top:1px solid #f1f5f9">
      <p style="margin:0;font-size:12px;color:#94a3b8">
        © ${new Date().getFullYear()} ${SITE_NAME}
      </p>
    </div>
  </div>
</body>
</html>`.trim(),
  });
}
