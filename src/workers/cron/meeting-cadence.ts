/**
 * Hourly pre-session-brief producer — wired as "0 * * * *" on the consumer
 * worker (see wrangler.consumer.jsonc + src/workers/queue-consumer.ts).
 *
 * For every (coach, client) with a `next_session_at` in the next 24
 * hours (but not already past) that hasn't been briefed yet, enqueues one
 * `coach_session_brief` fanout message. The per-row work (build the brief,
 * email the coach, stamp `last_brief_sent_at`) runs in the fanout consumer
 * (`sendCoachSessionBriefForCadence`, dispatched from src/workers/fanout.ts)
 * — each row gets its own subrequest budget instead of sharing one inline
 * per-run cap.
 *
 * 2026-07-10 perf audit: this was the only hourly cron doing inline
 * per-row work (~7 subrequests/row: KV get, Supabase getUserById, 2 D1
 * reads, a Resend fetch, KV put) capped at MAX_BRIEFS_PER_RUN=200 —
 * ~1,400 subrequests, over the consumer worker's ~1,000/invocation
 * ceiling. Converting to the fanout pattern removes the artificial
 * per-run cap entirely: the producer scan is keyset-paginated (cheap id
 * reads + queue sends) and every eligible row gets a message every run.
 *
 * Transient failures (rate-limit, AI down, Resend 5xx) leave
 * last_brief_sent_at untouched so the row stays eligible and the NEXT
 * hourly scan re-enqueues it (the fanout queue's own retry/backoff also
 * applies within the same hour). On a deployed non-prod worker the send is
 * suppressed (suppressOutboundMessaging) but the row STILL stamps, so dev
 * never emails real coaches nor retries the same brief every hour.
 *
 * Double-send hardening (2026-07-10): a crash between the Resend send and
 * the last_brief_sent_at UPDATE would otherwise re-email the coach on the
 * next hourly tick (the row still matches the eligibility WHERE clause since
 * last_brief_sent_at never got stamped) — now also true across a queue
 * retry of the SAME message. A KV marker
 * (`email_sent:meeting_cadence_brief:<cadenceId>:<next_session_at>`, ~48h
 * TTL — the same `email_sent:<idem>` convention the queue consumer uses) is
 * checked before the send and written after. Best-effort: the existing D1
 * marker remains the source of truth either way.
 */

import type { D1Database, KVNamespace, Queue } from "@cloudflare/workers-types";
import type { CompoundEnv } from "@/lib/db/env";
import { buildSessionBrief, renderBriefHtml, type Brief } from "@/lib/coach/session-brief";
import { suppressOutboundMessaging } from "@/lib/prod-guard";
import { scanAndEnqueue } from "./fanout-producer";
import { logger } from "@/lib/log";

const log = logger.child({ module: "cron.meeting-cadence" });

/** KV TTL for the send-idempotency marker — mirrors the 48h window used by
 *  the queue consumer's `email_sent:<idem>` marker (src/workers/queue-consumer.ts). */
const BRIEF_SENT_MARKER_TTL_SECONDS = 60 * 60 * 48;

export interface CadenceCronEnv {
  DB_SESSIONS: D1Database;
  DB_CORE:     D1Database;
  RESEND_API_KEY?: string;
  NEXT_PUBLIC_SITE_URL?: string;
  /** Wrangler env name ("production" on prod). Read by suppressOutboundMessaging
   *  so the deployed dev worker never emails real coaches. */
  ENVIRONMENT?: string;
  /** Send-idempotency marker store (see the file header's "Double-send
   *  hardening" note). Optional/best-effort — an unbound KV just disables
   *  this extra guard; the D1 last_brief_sent_at marker is unaffected. */
  KV_CACHE?: KVNamespace;
  /** Per-row fan-out queue — the producer's only write. Required to actually
   *  enqueue; a missing binding logs and no-ops (mirrors the other
   *  FANOUT_QUEUE-dependent producers). */
  FANOUT_QUEUE?: Queue<unknown>;
}

const LOOKAHEAD_HOURS = 24;
/** Producer page size — cadence-row ids per keyset-pagination scan. The
 *  expensive per-row work (brief build + email) runs later in the fanout
 *  consumer, so this just bounds the producer's own result-set size, not
 *  the total rows covered — every eligible row gets enqueued every run. */
const SCAN_PAGE = 1_000;

interface CadenceRow {
  id:                  string;
  coach_id:            string;
  client_id:           string;
  next_session_at:     string;
  last_brief_sent_at:  string | null;
}

/**
 * Producer: scan every (coach, client) cadence row due a brief in the next
 * LOOKAHEAD_HOURS and enqueue one `coach_session_brief` fanout message each.
 *
 * Ordering note: the OLD inline cron ran `ORDER BY next_session_at ASC` so a
 * truncated 200-row cap still processed the most-urgent rows first. Fanout
 * removes the truncation risk (every eligible row gets a message this run),
 * so the scan instead keysets on `id` (scanAndEnqueue's required shape) —
 * send order no longer matters for correctness at hourly granularity.
 */
export async function runMeetingCadenceCron(env: CadenceCronEnv): Promise<void> {
  if (!env.FANOUT_QUEUE) {
    log.error("no_fanout_queue", {});
    return;
  }
  try {
    const now = new Date();
    const nowISO = now.toISOString();
    const horizon = new Date(now.getTime() + LOOKAHEAD_HOURS * 3_600_000).toISOString();

    const enqueued = await scanAndEnqueue(
      env.FANOUT_QUEUE,
      async (cursor, limit) => {
        const { results } = await env.DB_SESSIONS
          .prepare(
            `SELECT id
               FROM coach_meeting_cadences
              WHERE cadence != 'off'
                AND next_session_at IS NOT NULL
                AND next_session_at >  ?
                AND next_session_at <= ?
                AND (last_brief_sent_at IS NULL
                     OR last_brief_sent_at < strftime('%Y-%m-%dT%H:%M:%fZ', next_session_at, '-25 hours'))
                AND id > ?
              ORDER BY id
              LIMIT ?`,
          )
          .bind(nowISO, horizon, cursor, limit)
          .all<{ id: string }>();
        return (results ?? []).map((r) => r.id);
      },
      (cadenceId) => ({ kind: "coach_session_brief", cadenceId }),
      SCAN_PAGE,
    );
    if (enqueued > 0) log.info("enqueued", { count: enqueued });
  } catch (err) {
    log.error("cron_failed", { err });
  }
}

/**
 * Consumer: build + send one cadence row's pre-session brief, then stamp
 * last_brief_sent_at on success. Runs in the fanout queue consumer
 * (src/workers/fanout.ts). Re-fetches the row fresh by id (rather than
 * trusting the producer's scan snapshot) so a cadence turned `off` or
 * deleted between scan and processing is respected — mirrors the
 * coach_activation_reminder fanout handler's re-fetch-by-id pattern.
 */
export async function sendCoachSessionBriefForCadence(
  cadenceId: string,
  env:       CadenceCronEnv,
): Promise<void> {
  const row = await env.DB_SESSIONS
    .prepare(
      `SELECT id, coach_id, client_id, next_session_at, last_brief_sent_at, cadence
         FROM coach_meeting_cadences
        WHERE id = ? LIMIT 1`,
    )
    .bind(cadenceId)
    .first<CadenceRow & { cadence: string }>();
  // Deleted, or turned off since the scan enqueued this message.
  if (!row || row.cadence === "off") return;

  const { createAdminClient } = await import("@/lib/auth/admin");
  let admin: ReturnType<typeof createAdminClient> | null = null;
  try { admin = createAdminClient(); } catch { /* missing env → skip sends */ }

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
}

/**
 * Returns true when the row should be marked sent (either the email went
 * out, OR we deliberately skipped because email is disabled in this env).
 * Returns false on transient failures so the row stays eligible and the
 * NEXT hourly scan re-enqueues it.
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

  // KV idempotency guard (see the file header's "Double-send hardening"
  // note) — checked BEFORE the profile/brief lookups below so a dedup hit
  // also skips that work, not just the send. Keyed on the cadence row id
  // PLUS the exact next_session_at it's for (not just the id): a
  // legitimately rescheduled session gets a fresh next_session_at, so a
  // stale marker from a prior occurrence never blocks the new one.
  const sentMarkerKey = `email_sent:meeting_cadence_brief:${row.id}:${row.next_session_at}`;
  if (env.KV_CACHE) {
    const alreadySent = await env.KV_CACHE.get(sentMarkerKey).catch(() => null);
    if (alreadySent) {
      log.info("brief_kv_dedup_skip", { cadenceId: row.id });
      return true; // let the D1 stamp catch up; do not re-send
    }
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
  if (env.KV_CACHE) {
    await env.KV_CACHE
      .put(sentMarkerKey, "1", { expirationTtl: BRIEF_SENT_MARKER_TTL_SECONDS })
      .catch((err) => log.warn("brief_kv_dedup_write_failed", { cadenceId: row.id, err }));
  }
  return true;
}

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;").replace(/'/g, "&#039;");
}
