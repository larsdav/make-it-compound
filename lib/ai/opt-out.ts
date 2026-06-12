/**
 * Per-user AI processing opt-out (Privacy Policy §9).
 *
 * `profiles.ai_opt_out` (migration 0090) is the durable flag; reads are
 * KV-cached for 5 minutes so the check is cheap on hot AI paths. Every AI
 * surface that processes a user's transaction or budget data MUST consult
 * this flag and serve its deterministic fallback when set — the gate map is
 * documented in specs/ai-features.md ("AI opt-out" invariant).
 *
 * Fail-open by design: if the flag can't be read (KV + D1 both erroring),
 * the surface behaves as not-opted-out rather than breaking the feature —
 * a D1 outage takes the whole request down anyway, so the window where
 * this matters is negligible.
 *
 * Setting the flag (admin, after an emailed request per the policy) writes
 * D1, busts the KV key, and the caller audit-logs the change. Cached AI
 * Gateway / KV outputs generated before the opt-out may be served until
 * they expire (≤7 days); no new model calls are made.
 */

import type { D1Database, KVNamespace } from "@cloudflare/workers-types";
import { logger } from "@/lib/log";

const log = logger.child({ module: "ai.opt-out" });

/** Structural env — some cron deps objects carry DB_CORE without KV_CACHE;
 *  the check still works there (uncached D1 read). */
export interface AiOptOutEnv {
  DB_CORE: D1Database;
  KV_CACHE?: KVNamespace;
}

const TTL_SECONDS = 300;

const kvKey = (userId: string) => `ai-optout:${userId}`;

/** True when the user has opted out of AI processing. */
export async function isAiOptedOut(userId: string, env: AiOptOutEnv): Promise<boolean> {
  try {
    const cached = await env.KV_CACHE?.get(kvKey(userId));
    if (cached !== null && cached !== undefined) return cached === "1";

    const row = await env.DB_CORE
      .prepare("SELECT ai_opt_out FROM profiles WHERE id = ? LIMIT 1")
      .bind(userId)
      .first<{ ai_opt_out: number }>();
    const optedOut = (row?.ai_opt_out ?? 0) === 1;

    await env.KV_CACHE?.put(kvKey(userId), optedOut ? "1" : "0", { expirationTtl: TTL_SECONDS });
    return optedOut;
  } catch (err) {
    log.error("check_failed", { userId, err });
    return false;
  }
}

/**
 * Household-scope helper: returns `userIds` minus anyone who opted out.
 * Used by semantic transaction search so an opted-out member's data is
 * never embedded into a query, even when a partner or coach runs the
 * search.
 */
export async function filterAiOptedOut(userIds: string[], env: AiOptOutEnv): Promise<string[]> {
  const flags = await Promise.all(userIds.map((id) => isAiOptedOut(id, env)));
  return userIds.filter((_, i) => !flags[i]);
}

/**
 * Durable write + cache bust. Audit-logging is the caller's job (the admin
 * action logs `ai.opt_out.updated` with the actor) so this helper stays
 * usable from contexts without a request actor.
 */
export async function setAiOptOut(userId: string, optedOut: boolean, env: AiOptOutEnv): Promise<void> {
  await env.DB_CORE
    .prepare("UPDATE profiles SET ai_opt_out = ? WHERE id = ?")
    .bind(optedOut ? 1 : 0, userId)
    .run();
  try {
    await env.KV_CACHE?.delete(kvKey(userId));
  } catch (err) {
    // 5-minute TTL bounds the staleness if the bust fails.
    log.error("cache_bust_failed", { userId, err });
  }
}
