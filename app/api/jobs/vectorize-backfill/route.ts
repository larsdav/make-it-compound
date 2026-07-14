/**
 * POST /api/jobs/vectorize-backfill
 *
 * On-demand driver for the resumable Vectorize re-embed backfill
 * (src/workers/cron/vectorize-backfill.ts — the nightly cron runs the same
 * slice at 500/night). Added 2026-07-14 to re-cover all transaction vectors
 * after the metadata indexes were created: Vectorize filters only match
 * vectors upserted AFTER their index exists, so the whole ledger needed
 * re-upserting and the nightly cap alone meant a ~24-day wait.
 *
 * Auth: `Authorization: Bearer ${JOBS_TRIGGER_SECRET}` (same as the other
 * /api/jobs/* routes). Body: `{ "budget": <1..2000> }` (default 1000) —
 * transactions processed this call; the KV cursor persists between calls, so
 * repeated calls walk the ledger to completion and then return
 * `complete: true` forever (idempotent).
 */

import { NextResponse, type NextRequest } from "next/server";
import { runVectorizeBackfillSlice } from "@/src/workers/cron/vectorize-backfill";
import { getEnvAsync } from "@/lib/cf-context";
import { verifyJobsTrigger } from "@/lib/queue/auth";
import { unauthorized, serverError } from "@/lib/api-error";
import { logger } from "@/lib/log";

const log = logger.child({ module: "api.jobs.vectorize-backfill" });

const MAX_BUDGET = 2000;
const DEFAULT_BUDGET = 1000;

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
    const result = await runVectorizeBackfillSlice(env, budget);
    log.info("slice_done", result);
    return NextResponse.json({ ok: true, ...result });
  } catch (err) {
    // Cursor only advances after successful batches — a failed slice resumes
    // cleanly on the next call (or tonight's cron).
    log.error("slice_failed", { err });
    return serverError("Backfill slice failed");
  }
}
