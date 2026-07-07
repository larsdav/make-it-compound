/**
 * Shared admin-alert email sender for the consumer worker's crons.
 *
 * Cron code can't import Next.js email paths (no OpenNext context), so alerts
 * go out directly. cost-alerts.ts, daily.ts and heartbeat.ts all funnel
 * through here so the from-address, wrapper markup, and the missing-config
 * no-op live in exactly one place.
 *
 * Provider (2026-07-07 split): Cloudflare Email Sending first — sends to the
 * verified admin destination address are free + quota-exempt — with the
 * original Resend REST call as fallback so an alert never dies with the beta
 * provider. See lib/email/cloudflare-send.ts for the split rationale.
 */

import { logger } from "@/lib/log";
import {
  sendViaCloudflare,
  type CloudflareEmailSender,
} from "@/lib/email/cloudflare-send";

const log = logger.child({ module: "cron.alert-email" });

export interface AlertEmailEnv {
  RESEND_API_KEY?:    string;
  ADMIN_ALERT_EMAIL?: string;
  EMAIL_SEND?:        CloudflareEmailSender;
}

/**
 * Send an HTML admin alert. No-ops (with a warn log) when neither provider
 * is configured or the admin address is missing — callers never need to
 * guard. `subjectTag` becomes the bracketed prefix, e.g. "cost-alert" →
 * "[cost-alert] <subject>". Throws when ALL configured providers fail so
 * callers can decide whether to record the alert as delivered.
 */
export async function sendAdminAlert(
  env:        AlertEmailEnv,
  subjectTag: string,
  subject:    string,
  bodyHtml:   string,
  footer      = "Sent by the daily cron on the consumer worker.",
): Promise<void> {
  if (!env.ADMIN_ALERT_EMAIL || (!env.RESEND_API_KEY && !env.EMAIL_SEND)) {
    log.warn("send_skipped", { reason: "missing email provider or ADMIN_ALERT_EMAIL", subjectTag });
    return;
  }
  const fullSubject = `[${subjectTag}] ${subject}`;
  const html = `<div style="font-family:system-ui,sans-serif;max-width:560px;margin:0 auto;padding:24px"><h2 style="color:#1A1A18">${subject}</h2>${bodyHtml}<p style="font-size:12px;color:#94a3b8;margin-top:24px;border-top:1px solid #e2e8f0;padding-top:12px">${footer}</p></div>`;

  if (env.EMAIL_SEND) {
    try {
      await sendViaCloudflare(env.EMAIL_SEND, {
        to: env.ADMIN_ALERT_EMAIL,
        subject: fullSubject,
        html,
      });
      return;
    } catch (err) {
      log.warn("cf_send_failed_falling_back_to_resend", { err, subjectTag });
    }
  }

  if (!env.RESEND_API_KEY) {
    throw new Error("Admin alert failed: Cloudflare send failed and RESEND_API_KEY is unset");
  }
  const res = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: {
      Authorization:  `Bearer ${env.RESEND_API_KEY}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      from:    "Compound <hello@makeitcompound.com>",
      to:      [env.ADMIN_ALERT_EMAIL],
      subject: fullSubject,
      html,
    }),
  });
  if (!res.ok) {
    throw new Error(`Resend failed ${res.status}: ${await res.text()}`);
  }
}
