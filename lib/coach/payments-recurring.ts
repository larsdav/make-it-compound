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
 * chain is self-limiting. Once the next invoice is generated with a fresh
 * `issued_at`, the interval window resets, so a second cron run the same day
 * sees the just-created invoice as "last" and its interval hasn't elapsed → no
 * duplicate. No extra scheduling column, no dunning, no lifecycle state.
 *
 * A series STOPS (no new invoice) when any of these hold — all checked per run:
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
import { dbIssueCoachInvoice, dbSendCoachInvoice } from "@/lib/mutations/coach-payments";
import { logger } from "@/lib/log";

const log = logger.child({ module: "coach.payments-recurring" });

/** Bound per run so a large roster can't blow the Worker CPU budget. */
const SERIES_CAP = 500;

export interface RecurringRunResult {
  seriesChecked: number;
  generated:     number;
  failed:        number;
}

/**
 * One "series" = the most-recent invoice for a (coach, client, recurring
 * service) triple, joined to its live service. We only ever look at the LATEST
 * invoice per triple (the chain anchor); `MAX(issued_at)` picks it.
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

/** Add one interval to an ISO timestamp, calendar-correct (UTC). */
function addInterval(iso: string, interval: "month" | "year"): number {
  const d = new Date(iso);
  if (interval === "month") d.setUTCMonth(d.getUTCMonth() + 1);
  else d.setUTCFullYear(d.getUTCFullYear() + 1);
  return d.getTime();
}

/**
 * Generate the next invoice for every recurring series that has come due.
 * `nowMs` is injectable for tests; defaults to Date.now() at call time.
 */
export async function runRecurringInvoiceGenerator(nowMs = Date.now()): Promise<RecurringRunResult> {
  const env = await getEnvAsync();

  // Latest invoice per (coach, client, recurring service), with the live
  // service's interval + a snapshot of the last invoice's memo/pay link to
  // carry forward. Only services that are still recurring + NON-archived are
  // considered (archive = stop the retainer). The window filter is applied in
  // TS (SQLite date math on a mixed 'month'/'year' interval is awkward).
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
  let failed = 0;
  let due = 0;

  for (const row of series) {
    // A voided last invoice pauses the chain — the coach explicitly stopped it.
    if (row.last_status === "void") continue;
    // Not yet a full interval since the last invoice → not due.
    if (addInterval(row.last_issued_at, row.recurring_interval) > nowMs) continue;

    due++;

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
      // send. A send failure leaves the invoice issued; it's still counted.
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

  log.info("recurring_generator_complete", { seriesChecked: series.length, due, generated, failed });
  return { seriesChecked: series.length, generated, failed };
}
