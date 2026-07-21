/**
 * POST /api/jobs/recurring-pfc-backfill
 *
 * On-demand driver for the resumable recurring_streams enrichment backfill
 * (src/workers/cron/recurring-pfc-backfill.ts). Added 2026-07-21 to backfill
 * `pfc_confidence`/`is_user_modified`/`last_user_modified_at` (migration
 * 0140/0141) onto EXISTING streams — every stream synced going forward
 * already gets these columns, so this is a one-time catch-up, not an
 * ongoing job (no nightly cron wrapper, unlike vectorize-backfill).
 *
 * Auth: `Authorization: Bearer ${JOBS_TRIGGER_SECRET}` (same as the other
 * /api/jobs/* routes). Body: `{ "budget": <1..500> }` (default 200) — Plaid
 * items processed this call; the KV cursor persists between calls, so
 * repeated calls walk every item to completion and then return
 * `complete: true` forever (idempotent). Budget is capped lower than the
 * Vectorize backfill's (2000) because each item here makes a real outbound
 * Plaid API call, not a local D1/Vectorize write.
 */

import { NextResponse, type NextRequest } from "next/server";
import { runRecurringPfcBackfillSlice } from "@/src/workers/cron/recurring-pfc-backfill";
import { getEnvAsync } from "@/lib/cf-context";
import { verifyJobsTrigger } from "@/lib/queue/auth";
import { unauthorized, serverError } from "@/lib/api-error";
import { logger } from "@/lib/log";

const log = logger.child({ module: "api.jobs.recurring-pfc-backfill" });

const MAX_BUDGET = 500;
const DEFAULT_BUDGET = 200;

export async function POST(req: NextRequest) {
  const auth = verifyJobsTrigger(req.headers.get("authorization"));
  if (!auth.authorized) {
    log.warn("unauthorized", { reason: auth.reason });
    return unauthorized();
  }

  const body = (await req.json().catch(() => ({}))) as { budget?: unknown };
  const requested = typeof body.budget === "number" ? Math.floor(body.budget) : DEFAULT_BUDGET;
  const budget = Math.max(1, Math.min(requested, MAX_BUDGET));

  try {
    const env = await getEnvAsync();
    const result = await runRecurringPfcBackfillSlice(env, budget);
    log.info("slice_done", result);
    return NextResponse.json({ ok: true, ...result });
  } catch (err) {
    // The slice function itself catches per-item Plaid errors — a throw here
    // means something broke outside that (e.g. D1 read failure). The cursor
    // only advances after a batch is walked, so a failed call resumes
    // cleanly on retry.
    log.error("slice_failed", { err });
    return serverError("Backfill slice failed");
  }
}
