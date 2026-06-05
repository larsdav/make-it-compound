/**
 * Cron heartbeat + staleness alerting.
 *
 * The per-user crons (weekly-score, nudge, monthly-report) now fan out to a
 * queue, so the old "cursor hasn't wrapped" coverage risk is gone. The new
 * failure mode is quieter and worse: the *producer cron itself* silently stops
 * firing — a dropped wrangler trigger, a deploy that removed the dispatcher
 * branch, or an exception before the enqueue. Nothing would page anyone; the
 * health score / nudge / report just stops going out.
 *
 * Each producer calls `recordCronRun()` after a successful enqueue, stamping
 * `{ at, count }` into KV. The daily 02:00 cron calls `checkCronHeartbeats()`,
 * which emails the admin when a cron hasn't recorded a run within its expected
 * cadence (+ slack). Dedup is per-(cron, day) so a persistently-down cron
 * re-alerts daily until fixed — unlike the once-a-month cost alerts, a missed
 * cron is actionable every day it stays missed.
 */

import type { KVNamespace } from "@cloudflare/workers-types";
import { sendAdminAlert, type AlertEmailEnv } from "./alert-email";
import { logger } from "@/lib/log";
import { writeMetric } from "@/lib/analytics/metric";

const log = logger.child({ module: "cron.heartbeat" });

const HEARTBEAT_PREFIX = "cron:heartbeat:";
const ALERTED_PREFIX   = "cron:heartbeat:alerted:";

interface Heartbeat {
  at:    string; // ISO timestamp of the last successful producer run
  count: number; // messages/users enqueued on that run
}

/**
 * Expected max age (hours) between successful runs before we alert. Set to the
 * cadence plus generous slack for a missed tick: weekly crons run on a fixed
 * weekday, so 8 days catches "skipped a week"; monthly catches "skipped a
 * month". A cron not listed here is never alerted on.
 */
const MAX_AGE_HOURS: Record<string, number> = {
  weekly_score:   8  * 24,
  nudge:          8  * 24,
  monthly_report: 32 * 24,
  wins:           8  * 24,
};

export async function recordCronRun(
  kv:    KVNamespace | undefined,
  cron:  string,
  count: number,
): Promise<void> {
  if (!kv) return;
  const beat: Heartbeat = { at: new Date().toISOString(), count };
  try {
    // No TTL — the heartbeat must survive longer than the staleness window so
    // a genuinely-down cron's last-run timestamp keeps aging instead of
    // expiring to "never ran" ambiguity.
    await kv.put(`${HEARTBEAT_PREFIX}${cron}`, JSON.stringify(beat));
  } catch (err) {
    log.warn("record_failed", { cron, err });
  }
}

export function recordCronMetric(
  env:   { ANALYTICS?: import("@cloudflare/workers-types").AnalyticsEngineDataset; ENVIRONMENT?: string },
  cron:  string,
  count: number,
): void {
  writeMetric(env, "cron.run", { value: count, label1: cron });
}

async function getHeartbeat(kv: KVNamespace, cron: string): Promise<Heartbeat | null> {
  try {
    return await kv.get<Heartbeat>(`${HEARTBEAT_PREFIX}${cron}`, "json");
  } catch {
    return null;
  }
}

export interface HeartbeatEnv extends AlertEmailEnv {
  KV_CACHE: KVNamespace;
  ANALYTICS?: import("@cloudflare/workers-types").AnalyticsEngineDataset;
  ENVIRONMENT?: string;
}

/**
 * Check every tracked cron's last-run heartbeat and alert on staleness.
 * Called from the daily cron. Per-(cron, day) dedup via KV so a down cron
 * re-alerts at most once per calendar day.
 */
export async function checkCronHeartbeats(env: HeartbeatEnv): Promise<void> {
  const today = new Date().toISOString().slice(0, 10);

  for (const [cron, maxAgeHours] of Object.entries(MAX_AGE_HOURS)) {
    const beat = await getHeartbeat(env.KV_CACHE, cron);

    // No heartbeat yet is NOT alerted: a freshly-deployed env (or one whose
    // cron simply hasn't had its first scheduled tick) would false-positive
    // every day. We only alert once a cron has run at least once and then
    // gone stale — that's the real regression signal.
    if (!beat?.at) continue;

    const ageHours = (Date.now() - new Date(beat.at).getTime()) / 3_600_000;
    if (ageHours <= maxAgeHours) continue;

    const dedupKey = `${ALERTED_PREFIX}${cron}:${today}`;
    if (await env.KV_CACHE.get(dedupKey)) continue;

    const ageDays = (ageHours / 24).toFixed(1);
    try {
      await sendAdminAlert(
        env,
        "cron-alert",
        `Cron "${cron}" hasn't run in ${ageDays} days`,
        `<p>The <code>${cron}</code> producer last recorded a successful run <strong>${ageDays} days ago</strong> (${beat.at}), past its ${(maxAgeHours / 24).toFixed(0)}-day staleness window. Its scheduled trigger may have stopped firing or the producer is throwing before enqueue.</p><p>Check the consumer worker's cron triggers in <code>wrangler.consumer.jsonc</code> and recent tail logs for the <code>cron.${cron}</code> module.</p>`,
        "Sent by the daily cron-heartbeat check. Re-alerts once per day until the cron runs again.",
      );
      await env.KV_CACHE.put(dedupKey, "1", { expirationTtl: 2 * 86_400 });
      log.error("cron_stale", { cron, ageDays, lastRun: beat.at });
      writeMetric(env, "cron.stale", { value: ageHours, label1: cron });
    } catch (err) {
      log.error("heartbeat_alert_failed", { cron, err });
    }
  }
}
