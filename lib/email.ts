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
