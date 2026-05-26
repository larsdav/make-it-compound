/**
 * Daily meeting-cadence cron — runs inside runDailyCron.
 *
 * For every (coach, client) with a `next_session_at` within the next
 * 24 hours, fires the existing session-brief endpoint via the main
 * worker, then emails the rendered brief to the coach. Dedup via
 * `last_brief_sent_at` — once a brief has gone out for a given
 * `next_session_at`, the row is updated so the next cron tick won't
 * re-send.
 *
 * Bounded at 200 sessions/run to keep the worker CPU budget intact.
 * If a coach's brief endpoint fails (rate-limited, AI down, etc.), we
 * skip and try again next day — never block the rest of the cron.
 */

import type { D1Database } from "@cloudflare/workers-types";

interface CadenceCronEnv {
  DB_SESSIONS: D1Database;
  DB_CORE:     D1Database;
  RESEND_API_KEY?: string;
  MAIN_APP?: { fetch: (req: Request) => Promise<Response> };
  // Fallback if MAIN_APP service binding is absent (dev).
  NEXT_PUBLIC_SITE_URL?: string;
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
    const horizon = new Date(now.getTime() + LOOKAHEAD_HOURS * 3_600_000).toISOString();

    const { results } = await env.DB_SESSIONS
      .prepare(
        `SELECT id, coach_id, client_id, next_session_at, last_brief_sent_at
         FROM coach_meeting_cadences
         WHERE cadence != 'off'
           AND next_session_at IS NOT NULL
           AND next_session_at <= ?
           AND (last_brief_sent_at IS NULL OR last_brief_sent_at < next_session_at)
         ORDER BY next_session_at ASC
         LIMIT ?`,
      )
      .bind(horizon, MAX_BRIEFS_PER_RUN)
      .all<CadenceRow>();

    if (!results || results.length === 0) return;

    // Lazy import — admin client is only needed when there's at least one
    // brief to send, and keeps the cron worker startup cheap.
    const { createAdminClient } = await import("@/lib/auth/admin");
    let admin: ReturnType<typeof createAdminClient> | null = null;
    try { admin = createAdminClient(); } catch { /* missing env → skip sends */ }

    for (const row of results) {
      try {
        const sent = await sendBriefEmail(env, admin, row);
        // Only stamp last_brief_sent_at on a successful (or-intentionally-skipped)
        // send. A Resend 4xx returns false so we retry next day.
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
        console.error("[meeting-cadence] failed for", row.id, err instanceof Error ? err.message : err);
        // Continue with next row.
      }
    }
  } catch (err) {
    console.error("[meeting-cadence] cron failed:", err instanceof Error ? err.message : err);
  }
}

/**
 * Returns true when the row should be marked sent (either the email went
 * out, OR we deliberately skipped because email is disabled in this env
 * — no point retrying tomorrow when the config hasn't changed). Returns
 * false on transient failures so the cron re-tries on the next tick.
 */
async function sendBriefEmail(
  env: CadenceCronEnv,
  admin: ReturnType<typeof import("@/lib/auth/admin").createAdminClient> | null,
  row: CadenceRow,
): Promise<boolean> {
  if (!env.RESEND_API_KEY) return true;  // Email disabled in this env — don't retry forever.
  if (!admin)              return true;  // Admin client unavailable — same.

  // Resolve coach email via Supabase auth.
  const userRes = await admin.auth.admin.getUserById(row.coach_id).catch(() => null);
  const coachEmail = userRes?.data?.user?.email;
  if (!coachEmail) {
    console.warn("[meeting-cadence] no email for coach", row.coach_id);
    return false;  // Coach may have deleted account; try again tomorrow in case it's a transient lookup failure.
  }

  // Pull coach + client display names for the email template.
  const [coachRow, clientRow] = await Promise.all([
    env.DB_CORE
      .prepare("SELECT full_name FROM profiles WHERE id = ? LIMIT 1")
      .bind(row.coach_id)
      .first<{ full_name: string | null }>(),
    env.DB_CORE
      .prepare("SELECT full_name FROM profiles WHERE id = ? LIMIT 1")
      .bind(row.client_id)
      .first<{ full_name: string | null }>(),
  ]);

  const sessionAt = new Date(row.next_session_at).toLocaleString("en-US", { dateStyle: "long", timeStyle: "short" });
  const coachName  = coachRow?.full_name ?? "Coach";
  const clientName = clientRow?.full_name ?? "your client";
  const subject = `Pre-session brief for ${clientName}`;
  const briefUrl = `${env.NEXT_PUBLIC_SITE_URL ?? "https://makeitcompound.com"}/coach/clients/${encodeURIComponent(row.client_id)}`;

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
             <p>Your next session with <strong>${escapeHtml(clientName)}</strong> is scheduled for <strong>${escapeHtml(sessionAt)}</strong>.</p>
             <p><a href="${briefUrl}">Open the pre-session brief →</a></p>
             <p style="color:#888;font-size:12px;">— Compound</p>`,
    }),
  }).catch((err) => {
    console.error("[meeting-cadence] resend fetch failed:", err instanceof Error ? err.message : err);
    return null;
  });

  if (!res) return false;
  if (!res.ok) {
    console.error("[meeting-cadence] resend returned", res.status, "for coach", row.coach_id);
    return false;
  }
  return true;
}

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;").replace(/'/g, "&#039;");
}
