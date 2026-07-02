/**
 * Hourly meeting-cadence cron — wired as "0 * * * *" on the consumer
 * worker (see wrangler.consumer.jsonc + src/workers/queue-consumer.ts).
 *
 * For every (coach, client) with a `next_session_at` in the next 24
 * hours (but not already past), builds the pre-session brief, emails
 * the rendered content to the coach, and stamps `last_brief_sent_at`
 * so future ticks don't re-send. Hourly cadence keeps the email
 * landing within ~1 hour of the 24h-before mark.
 *
 * Bounded at 200 sessions/run to keep the worker CPU budget intact.
 * Transient failures (rate-limit, AI down, Resend 5xx) leave
 * last_brief_sent_at untouched so the next tick retries. On a deployed
 * non-prod worker the send is suppressed (suppressOutboundMessaging) but
 * the row STILL stamps, so dev never emails real coaches nor retries hourly.
 */

import type { D1Database } from "@cloudflare/workers-types";
import type { CompoundEnv } from "@/lib/db/env";
import { buildSessionBrief, renderBriefHtml, type Brief } from "@/lib/coach/session-brief";
import { suppressOutboundMessaging } from "@/lib/prod-guard";
import { logger } from "@/lib/log";

const log = logger.child({ module: "cron.meeting-cadence" });

export interface CadenceCronEnv {
  DB_SESSIONS: D1Database;
  DB_CORE:     D1Database;
  RESEND_API_KEY?: string;
  NEXT_PUBLIC_SITE_URL?: string;
  /** Wrangler env name ("production" on prod). Read by suppressOutboundMessaging
   *  so the deployed dev worker never emails real coaches. */
  ENVIRONMENT?: string;
}

const MAX_BRIEFS_PER_RUN = 200;
const LOOKAHEAD_HOURS = 24;

interface CadenceRow {
  id:                  string;
  coach_id:            string;
  client_id:           string;
  next_session_at:     string;
  last_brief_sent_at:  string | null;
}

export async function runMeetingCadenceCron(env: CadenceCronEnv): Promise<void> {
  try {
    const now = new Date();
    const nowISO = now.toISOString();
    const horizon = new Date(now.getTime() + LOOKAHEAD_HOURS * 3_600_000).toISOString();

    const { results } = await env.DB_SESSIONS
      .prepare(
        `SELECT id, coach_id, client_id, next_session_at, last_brief_sent_at
         FROM coach_meeting_cadences
         WHERE cadence != 'off'
           AND next_session_at IS NOT NULL
           AND next_session_at >  ?
           AND next_session_at <= ?
           AND (last_brief_sent_at IS NULL
                OR last_brief_sent_at < strftime('%Y-%m-%dT%H:%M:%fZ', next_session_at, '-25 hours'))
         ORDER BY next_session_at ASC
         LIMIT ?`,
      )
      .bind(nowISO, horizon, MAX_BRIEFS_PER_RUN)
      .all<CadenceRow>();

    if (!results || results.length === 0) return;

    const { createAdminClient } = await import("@/lib/auth/admin");
    let admin: ReturnType<typeof createAdminClient> | null = null;
    try { admin = createAdminClient(); } catch { /* missing env → skip sends */ }

    for (const row of results) {
      try {
        const sent = await sendBriefEmail(env, admin, row);
        if (sent) {
          await env.DB_SESSIONS
            .prepare(
              `UPDATE coach_meeting_cadences
                 SET last_brief_sent_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
               WHERE id = ?`,
            )
            .bind(row.id)
            .run();
        }
      } catch (err) {
        log.error("row_failed", { cadenceId: row.id, err });
      }
    }
  } catch (err) {
    log.error("cron_failed", { err });
  }
}

/**
 * Returns true when the row should be marked sent (either the email went
 * out, OR we deliberately skipped because email is disabled in this env).
 * Returns false on transient failures so the cron re-tries next tick.
 */
async function sendBriefEmail(
  env: CadenceCronEnv,
  admin: ReturnType<typeof import("@/lib/auth/admin").createAdminClient> | null,
  row: CadenceRow,
): Promise<boolean> {
  // Outbound email is suppressed on the deployed dev worker — only production
  // ever reaches real inboxes (see suppressOutboundMessaging). This cron POSTs
  // to the Resend API directly (it doesn't route through lib/email's
  // trackedSend), so it needs its own gate. Pass env.ENVIRONMENT explicitly —
  // this is a plain Worker, not OpenNext, so process.env may not be populated.
  // Return TRUE so last_brief_sent_at still stamps and the dev worker doesn't
  // retry the same row every hour.
  if (suppressOutboundMessaging(env.ENVIRONMENT)) {
    log.info("email_suppressed_non_prod", { cadenceId: row.id });
    return true;
  }
  if (!env.RESEND_API_KEY) {
    log.warn("resend_key_missing", { cadenceId: row.id });
    return false;
  }
  if (!admin) {
    log.warn("admin_client_unavailable", { cadenceId: row.id });
    return false;
  }

  const userRes = await admin.auth.admin.getUserById(row.coach_id).catch(() => null);
  const coachEmail = userRes?.data?.user?.email;
  if (!coachEmail) {
    log.warn("coach_email_missing", { coachId: row.coach_id });
    return false;
  }

  const [coachRow, clientRow] = await Promise.all([
    env.DB_CORE
      .prepare("SELECT full_name, preferred_timezone FROM profiles WHERE id = ? LIMIT 1")
      .bind(row.coach_id)
      .first<{ full_name: string | null; preferred_timezone: string | null }>(),
    env.DB_CORE
      .prepare("SELECT full_name FROM profiles WHERE id = ? LIMIT 1")
      .bind(row.client_id)
      .first<{ full_name: string | null }>(),
  ]);

  let brief: Brief | null = null;
  try {
    brief = await buildSessionBrief(row.client_id, env as unknown as CompoundEnv);
  } catch (err) {
    log.error("buildSessionBrief_failed", { clientId: row.client_id, err });
    // Fall through — still send an email with the link so the coach has
    // something the morning of the session.
  }

  // Render the session time in the coach's timezone — this email runs on a
  // Workers cron (UTC), so without an explicit timeZone the time would be off
  // by the coach's UTC offset. timeZoneName makes the zone unambiguous.
  const coachTz = coachRow?.preferred_timezone ?? "UTC";
  // NB: dateStyle/timeStyle cannot be combined with timeZoneName — the pair
  // throws "TypeError: Invalid option" (ECMA-402). Spell out the components.
  const sessionAt = new Date(row.next_session_at).toLocaleString("en-US", {
    weekday:      "long",
    year:         "numeric",
    month:        "long",
    day:          "numeric",
    hour:         "numeric",
    minute:       "2-digit",
    timeZone: coachTz,
    timeZoneName: "short",
  });
  const coachName  = coachRow?.full_name ?? "Coach";
  const clientName = clientRow?.full_name ?? "your client";
  const subject = `Pre-session brief for ${clientName}`;
  const briefUrl = `${env.NEXT_PUBLIC_SITE_URL ?? "https://makeitcompound.com"}/coach/clients/${encodeURIComponent(row.client_id)}`;

  const briefBlock = brief
    ? renderBriefHtml(brief)
    : `<p style="color:#a00;">(Brief content unavailable — open the dashboard for the full view.)</p>`;

  const res = await fetch("https://api.resend.com/emails", {
    method:  "POST",
    headers: {
      "Authorization": `Bearer ${env.RESEND_API_KEY}`,
      "Content-Type":  "application/json",
    },
    body: JSON.stringify({
      from: "Compound <noreply@makeitcompound.com>",
      to:   [coachEmail],
      subject,
      html: `<p>Hi ${escapeHtml(coachName)},</p>
             <p>Your next session with <strong>${escapeHtml(clientName)}</strong> is scheduled for <strong>${escapeHtml(sessionAt)}</strong>. Here's the pre-session brief:</p>
             <hr style="border:none;border-top:1px solid #eee;margin:16px 0;">
             ${briefBlock}
             <hr style="border:none;border-top:1px solid #eee;margin:16px 0;">
             <p><a href="${briefUrl}">Open the live dashboard →</a></p>
             <p style="color:#888;font-size:12px;">— Compound</p>`,
    }),
  }).catch((err) => {
    log.error("resend_fetch_failed", { coachId: row.coach_id, err });
    return null;
  });

  if (!res) return false;
  if (!res.ok) {
    // Resend returns a JSON body explaining *why* (e.g.
    // {"name":"validation_error","message":"API key is invalid"} for a bad
    // key, which surfaces as a 400 — not a 401 — on POST /emails). Logging
    // only the status code threw away the one thing we needed to triage, so
    // capture name + message (never the body wholesale — it may echo the
    // recipient address).
    let errName: string | undefined;
    let errMessage: string | undefined;
    try {
      const body = (await res.json()) as { name?: string; message?: string };
      errName = body.name;
      errMessage = body.message;
    } catch {
      /* non-JSON body — status alone will have to do */
    }
    log.error("resend_non_ok", {
      coachId: row.coach_id,
      status:  res.status,
      errName,
      errMessage,
    });
    return false;
  }
  return true;
}

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;").replace(/'/g, "&#039;");
}
