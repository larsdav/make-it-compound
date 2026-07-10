/**
 * Achievement grants + reads over the `user_achievements` ledger
 * (migration 0129, compound-core).
 *
 * Grant semantics mirror the referrals ledger: claim-first INSERT OR IGNORE,
 * so concurrent evaluations (web page load racing the REST route) can never
 * double-grant, and `meta` freezes the numbers that earned the badge at
 * earn time — later recomputation drift can never un-earn or re-date it.
 *
 * Grants are SILENT by design (v1): the earn moments that deserve a bell
 * already have one via lib/celebrations.ts / the net-worth milestone cron,
 * and a first Progress visit may retro-grant several badges at once — a
 * notification burst there would be noise. The Progress surface highlights
 * recently-earned badges instead. If a future badge deserves its own push,
 * route it through notify() with dedupeId `badge-<key>-<userId>` — do NOT
 * add a new notifications CHECK type (use type 'system' + metadata.subtype,
 * per the daily-safe-to-spend pattern).
 */

import type { D1Database } from "@cloudflare/workers-types";
import { BADGE_BY_KEY, type BadgeDef } from "./badges";
import { logger } from "@/lib/log";

const log = logger.child({ module: "achievements" });

export interface EarnedBadge extends BadgeDef {
  earnedAt: string;
}

/** All earned badges for a user, newest first. Unknown keys (a removed
 *  definition — shouldn't happen, but the ledger outlives the catalog)
 *  are dropped rather than rendered half-broken. */
export async function listAchievements(
  db: D1Database,
  userId: string,
): Promise<EarnedBadge[]> {
  const { results } = await db
    .prepare(
      `SELECT badge_key, earned_at FROM user_achievements
       WHERE user_id = ? ORDER BY earned_at DESC`,
    )
    .bind(userId)
    .all<{ badge_key: string; earned_at: string }>();
  const out: EarnedBadge[] = [];
  for (const r of results ?? []) {
    const def = BADGE_BY_KEY.get(r.badge_key);
    if (def) out.push({ ...def, earnedAt: r.earned_at });
  }
  return out;
}

/**
 * Grant a set of badges (idempotent — already-earned keys are no-ops).
 * Returns the keys THIS call actually inserted. Best-effort: a grant
 * failure never breaks the surface that triggered it.
 */
export async function grantAchievements(
  db: D1Database,
  userId: string,
  grants: Array<{ key: string; meta?: Record<string, unknown> }>,
): Promise<string[]> {
  const valid = grants.filter((g) => BADGE_BY_KEY.has(g.key));
  if (valid.length === 0) return [];
  try {
    const results = await db.batch(
      valid.map((g) =>
        db
          .prepare(
            `INSERT INTO user_achievements (user_id, badge_key, meta)
             VALUES (?, ?, ?)
             ON CONFLICT (user_id, badge_key) DO NOTHING`,
          )
          .bind(userId, g.key, g.meta ? JSON.stringify(g.meta) : null),
      ),
    );
    const granted = valid
      .filter((_, i) => (results[i]?.meta?.changes ?? 0) > 0)
      .map((g) => g.key);
    if (granted.length > 0) log.info("badges_granted", { userId, granted });
    return granted;
  } catch (err) {
    log.warn("badge_grant_failed", { userId, err });
    return [];
  }
}
