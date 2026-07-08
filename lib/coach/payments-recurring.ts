/**
 * Recurring-invoice generator (coach payments — v1 TRACK-ONLY).
 *
 * A `recurring` coach_service is a RETAINER TEMPLATE, not a processor
 * subscription (v1 collects no money — docs/coach-payments-v1-design.md §8
 * decision 2). A recurring SERIES is seeded when a coach issues the first
 * invoice from a recurring service to a client. This generator continues that
 * chain: for each active (coach, client, recurring service) series whose most
 * recent invoice is at least one interval old, it clones the NEXT invoice
 * (status `sent`, price/currency snapshotted from the service at generation
 * time) and fires the reminder — same notify + email path as a manual send.
 *
 * Why anchor on the last invoice's `issued_at` (not a stored next_run_at): the
 * chain is self-limiting. Once the next invoice is generated AND SENT with a
 * fresh `issued_at`, the interval window resets, so a second run the same day
 * sees the just-sent invoice as "last" and its interval hasn't elapsed → no
 * duplicate. No extra scheduling column, no dunning, no lifecycle state.
 *
 * The anchor has a gap, closed by two guards (2026-07-01 audit COACH-1/WORK-1):
 *
 *   1. ORPHAN-DRAFT RESUME. `dbIssueCoachInvoice` creates the clone as a DRAFT
 *      (`issued_at` NULL); only `dbSendCoachInvoice` stamps `issued_at`. A send
 *      failure (D1 blip, crash between issue and send) therefore leaves a draft
 *      the `MAX(issued_at)` anchor can't see — the series would look due again
 *      the next day and clone ANOTHER invoice, one per day, until a send
 *      succeeded. The schema has no generated-by marker column, so a due series
 *      first looks for the newest UNSENT DRAFT of its (coach, client, service)
 *      triple created after the anchor and re-attempts sending THAT draft
 *      instead of cloning. Retries daily until a send sticks; never clones
 *      while such a draft exists. (A coach's own manual unsent draft from the
 *      same recurring service in that window is adopted as the cycle's invoice
 *      rather than double-billed on top of — it only ever fires when the cycle
 *      is actually due.)
 *
 *   2. CROSS-RUN KV LOCK. Two overlapping runs (cron double-fire, or a manual
 *      /api/jobs/recurring-invoices trigger racing the daily cron) would both
 *      read the same anchors and both issue. A short-TTL advisory lock in
 *      KV_CACHE (`lock:coach-recurring-invoices`) makes the second run skip
 *      gracefully (`skipped: true` + a log). Released on completion; the TTL
 *      is the crash backstop. KV get→put isn't atomic, so this is advisory —
 *      it collapses the realistic seconds-apart double-fire, not a theoretical
 *      same-millisecond race (which the draft-resume path + the per-invoice
 *      notify dedupeId further blunt). A KV outage fails OPEN with a log: a
 *      cache blip must not silently stop all retainer billing.
 *
 * A series STOPS (no new invoice) when any of these hold — all checked per run:
 *   • the coach payments feature is globally killed (COACH_PAYMENTS_ENABLED off),
 *   • the coach is no longer on the Pro plan (payments is a Pro feature — a
 *     downgrade quietly stops all their retainers, no orphaned billing),
 *   • the service was archived (the coach's "end this retainer" control),
 *   • the coach↔client connection is no longer active,
 *   • the coach's most recent invoice in the series was VOIDED (an explicit
 *     "stop billing" signal — a voided last invoice pauses the chain).
 *
 * Runs on the MAIN worker (dbIssueCoachInvoice/dbSendCoachInvoice use
 * getEnvAsync); the consumer's daily cron invokes /api/jobs/recurring-invoices
 * over the MAIN_APP service binding.
 */

import { getEnvAsync } from "@/lib/cf-context";
import type { CompoundEnv } from "@/lib/db/env";
import { dbIssueCoachInvoice, dbSendCoachInvoice } from "@/lib/mutations/coach-payments";
import { coachCanUsePayments, coachPaymentsFeatureEnabled } from "@/lib/coach/payments-access";
import { logger } from "@/lib/log";

const log = logger.child({ module: "coach.payments-recurring" });

/** Bound per run so a large roster can't blow the Worker CPU budget. */
const SERIES_CAP = 500;

/** KV advisory lock so overlapping runs (cron double-fire / manual trigger) skip. */
export const RUN_LOCK_KEY = "lock:coach-recurring-invoices";
/**
 * Crash backstop for the lock — comfortably above a full SERIES_CAP run
 * (a few D1 round-trips per due series) and well above KV's 60s minimum.
 * A normal run deletes the key on completion; the TTL only matters when the
 * worker died mid-run.
 */
export const RUN_LOCK_TTL_SECONDS = 600;

export interface RecurringRunResult {
  seriesChecked: number;
  generated:     number;
  /** Orphan drafts from a prior failed send whose send was retried successfully. */
  resumed:       number;
  failed:        number;
  /** True when the whole run was skipped because another run held the KV lock. */
  skipped?:      boolean;
}

/**
 * One "series" = the most-recent ISSUED invoice for a (coach, client, recurring
 * service) triple, joined to its live service. We only ever look at the LATEST
 * issued invoice per triple (the chain anchor); `MAX(issued_at)` picks it, and
 * SQLite's bare-column-with-max semantics make status/memo/pay_link come from
 * that same row (load-bearing for the void-pause check).
 */
interface SeriesRow {
  coach_id:           string;
  client_user_id:     string;
  service_id:         string;
  recurring_interval: "month" | "year";
  last_issued_at:     string;
  last_status:        "draft" | "sent" | "paid" | "overdue" | "void" | "refunded";
  memo:               string | null;
  pay_link_url:       string | null;
}

/** Days in a given UTC month (`monthZeroBased` may be 0-11; day 0 of the NEXT
 *  month is the last day of this one). */
function daysInUTCMonth(year: number, monthZeroBased: number): number {
  return new Date(Date.UTC(year, monthZeroBased + 1, 0)).getUTCDate();
}

/**
 * Add one interval to an ISO timestamp, calendar-correct (UTC) and month-end
 * SAFE. A naive `setUTCMonth(+1)` overflows a short target month — Jan 31 + 1mo
 * would roll to Mar 3, skipping February entirely and, via the due check below,
 * a whole billing cycle (the coach under-bills that retainer by a month). A
 * naive `setUTCFullYear(+1)` overflows Feb 29 → Mar 1 the same way. Both are
 * avoided by moving to the 1st before bumping the field, then clamping the day
 * to the target month's last valid day: Jan 31 + 1mo = Feb 28/29, Mar 31 + 1mo
 * = Apr 30, Feb 29 + 1yr = Feb 28. The time-of-day is preserved. Exported for
 * the month-end unit tests.
 */
export function addInterval(iso: string, interval: "month" | "year"): number {
  const d = new Date(iso);
  const day = d.getUTCDate();
  d.setUTCDate(1); // park on the 1st so bumping the month/year can't overflow
  if (interval === "month") d.setUTCMonth(d.getUTCMonth() + 1);
  else d.setUTCFullYear(d.getUTCFullYear() + 1);
  d.setUTCDate(Math.min(day, daysInUTCMonth(d.getUTCFullYear(), d.getUTCMonth())));
  return d.getTime();
}

/**
 * Generate the next invoice for every recurring series that has come due.
 * `nowMs` is injectable for tests; defaults to Date.now() at call time.
 */
export async function runRecurringInvoiceGenerator(nowMs = Date.now()): Promise<RecurringRunResult> {
  const env = await getEnvAsync();

  // Master kill-switch: feature globally off → generate nothing (also the cost
  // off-switch if per-invoice work ever grows). Skip the query entirely.
  if (!coachPaymentsFeatureEnabled(env as { COACH_PAYMENTS_ENABLED?: string })) {
    log.info("recurring_generator_disabled");
    return { seriesChecked: 0, generated: 0, resumed: 0, failed: 0 };
  }

  // ── Cross-run advisory lock (audit WORK-1) ─────────────────────────────────
  // Held → another run is in flight (cron double-fire / manual trigger); skip
  // gracefully rather than double-issuing off the same anchors. Fail OPEN on a
  // KV error — a cache blip must not stop retainer billing (the draft-resume
  // path below keeps an unlocked overlap from compounding).
  let lockAcquired = false;
  try {
    const held = await env.KV_CACHE.get(RUN_LOCK_KEY);
    if (held != null) {
      log.warn("recurring_generator_locked", { heldSince: held });
      return { seriesChecked: 0, generated: 0, resumed: 0, failed: 0, skipped: true };
    }
    await env.KV_CACHE.put(RUN_LOCK_KEY, new Date(nowMs).toISOString(), {
      expirationTtl: RUN_LOCK_TTL_SECONDS,
    });
    lockAcquired = true;
  } catch (err) {
    log.error("recurring_lock_error", { err });
  }

  try {
    return await generateDueInvoices(env, nowMs);
  } finally {
    // Release promptly so a legitimate later trigger isn't blocked for the
    // full TTL; the TTL itself covers the crashed-mid-run case.
    if (lockAcquired) {
      await env.KV_CACHE.delete(RUN_LOCK_KEY).catch(() => undefined);
    }
  }
}

/** The lock-guarded body of a generator run. */
async function generateDueInvoices(env: CompoundEnv, nowMs: number): Promise<RecurringRunResult> {
  // Latest ISSUED invoice per (coach, client, recurring service), with the live
  // service's interval + a snapshot of the last invoice's memo/pay link to
  // carry forward. Only services that are still recurring + NON-archived are
  // considered (archive = stop the retainer). The window filter is applied in
  // TS (SQLite date math on a mixed 'month'/'year' interval is awkward).
  // `issued_at IS NOT NULL` is load-bearing twice over: a series only EXISTS
  // once seeded by a sent invoice, and the single MAX aggregate keeps the bare
  // status/memo/pay_link columns bound to the anchor row.
  const { results } = await env.DB_CORE
    .prepare(
      `SELECT i.coach_id, i.client_user_id, i.service_id,
              s.recurring_interval,
              MAX(i.issued_at) AS last_issued_at,
              i.status         AS last_status,
              i.memo,
              i.pay_link_url
         FROM coach_invoices i
         JOIN coach_services s ON s.id = i.service_id
        WHERE s.kind = 'recurring'
          AND s.archived_at IS NULL
          AND i.service_id IS NOT NULL
          AND i.issued_at IS NOT NULL
        GROUP BY i.coach_id, i.client_user_id, i.service_id
        LIMIT ?`,
    )
    .bind(SERIES_CAP)
    .all<SeriesRow>();

  const series = results ?? [];
  let generated = 0;
  let resumed = 0;
  let failed = 0;
  let due = 0;

  // Memoize the Pro-plan gate per coach — a coach with many due series hits
  // this once, not once per series.
  const eligibleByCoach = new Map<string, boolean>();
  async function coachEligible(coachId: string): Promise<boolean> {
    const cached = eligibleByCoach.get(coachId);
    if (cached !== undefined) return cached;
    const ok = await coachCanUsePayments(coachId, env as { COACH_PAYMENTS_ENABLED?: string });
    eligibleByCoach.set(coachId, ok);
    return ok;
  }

  for (const row of series) {
    // A voided last invoice pauses the chain — the coach explicitly stopped it.
    if (row.last_status === "void") continue;
    // Not yet a full interval since the last invoice → not due.
    if (addInterval(row.last_issued_at, row.recurring_interval) > nowMs) continue;

    due++;

    // Plan-tier gate: a coach who dropped from Pro stops generating retainers.
    if (!(await coachEligible(row.coach_id))) continue;

    // Connection must still be active (the mutation re-checks, but skip early
    // to avoid an issue attempt that would just return not_connected_client).
    const connected = await env.DB_CORE
      .prepare(
        `SELECT 1 AS x FROM coach_connections
          WHERE coach_id = ? AND customer_id = ? AND status = 'active' LIMIT 1`,
      )
      .bind(row.coach_id, row.client_user_id)
      .first<{ x: number }>();
    if (!connected) continue;

    // Orphan-draft resume (audit COACH-1): a prior run's failed send left a
    // draft the anchor can't see. Adopt the NEWEST unsent draft of this series
    // created after the anchor and retry the SEND — never clone on top of it.
    // Any older strays (pre-fix pile-ups) stay visible to the coach as drafts;
    // a voided draft doesn't match (status filter) and so doesn't block a
    // fresh clone. Both timestamps are D1's ISO-UTC strftime format, so the
    // string comparison is chronological.
    const pending = await env.DB_CORE
      .prepare(
        `SELECT id FROM coach_invoices
          WHERE coach_id = ? AND client_user_id = ? AND service_id = ?
            AND status = 'draft' AND issued_at IS NULL
            AND created_at > ?
          ORDER BY created_at DESC LIMIT 1`,
      )
      .bind(row.coach_id, row.client_user_id, row.service_id, row.last_issued_at)
      .first<{ id: string }>();
    if (pending) {
      try {
        const sent = await dbSendCoachInvoice(row.coach_id, pending.id);
        if (sent.ok) {
          resumed++;
        } else {
          // e.g. the coach paid/voided it mid-run — surfaced, retried or
          // superseded next run.
          log.warn("recurring_resume_skipped", {
            coachId: row.coach_id, invoiceId: pending.id, code: sent.code,
          });
          failed++;
        }
      } catch (err) {
        log.error("recurring_resume_failed", {
          coachId: row.coach_id, invoiceId: pending.id, err,
        });
        failed++;
      }
      continue;
    }

    try {
      // Clone from the live service (dbIssueCoachInvoice snapshots the current
      // service price/currency), carrying the series' memo + pay link forward.
      const issued = await dbIssueCoachInvoice({
        coachId:      row.coach_id,
        clientUserId: row.client_user_id,
        serviceId:    row.service_id,
        memo:         row.memo,
        payLinkUrl:   row.pay_link_url,
      });
      if (!issued.ok) {
        log.warn("recurring_issue_skipped", {
          coachId: row.coach_id, clientUserId: row.client_user_id,
          serviceId: row.service_id, code: issued.code,
        });
        failed++;
        continue;
      }
      // Send immediately (draft → sent + email + reminder), same as a manual
      // send. A send failure leaves the invoice as an unsent DRAFT; the next
      // run's orphan-draft resume above retries the send instead of cloning a
      // duplicate.
      await dbSendCoachInvoice(row.coach_id, issued.data.id).catch((e) =>
        log.error("recurring_send_failed", { invoiceId: issued.data.id, err: e }),
      );
      generated++;
    } catch (err) {
      log.error("recurring_generate_failed", {
        coachId: row.coach_id, clientUserId: row.client_user_id, serviceId: row.service_id, err,
      });
      failed++;
    }
  }

  log.info("recurring_generator_complete", {
    seriesChecked: series.length, due, generated, resumed, failed,
  });
  return { seriesChecked: series.length, generated, resumed, failed };
}
