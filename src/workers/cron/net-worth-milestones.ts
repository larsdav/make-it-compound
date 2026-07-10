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
 */

import type { CompoundEnv } from "@/lib/db/env";
import { loadHouseholdNetWorth } from "@/lib/net-worth";
import { detectNetWorthMilestone } from "@/lib/milestones/net-worth";
import { notify } from "@/lib/notifications";
import { grantAchievements } from "@/lib/achievements";
import { invalidateProgressCache } from "@/lib/progress";
import { logger } from "@/lib/log";

const log = logger.child({ module: "cron.net-worth-milestones" });

const SCAN_LIMIT = 2_000;

export async function runNetWorthMilestonesCron(env: CompoundEnv): Promise<void> {
  let users: Array<{ user_id: string }>;
  try {
    const cutoff = new Date(Date.now() - 90 * 86_400_000).toISOString();
    const { results } = await env.DB_CORE
      .prepare(
        `SELECT DISTINCT user_id FROM net_worth_snapshots
         WHERE updated_at >= ? OR created_at >= ?
         LIMIT ?`,
      )
      .bind(cutoff, cutoff, SCAN_LIMIT)
      .all<{ user_id: string }>();
    users = results ?? [];
  } catch (err) {
    log.error("candidate_scan_failed", { err });
    return;
  }

  let sent = 0;
  for (const { user_id } of users) {
    try {
      const { results } = await env.DB_CORE
        .prepare(
          `SELECT net_worth_cents FROM net_worth_snapshots
           WHERE user_id = ? ORDER BY month DESC LIMIT 24`,
        )
        .bind(user_id)
        .all<{ net_worth_cents: number }>();
      const history = (results ?? []).map((r) => r.net_worth_cents);
      if (history.length === 0) continue;

      const prev      = history[0]!;
      const priorPeak = Math.max(...history);
      const current   = (await loadHouseholdNetWorth(user_id, env)).netWorthCents;

      const milestone = detectNetWorthMilestone(current, priorPeak, prev);
      if (!milestone || milestone.kind !== "ladder") continue;

      // Dedupe id carries the USER (2026-07-09 fix): notifications.id is a
      // global PK and notify()'s deterministic mode INSERT OR IGNOREs on it,
      // so the old un-scoped `networth-<rung>` id meant the SECOND household
      // member to cross a rung collided with the first's row and was silently
      // swallowed. Ids must hash in the target user (see
      // existingNotificationIds' contract in lib/notifications.ts). Already-
      // crossed rungs can't re-fire under the new key — detection only
      // triggers on a prev→current crossing.
      const id = await notify({
        userId:    user_id,
        type:      "net_worth_milestone",
        title:     milestone.title,
        body:      milestone.narrative,
        actionUrl: "/app/net-worth",
        dedupeId:  `networth-${milestone.amountCents}-${user_id}`,
      }, env);
      if (id) sent++;

      // Permanent badge-shelf record riding the same moment (silent — the
      // notify above IS the celebration). Threshold badges key off the
      // household net worth this crossing just confirmed.
      const badgeKeys: Array<{ key: string }> = [];
      if (current >= 10_000_00)  badgeKeys.push({ key: "net_worth_10k" });
      if (current >= 100_000_00) badgeKeys.push({ key: "net_worth_100k" });
      if (badgeKeys.length > 0) {
        const granted = await grantAchievements(env.DB_CORE, user_id, badgeKeys);
        if (granted.length > 0) await invalidateProgressCache(env.KV_CACHE, user_id);
      }
    } catch (err) {
      log.warn("user_milestone_failed", { userId: user_id, err });
    }
  }
  log.info("net_worth_milestones_complete", { scanned: users.length, sent });
}
