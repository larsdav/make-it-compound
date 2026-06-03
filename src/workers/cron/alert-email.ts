/**
 * Shared admin-alert email sender for the consumer worker's crons.
 *
 * Cron code can't import Next.js email paths (no OpenNext context), so alerts
 * go straight to the Resend REST API. cost-alerts.ts and heartbeat.ts both
 * funnel through here so the from-address, wrapper markup, and the
 * missing-config no-op live in exactly one place.
 */

import { logger } from "@/lib/log";

const log = logger.child({ module: "cron.alert-email" });

export interface AlertEmailEnv {
  RESEND_API_KEY?:    string;
  ADMIN_ALERT_EMAIL?: string;
}

/**
 * Send an HTML admin alert. No-ops (with a warn log) when Resend or the admin
 * address isn't configured — callers never need to guard. `subjectTag` becomes
 * the bracketed prefix, e.g. "cost-alert" → "[cost-alert] <subject>".
 * Throws on a non-2xx Resend response so callers can decide whether to record
 * the alert as delivered.
 */
export async function sendAdminAlert(
  env:        AlertEmailEnv,
  subjectTag: string,
  subject:    string,
  bodyHtml:   string,
  footer      = "Sent by the daily cron on the consumer worker.",
): Promise<void> {
  if (!env.RESEND_API_KEY || !env.ADMIN_ALERT_EMAIL) {
    log.warn("send_skipped", { reason: "missing RESEND_API_KEY or ADMIN_ALERT_EMAIL", subjectTag });
    return;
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
      subject: `[${subjectTag}] ${subject}`,
      html:    `<div style="font-family:system-ui,sans-serif;max-width:560px;margin:0 auto;padding:24px"><h2 style="color:#1A1A18">${subject}</h2>${bodyHtml}<p style="font-size:12px;color:#94a3b8;margin-top:24px;border-top:1px solid #e2e8f0;padding-top:12px">${footer}</p></div>`,
    }),
  });
  if (!res.ok) {
    throw new Error(`Resend failed ${res.status}: ${await res.text()}`);
  }
}
