/**
 * Weekly net-worth ladder milestones (growth plan WS-4) — Mondays via the
 * 09:00 UTC dispatcher in queue-consumer.ts.
 *
 * The dashboard banner (lib/milestones/net-worth.ts + KV dismissal) already
 * celebrates ON-screen; this cron is the OFF-screen half: recompute each
 * candidate's household net worth server-side (loadHouseholdNetWorth — the
 * one canonical classification) and send a bell + push when a ladder rung
 * was crossed. LADDER RUNGS ONLY: all-time highs stay banner-only — in a
 * rising market a weekly ATH push would be spam, not celebration.
 *
 * Candidates = users with a net_worth_snapshots row touched in the last 90
 * days (they use net-worth features, and the snapshots provide prev/peak
 * history). Household members qualify independently — each gets their own
 * once-ever `networth-<rungCents>` dedupe, so a partner who never opens the
 * dashboard still hears about the crossing. The `milestones_enabled` pref
 * gate lives inside notify(); the push goes out when the cron runs, even
 * where 09:00 UTC is overnight local — celebrations are rare + once-ever
 * per rung, and the pref toggle is the off-switch.
 *
 * Producer/consumer split (2026-07-10 perf audit): this used to be a flat
 * `LIMIT 2000` candidate scan with an inline per-candidate loop (a snapshot-
 * history read, loadHouseholdNetWorth, notify(), an achievement grant) all
 * inside ONE cron invocation. The producer (`runNetWorthMilestonesCron`) now
 * keyset-paginates the SAME candidate query (unchanged — no new eligibility
 * filter added; candidates stay "recent net_worth_snapshots activity", not
 * an engagement-eligibility join) and enqueues one `net_worth_milestone`
 * fanout message per candidate; `netWorthMilestoneOneUser` runs the exact
 * per-candidate body in the fanout consumer.
 */

import type { CompoundEnv } from "@/lib/db/env";
import type { Queue } from "@cloudflare/workers-types";
import { loadHouseholdNetWorth } from "@/lib/net-worth";
import { detectNetWorthMilestone } from "@/lib/milestones/net-worth";
import { notify } from "@/lib/notifications";
import { grantAchievements } from "@/lib/achievements";
import { invalidateProgressCache } from "@/lib/progress";
import { scanAndEnqueue } from "./fanout-producer";
import { recordCronRun, recordCronMetric } from "./heartbeat";
import { logger } from "@/lib/log";

const log = logger.child({ module: "cron.net-worth-milestones" });

interface NetWorthMilestonesEnv extends CompoundEnv {
  FANOUT_QUEUE: Queue<unknown>;
}

/** Producer page size — ids per keyset-pagination scan. The expensive
 *  per-user work runs later in the fanout consumer, so this just bounds the
 *  producer's own result-set size, not the total users covered. */
const SCAN_PAGE = 1_000;
/** 90-day recency window a user must have touched net_worth_snapshots in to
 *  be a candidate (unchanged from the pre-fanout scan). */
const CANDIDATE_WINDOW_DAYS = 90;

/**
 * Detect + deliver one user's net-worth ladder-rung crossing (if any). Runs
 * in the fanout consumer. Idempotent: notify()'s deterministic
 * `networth-<amountCents>-<userId>` dedupeId makes a queue retry a no-op,
 * and grantAchievements is claim-first.
 */
export async function netWorthMilestoneOneUser(
  userId: string,
  env:    NetWorthMilestonesEnv,
): Promise<void> {
  const { results } = await env.DB_CORE
    .prepare(
      `SELECT net_worth_cents FROM net_worth_snapshots
       WHERE user_id = ? ORDER BY month DESC LIMIT 24`,
    )
    .bind(userId)
    .all<{ net_worth_cents: number }>();
  const history = (results ?? []).map((r) => r.net_worth_cents);
  if (history.length === 0) return;

  const prev      = history[0]!;
  const priorPeak = Math.max(...history);
  const current   = (await loadHouseholdNetWorth(userId, env)).netWorthCents;

  const milestone = detectNetWorthMilestone(current, priorPeak, prev);
  if (!milestone || milestone.kind !== "ladder") return;

  // Dedupe id carries the USER (2026-07-09 fix): notifications.id is a
  // global PK and notify()'s deterministic mode INSERT OR IGNOREs on it,
  // so the old un-scoped `networth-<rung>` id meant the SECOND household
  // member to cross a rung collided with the first's row and was silently
  // swallowed. Ids must hash in the target user (see
  // existingNotificationIds' contract in lib/notifications.ts). Already-
  // crossed rungs can't re-fire under the new key — detection only
  // triggers on a prev→current crossing.
  await notify({
    userId,
    type:      "net_worth_milestone",
    title:     milestone.title,
    body:      milestone.narrative,
    actionUrl: "/app/net-worth",
    dedupeId:  `networth-${milestone.amountCents}-${userId}`,
  }, env);

  // Permanent badge-shelf record riding the same moment (silent — the
  // notify above IS the celebration). Threshold badges key off the
  // household net worth this crossing just confirmed.
  const badgeKeys: Array<{ key: string }> = [];
  if (current >= 10_000_00)  badgeKeys.push({ key: "net_worth_10k" });
  if (current >= 100_000_00) badgeKeys.push({ key: "net_worth_100k" });
  if (badgeKeys.length > 0) {
    const granted = await grantAchievements(env.DB_CORE, userId, badgeKeys);
    if (granted.length > 0) await invalidateProgressCache(env.KV_CACHE, userId);
  }
}

/**
 * Producer: scan every candidate (users with recent net_worth_snapshots
 * activity) and enqueue one `net_worth_milestone` fanout message each.
 *
 * Was a flat `LIMIT 2000` scan with an inline per-candidate loop. Fanning
 * out gives every candidate a message every run with no inline
 * CPU/subrequest cliff. Candidate SQL is UNCHANGED from the pre-fanout
 * scan — only keyset-paginated.
 */
export async function runNetWorthMilestonesCron(env: NetWorthMilestonesEnv): Promise<void> {
  if (!env.FANOUT_QUEUE) {
    log.error("no_fanout_queue", {});
    return;
  }
  const cutoff = new Date(Date.now() - CANDIDATE_WINDOW_DAYS * 86_400_000).toISOString();

  const enqueued = await scanAndEnqueue(
    env.FANOUT_QUEUE,
    async (cursor, limit) => {
      const { results } = await env.DB_CORE
        .prepare(
          `SELECT DISTINCT user_id FROM net_worth_snapshots
           WHERE (updated_at >= ? OR created_at >= ?)
             AND user_id > ?
           ORDER BY user_id
           LIMIT ?`,
        )
        .bind(cutoff, cutoff, cursor, limit)
        .all<{ user_id: string }>();
      return (results ?? []).map((r) => r.user_id);
    },
    (userId) => ({ kind: "net_worth_milestone", userId }),
    SCAN_PAGE,
  );

  await recordCronRun(env.KV_CACHE, "net_worth_milestones", enqueued);
  recordCronMetric(env, "net_worth_milestones", enqueued);
  log.info("enqueued", { users: enqueued });
}
