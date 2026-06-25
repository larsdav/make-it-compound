/**
 * POST /api/jobs/reconcile-seats
 *
 * Daily cron-triggered sweep that reconciles every active coach's billing
 * seat-overage quantity with their actual active-seat count in D1. Guards
 * against the self-healing gap: when a revoke's best-effort provider sync fails
 * the quantity stays inflated until the next sponsor/revoke mutation. This
 * job closes that window by walking all coaches who have a live billing
 * subscription and calling syncSeatOverage for each.
 *
 * Bounded at COACH_CAP coaches per run to stay within the Worker CPU budget.
 * Any coach not processed this run will be reconciled next run — at small
 * roster sizes (early-stage product) one run always covers the full list.
 *
 * Runs on the MAIN worker because syncSeatOverage uses getEnvAsync (Next.js
 * context). The consumer's daily cron invokes this route over the MAIN_APP
 * service binding — same pattern as /api/jobs/reap-entitlements.
 *
 * Auth: requires `Authorization: Bearer ${JOBS_TRIGGER_SECRET}`.
 */

import { NextResponse, type NextRequest } from "next/server";
import { verifyJobsTrigger } from "@/lib/queue/auth";
import { syncSeatOverage } from "@/lib/coach/sponsorship";
import { providerErrorFields } from "@/lib/billing";
import { getEnvAsync } from "@/lib/cf-context";
import { unauthorized, serverError } from "@/lib/api-error";
import { logger } from "@/lib/log";

const log = logger.child({ module: "api.jobs.reconcile-seats" });

// Bound per-run so a sudden roster expansion can't blow the CPU budget.
const COACH_CAP = 500;

export async function POST(req: NextRequest) {
  const auth = verifyJobsTrigger(req.headers.get("authorization"));
  if (!auth.authorized) {
    log.warn("unauthorized", { reason: auth.reason });
    return unauthorized();
  }

  const start = Date.now();
  try {
    const env = await getEnvAsync();

    // Only coaches with a real billing subscription need reconciliation —
    // trial coaches can't bill overage and syncSeatOverage no-ops for them.
    const { results } = await env.DB_CORE
      .prepare(
        `SELECT coach_id FROM coach_subscriptions
          WHERE billing_subscription_ref IS NOT NULL
            AND status IN ('active', 'past_due')
          LIMIT ?`,
      )
      .bind(COACH_CAP)
      .all<{ coach_id: string }>();

    if (!results?.length) {
      return NextResponse.json({ ok: true, coachesChecked: 0, durationMs: Date.now() - start });
    }

    let synced = 0;
    let failed = 0;
    for (const { coach_id } of results) {
      try {
        await syncSeatOverage(coach_id);
        synced++;
      } catch (err) {
        // Log and continue — one provider failure shouldn't abort the sweep.
        log.error("seat_reconcile_failed", { coachId: coach_id, err, ...providerErrorFields(err) });
        failed++;
      }
    }

    log.info("seat_reconcile_complete", { synced, failed, durationMs: Date.now() - start });
    return NextResponse.json({ ok: true, coachesChecked: results.length, synced, failed, durationMs: Date.now() - start });
  } catch (err) {
    log.error("seat_reconcile_worker_failed", { err });
    return serverError("Worker failed");
  }
}
