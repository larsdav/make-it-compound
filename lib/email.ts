import { Resend } from "resend";
import { SITE_NAME, SITE_URL } from "@/lib/constants";

export function createResendClient() {
  const apiKey = process.env.RESEND_API_KEY;
  if (!apiKey) throw new Error("Missing RESEND_API_KEY env var");
  return new Resend(apiKey);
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
}
