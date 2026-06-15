/**
 * POST /api/jobs/reap-entitlements
 *
 * Daily cron-triggered sweep that revokes Plaid Items for users who can no
 * longer reach the app (cancelled / past_due / paused past grace, or expired
 * trial) and aren't covered by a coach/household/sponsored-seat bundle — so we
 * stop paying Plaid per-account for them. Backstop to the inline
 * `customer.subscription.deleted` revocation; see lib/billing/entitlement-reaper.
 *
 * Runs on the MAIN worker (not the consumer's scheduled handler) because
 * revokeAllUserPlaidItems needs the Next.js env via getEnvAsync. The consumer's
 * daily cron invokes this route over the MAIN_APP service binding — same
 * pattern as /api/jobs/hard-delete and /api/jobs/reconcile.
 *
 * Auth: requires `Authorization: Bearer ${JOBS_TRIGGER_SECRET}`.
 */

import { NextResponse, type NextRequest } from "next/server";
import { verifyJobsTrigger } from "@/lib/queue/auth";
import { runEntitlementReaper } from "@/lib/billing/entitlement-reaper";
import { getEnvAsync } from "@/lib/cf-context";
import { unauthorized, serverError } from "@/lib/api-error";
import { logger } from "@/lib/log";

const log = logger.child({ module: "api.jobs.reap-entitlements" });

export async function POST(req: NextRequest) {
  const auth = verifyJobsTrigger(req.headers.get("authorization"));
  if (!auth.authorized) {
    log.warn("unauthorized", { reason: auth.reason });
    return unauthorized();
  }

  const start = Date.now();
  try {
    const env = await getEnvAsync();
    const result = await runEntitlementReaper(env);
    return NextResponse.json({ ok: true, ...result, durationMs: Date.now() - start });
  } catch (err) {
    log.error("worker_failed", { err });
    return serverError("Worker failed");
  }
}
