import { Resend } from "resend";
import { SITE_NAME, SITE_URL } from "@/lib/constants";
import { createAdminClient } from "@/lib/supabase/admin";
import { currentPeriodMonth } from "@/lib/admin/metrics";

export function createResendClient() {
  const apiKey = process.env.RESEND_API_KEY;
  if (!apiKey) throw new Error("Missing RESEND_API_KEY env var");
  return new Resend(apiKey);
}

/**
 * Fire-and-forget increment of the monthly Resend send counter (table
 * `email_send_counters`). Called after every successful email send so the
 * admin cost dashboard and the threshold alerter have an in-DB view of our
 * Resend usage.
 *
 * Failures are swallowed deliberately — losing a count is acceptable; the
 * downside of throwing here would be a successful email reporting failure
 * to the caller.
 */
function trackEmailSend(): void {
  try {
    const admin = createAdminClient();
    void admin
      .rpc("bump_email_send_counter", { p_month: currentPeriodMonth(), p_n: 1 })
      .then(({ error }) => {
        if (error) console.warn("[email] bump_email_send_counter failed:", error.message);
      });
  } catch (err) {
    console.warn("[email] trackEmailSend exception:", err instanceof Error ? err.message : err);
  }
}

export async function sendInviteEmail(
  email: string,
  inviteUrl: string,
  firstName?: string | null,
) {
  const resend = createResendClient();
  const fromDomain = process.env.RESEND_FROM_EMAIL ?? "noreply@makeitcompound.com";
  const greeting = firstName ? `Hi ${firstName},` : "Hi there,";

  const { error } = await resend.emails.send({
    from: `${SITE_NAME} <${fromDomain}>`,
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

  if (error) throw new Error(`Email send failed: ${error.message}`);
  trackEmailSend();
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
  const resend     = createResendClient();
  const fromDomain = process.env.RESEND_FROM_EMAIL ?? "noreply@makeitcompound.com";
  const cancelUrl  = `${SITE_URL}/auth/deletion-scheduled`;
  const formatted  = new Date(scheduledAt).toLocaleDateString("en-US", {
    weekday: "long", year: "numeric", month: "long", day: "numeric",
  });

  const { error } = await resend.emails.send({
    from:    `${SITE_NAME} <${fromDomain}>`,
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

  if (error) throw new Error(`Email send failed: ${error.message}`);
  trackEmailSend();
}

/**
 * Sent after the hard-delete completes. Final confirmation that everything
 * has been erased — no action required.
 */
export async function sendDeletionCompletedEmail(email: string): Promise<void> {
  const resend     = createResendClient();
  const fromDomain = process.env.RESEND_FROM_EMAIL ?? "noreply@makeitcompound.com";

  const { error } = await resend.emails.send({
    from:    `${SITE_NAME} <${fromDomain}>`,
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

  if (error) throw new Error(`Email send failed: ${error.message}`);
  trackEmailSend();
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
  return (async () => {
    const resend     = createResendClient();
    const fromDomain = process.env.RESEND_FROM_EMAIL ?? "noreply@makeitcompound.com";
    const { error } = await resend.emails.send({
      from:    `${SITE_NAME} <${fromDomain}>`,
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
    if (error) throw new Error(`Email send failed: ${error.message}`);
    trackEmailSend();
  })();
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

// ── Data-export email ────────────────────────────────────────────────────────

/**
 * Sent when an async data-export job finishes. The payload is attached as
 * either `export.json` or `export.csv`. Resend caps attachments at ~40 MB —
 * for larger exports we'd need to switch to a signed URL.
 */
export async function sendDataExportEmail(
  email: string,
  payload: { format: "json" | "csv"; bytes: Uint8Array; rowCounts: Record<string, number> },
): Promise<void> {
  const resend     = createResendClient();
  const fromDomain = process.env.RESEND_FROM_EMAIL ?? "noreply@makeitcompound.com";
  const filename   = payload.format === "json" ? "make-it-compound-export.json" : "make-it-compound-export.csv";
  const totalRows  = Object.values(payload.rowCounts).reduce((s, n) => s + n, 0);

  const rowSummary = Object.entries(payload.rowCounts)
    .filter(([, count]) => count > 0)
    .map(([table, count]) => `<li style="margin:2px 0">${table}: <strong>${count}</strong></li>`)
    .join("");

  const { error } = await resend.emails.send({
    from:    `${SITE_NAME} <${fromDomain}>`,
    to:      email,
    subject: `Your ${SITE_NAME} data export`,
    attachments: [{
      filename,
      content: Buffer.from(payload.bytes).toString("base64"),
    }],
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
      <p style="margin:0 0 16px;font-size:15px;color:#475569;line-height:1.6">
        The ${payload.format.toUpperCase()} file attached to this email contains every
        record we hold for your account — ${totalRows.toLocaleString()} rows in total.
      </p>
      ${rowSummary ? `<ul style="margin:0 0 16px;padding-left:20px;font-size:13px;color:#475569">${rowSummary}</ul>` : ""}
      <p style="margin:0;font-size:13px;color:#94a3b8;line-height:1.6">
        This file contains financial information — keep it somewhere safe.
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

  if (error) throw new Error(`Email send failed: ${error.message}`);
  trackEmailSend();
}
